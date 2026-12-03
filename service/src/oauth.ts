import {
  BadRequestException,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  Body,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  Public,
  Repository,
  type RecordEntity,
  type SessionRequest,
} from "@sc/nest-common";
import { AuthService, SENSITIVE, signUpEnabled, withCookie } from "./auth";
import { expired, hashSecret, oneTimeRow, webLink } from "./credentials";
import { OAuthExchangeDto, OAuthLinkDto } from "./dto";

export const OAUTH_PROVIDERS = ["github", "google"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

/** 10-minute single-use window for PKCE authorization state (RFC 7636 / OAuth 2.0 Security BCP). */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** 2-minute single-use window to exchange callback code for a session without leaking tokens in URLs. */
export const OAUTH_EXCHANGE_TTL_MS = 2 * 60 * 1000;

interface ProviderConfig {
  provider: OAuthProvider;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  emailsUrl?: string;
  scope: string;
}

interface VerifiedProfile {
  provider: OAuthProvider;
  subject: string;
  email: string;
  displayName: string;
}

interface RedirectResponse {
  redirect(status: number, url: string): void;
}

interface CookieResponse {
  setHeader(name: string, value: string): void;
}

const emailOf = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

const isProvider = (value: string): value is OAuthProvider =>
  (OAUTH_PROVIDERS as readonly string[]).includes(value);

function providerConfig(provider: string): ProviderConfig | null {
  if (!isProvider(provider)) return null;
  if (provider === "github") {
    const clientId = process.env.OAUTH_GITHUB_CLIENT_ID?.trim() ?? "";
    const clientSecret = process.env.OAUTH_GITHUB_CLIENT_SECRET?.trim() ?? "";
    if (!clientId || !clientSecret) return null;
    const authBase = (
      process.env.OAUTH_GITHUB_BASE_URL ?? "https://github.com"
    ).replace(/\/$/, "");
    const apiBase = (
      process.env.OAUTH_GITHUB_API_URL ??
      process.env.OAUTH_GITHUB_BASE_URL ??
      "https://api.github.com"
    ).replace(/\/$/, "");
    return {
      provider,
      clientId,
      clientSecret,
      authorizeUrl: `${authBase}/login/oauth/authorize`,
      tokenUrl: `${authBase}/login/oauth/access_token`,
      userinfoUrl: `${apiBase}/user`,
      emailsUrl: `${apiBase}/user/emails`,
      scope: "read:user user:email",
    };
  }
  const clientId = process.env.OAUTH_GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.OAUTH_GOOGLE_CLIENT_SECRET?.trim() ?? "";
  if (!clientId || !clientSecret) return null;
  const mockBase = process.env.OAUTH_GOOGLE_BASE_URL?.trim().replace(/\/$/, "");
  return {
    provider,
    clientId,
    clientSecret,
    authorizeUrl: mockBase
      ? `${mockBase}/o/oauth2/v2/auth`
      : "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: mockBase
      ? `${mockBase}/token`
      : "https://oauth2.googleapis.com/token",
    userinfoUrl: mockBase
      ? `${mockBase}/v1/userinfo`
      : "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
  };
}

function redirectUriFor(provider: OAuthProvider): string {
  const base = (
    process.env.OAUTH_REDIRECT_BASE_URL?.trim() ||
    "http://127.0.0.1:3000/api/v1/auth/oauth"
  ).replace(/\/$/, "");
  return `${base}/${provider}/callback`;
}

/** Rejects absolute URLs, protocol-relative paths (`//evil`), backslashes and control characters. */
export function safeReturnTo(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "/";
  if (
    typeof raw !== "string" ||
    raw.length > 500 ||
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    /[\r\n\t\0\\]/.test(raw)
  )
    throw new BadRequestException("INVALID_RETURN_TO");
  try {
    const parsed = new URL(raw, "http://scw.local");
    if (parsed.origin !== "http://scw.local")
      throw new BadRequestException("INVALID_RETURN_TO");
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException("INVALID_RETURN_TO");
  }
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(aHex) || !/^[a-f0-9]{64}$/i.test(bHex))
    return false;
  return timingSafeEqual(Buffer.from(aHex, "hex"), Buffer.from(bHex, "hex"));
}

function auditRecord(
  action: string,
  user:
    | RecordEntity
    | { id: string; organizationId: string; displayName: string; role: string },
  extra: Record<string, unknown> = {},
): RecordEntity {
  const now = new Date().toISOString();
  return {
    id: randomBytes(16).toString("hex"),
    version: 1,
    createdAt: now,
    updatedAt: now,
    organizationId: user.organizationId,
    actorId: user.id,
    actorName: user.displayName,
    actorRole: user.role,
    action,
    resource: "users",
    recordId: user.id,
    ...extra,
  };
}

@Injectable()
export class OAuthService {
  constructor(
    @Inject(Repository) private repo: Repository,
    @Inject(AuthService) private auth: AuthService,
  ) {}

  enabledProviders(): { providers: OAuthProvider[] } {
    return {
      providers: OAUTH_PROVIDERS.filter(
        (name) => providerConfig(name) !== null,
      ),
    };
  }

  private requireProvider(provider: string): ProviderConfig {
    const cfg = providerConfig(provider);
    if (!cfg) throw new NotFoundException("PROVIDER_DISABLED");
    return cfg;
  }

  async startAuth(
    providerRaw: string,
    returnToRaw?: unknown,
    mode: "login" | "link" = "login",
    linkUserId: string | null = null,
  ): Promise<{ authorizeUrl: string; state: string }> {
    const cfg = this.requireProvider(providerRaw);
    const returnTo = safeReturnTo(returnToRaw);
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    const now = new Date().toISOString();
    const row: RecordEntity = {
      id: randomUUID(),
      version: 1,
      createdAt: now,
      updatedAt: now,
      organizationId: "OPS",
      stateHash: hashSecret(state),
      provider: cfg.provider,
      codeVerifier,
      returnTo,
      mode,
      linkUserId,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString(),
    };
    await this.repo.mutate("oauth-states", (items) => {
      for (let i = items.length - 1; i >= 0; i--)
        if (expired(items[i])) items.splice(i, 1);
      items.push(row);
    });
    const url = new URL(cfg.authorizeUrl);
    url.searchParams.set("client_id", cfg.clientId);
    url.searchParams.set("redirect_uri", redirectUriFor(cfg.provider));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", cfg.scope);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (cfg.provider === "google")
      url.searchParams.set("access_type", "online");
    return { authorizeUrl: url.toString(), state };
  }

  /** Consumes a state value once using constant-time digest comparison across all pending rows. */
  private async consumeState(
    provider: OAuthProvider,
    stateRaw: unknown,
  ): Promise<{
    codeVerifier: string;
    returnTo: string;
    mode: "login" | "link";
    linkUserId: string | null;
  }> {
    if (
      typeof stateRaw !== "string" ||
      stateRaw.length < 16 ||
      stateRaw.length > 256
    )
      throw new BadRequestException("INVALID_OAUTH_STATE");
    const targetHash = hashSecret(stateRaw);
    return this.repo.transact(["oauth-states"], (tables) => {
      const items = tables["oauth-states"];
      let matchIndex = -1;
      for (let i = 0; i < items.length; i++) {
        if (constantTimeHexEqual(targetHash, String(items[i].stateHash ?? "")))
          matchIndex = i;
      }
      const matched = matchIndex >= 0 ? items[matchIndex] : undefined;
      for (let i = items.length - 1; i >= 0; i--)
        if (i === matchIndex || expired(items[i])) items.splice(i, 1);
      if (!matched || matched.provider !== provider || expired(matched))
        throw new BadRequestException("INVALID_OAUTH_STATE");
      return {
        codeVerifier: String(matched.codeVerifier),
        returnTo: String(matched.returnTo ?? "/"),
        mode: matched.mode === "link" ? "link" : "login",
        linkUserId: matched.linkUserId ? String(matched.linkUserId) : null,
      };
    });
  }

  private async exchangeProviderCode(
    cfg: ProviderConfig,
    code: string,
    codeVerifier: string,
  ): Promise<string> {
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUriFor(cfg.provider),
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
    });
    const res = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
    });
    if (!res.ok) throw new UnauthorizedException("OAUTH_EXCHANGE_FAILED");
    const json = (await res.json()) as { access_token?: unknown };
    if (typeof json.access_token !== "string" || !json.access_token)
      throw new UnauthorizedException("OAUTH_EXCHANGE_FAILED");
    return json.access_token;
  }

  private async fetchProfile(
    cfg: ProviderConfig,
    accessToken: string,
  ): Promise<VerifiedProfile> {
    if (cfg.provider === "github") {
      const headers = {
        authorization: `Bearer ${accessToken}`,
        accept: "application/vnd.github+json",
        "user-agent": "scw-identity",
      };
      const userRes = await fetch(cfg.userinfoUrl, { headers });
      if (!userRes.ok) throw new UnauthorizedException("OAUTH_PROFILE_FAILED");
      const userJson = (await userRes.json()) as {
        id?: unknown;
        name?: unknown;
        login?: unknown;
      };
      const subject =
        userJson.id !== undefined && userJson.id !== null
          ? String(userJson.id)
          : "";
      if (!subject) throw new UnauthorizedException("OAUTH_PROFILE_FAILED");
      const emailsRes = await fetch(cfg.emailsUrl!, { headers });
      if (!emailsRes.ok)
        throw new UnauthorizedException("OAUTH_PROFILE_FAILED");
      const emails = (await emailsRes.json()) as Array<{
        email?: unknown;
        primary?: unknown;
        verified?: unknown;
      }>;
      const verifiedPrimary = Array.isArray(emails)
        ? emails.find(
            (e) =>
              e.primary === true &&
              e.verified === true &&
              typeof e.email === "string" &&
              e.email.trim(),
          )
        : undefined;
      if (!verifiedPrimary)
        throw new UnprocessableEntityException("OAUTH_EMAIL_UNVERIFIED");
      const email = emailOf(verifiedPrimary.email);
      const displayName =
        typeof userJson.name === "string" && userJson.name.trim()
          ? userJson.name.trim()
          : typeof userJson.login === "string" && userJson.login.trim()
            ? userJson.login.trim()
            : email;
      return { provider: "github", subject, email, displayName };
    }

    const userRes = await fetch(cfg.userinfoUrl, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
    });
    if (!userRes.ok) throw new UnauthorizedException("OAUTH_PROFILE_FAILED");
    const info = (await userRes.json()) as {
      sub?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
    };
    const subject = typeof info.sub === "string" ? info.sub.trim() : "";
    if (!subject) throw new UnauthorizedException("OAUTH_PROFILE_FAILED");
    if (
      info.email_verified !== true ||
      typeof info.email !== "string" ||
      !info.email.trim()
    )
      throw new UnprocessableEntityException("OAUTH_EMAIL_UNVERIFIED");
    const email = emailOf(info.email);
    const displayName =
      typeof info.name === "string" && info.name.trim()
        ? info.name.trim()
        : email;
    return { provider: "google", subject, email, displayName };
  }

  async handleCallback(
    providerRaw: string,
    codeRaw: unknown,
    stateRaw: unknown,
  ): Promise<{ redirectUrl: string }> {
    const cfg = this.requireProvider(providerRaw);
    if (typeof codeRaw !== "string" || !codeRaw.trim())
      throw new BadRequestException("INVALID_OAUTH_CODE");
    const state = await this.consumeState(cfg.provider, stateRaw);
    const providerToken = await this.exchangeProviderCode(
      cfg,
      codeRaw.trim(),
      state.codeVerifier,
    );
    const profile = await this.fetchProfile(cfg, providerToken);

    if (state.mode === "link") {
      if (!state.linkUserId) throw new UnauthorizedException("INVALID_SESSION");
      await this.linkAccount(state.linkUserId, profile);
      const params = new URLSearchParams({
        linked: cfg.provider,
        returnTo: state.returnTo,
      });
      return { redirectUrl: webLink(`/auth/callback?${params.toString()}`) };
    }

    const exchangeSecret = await this.completeLogin(profile);
    const params = new URLSearchParams({
      code: exchangeSecret,
      returnTo: state.returnTo,
    });
    return { redirectUrl: webLink(`/auth/callback?${params.toString()}`) };
  }

  private async linkAccount(userId: string, profile: VerifiedProfile) {
    const now = new Date().toISOString();
    await this.repo.transact(
      ["users", "oauth-links"],
      (tables) => {
        const user = tables.users.find((u) => u.id === userId);
        if (!user || user.active === false)
          throw new UnauthorizedException("INVALID_SESSION");
        const existingSubject = tables["oauth-links"].find(
          (l) =>
            l.provider === profile.provider && l.subject === profile.subject,
        );
        if (existingSubject && existingSubject.userId !== user.id)
          throw new ConflictException("OAUTH_ALREADY_LINKED");
        if (!existingSubject) {
          // One external subject per provider per account: replace stale link for same provider.
          for (let i = tables["oauth-links"].length - 1; i >= 0; i--) {
            const row = tables["oauth-links"][i];
            if (row.userId === user.id && row.provider === profile.provider)
              tables["oauth-links"].splice(i, 1);
          }
          tables["oauth-links"].push({
            id: randomUUID(),
            version: 1,
            createdAt: now,
            updatedAt: now,
            organizationId: user.organizationId,
            userId: user.id,
            provider: profile.provider,
            subject: profile.subject,
            email: profile.email,
            displayName: profile.displayName,
          });
        }
        return { ...user };
      },
      (user) => [
        auditRecord("OAUTH_LINKED", user, {
          provider: profile.provider,
          subject: profile.subject,
        }),
      ],
    );
  }

  private async completeLogin(profile: VerifiedProfile): Promise<string> {
    const now = new Date().toISOString();
    return this.repo
      .transact(
        ["users", "organizations", "oauth-links", "one-time-tokens"],
        (tables) => {
          const audits: RecordEntity[] = [];
          const existingLink = tables["oauth-links"].find(
            (l) =>
              l.provider === profile.provider && l.subject === profile.subject,
          );
          let user: RecordEntity | undefined;
          if (existingLink) {
            user = tables.users.find((u) => u.id === existingLink.userId);
            if (!user || user.active === false || user.status === "INVITED")
              throw new ForbiddenException("ACCOUNT_DISABLED");
          } else {
            user = tables.users.find(
              (u) => emailOf(u.email) === emailOf(profile.email),
            );
            if (user) {
              if (user.active === false || user.status === "INVITED")
                throw new ForbiddenException("ACCOUNT_DISABLED");
            } else {
              if (!signUpEnabled())
                throw new NotFoundException("SIGNUP_DISABLED");
              const orgId = randomUUID();
              const orgCode = `SSO-${randomBytes(4).toString("hex").toUpperCase()}`;
              tables.organizations.push({
                id: orgId,
                version: 1,
                createdAt: now,
                updatedAt: now,
                organizationId: orgId,
                name: profile.displayName.slice(0, 250),
                code: orgCode,
                kind: "SUPPLIER",
                email: profile.email,
                origin: "APP",
              });
              // New SSO accounts start in an isolated company with the lowest business role so SoD
              // on existing companies and invitations can never be bypassed.
              user = {
                id: randomUUID(),
                version: 1,
                createdAt: now,
                updatedAt: now,
                email: profile.email,
                displayName: profile.displayName.slice(0, 250),
                title: "Nhà cung cấp (SSO)",
                role: "SUPPLIER",
                organizationId: orgId,
                roleChipOrganization: profile.displayName.slice(0, 250),
                partyId: null,
                origin: "APP",
                status: "ACTIVE",
                active: true,
                passwordHash: null,
              };
              tables.users.push(user);
              audits.push({
                ...auditRecord("REGISTER_OAUTH", user, {
                  provider: profile.provider,
                }),
                resource: "organizations",
                recordId: orgId,
              });
            }
            tables["oauth-links"].push({
              id: randomUUID(),
              version: 1,
              createdAt: now,
              updatedAt: now,
              organizationId: user.organizationId,
              userId: user.id,
              provider: profile.provider,
              subject: profile.subject,
              email: profile.email,
              displayName: profile.displayName,
            });
            audits.push(
              auditRecord("OAUTH_LINKED", user, {
                provider: profile.provider,
                subject: profile.subject,
              }),
            );
          }

          audits.push(
            auditRecord("LOGIN_OAUTH", user, { provider: profile.provider }),
          );
          for (let i = tables["one-time-tokens"].length - 1; i >= 0; i--)
            if (expired(tables["one-time-tokens"][i]))
              tables["one-time-tokens"].splice(i, 1);
          const code = oneTimeRow(
            user,
            "OAUTH_EXCHANGE",
            OAUTH_EXCHANGE_TTL_MS,
          );
          tables["one-time-tokens"].push(code.row);
          return { secret: code.secret, audits };
        },
        (result) => result.audits,
      )
      .then((res) => res.secret);
  }

  async exchangeOneTimeCode(codeRaw: unknown) {
    if (typeof codeRaw !== "string" || !codeRaw)
      throw new BadRequestException("INVALID_OR_EXPIRED_TOKEN");
    const hash = hashSecret(codeRaw);
    const now = new Date().toISOString();
    const user = await this.repo.transact(
      ["one-time-tokens", "users"],
      (tables) => {
        const row = tables["one-time-tokens"].find(
          (x) => x.hash === hash && x.purpose === "OAUTH_EXCHANGE",
        );
        if (!row || row.usedAt || expired(row))
          throw new BadRequestException("INVALID_OR_EXPIRED_TOKEN");
        row.usedAt = now;
        const found = tables.users.find((u) => u.id === row.userId);
        if (!found || found.active === false || found.status === "INVITED")
          throw new UnauthorizedException("INVALID_SESSION");
        return { ...found };
      },
    );
    return this.auth.issueSession(user);
  }

  async listLinks(actor: { id: string }) {
    const user = (await this.repo.list("users")).find((u) => u.id === actor.id);
    if (!user || user.active === false)
      throw new UnauthorizedException("INVALID_SESSION");
    const links = (await this.repo.list("oauth-links"))
      .filter((l) => l.userId === actor.id)
      .map((l) => ({
        provider: String(l.provider),
        email: String(l.email ?? ""),
        displayName: String(l.displayName ?? ""),
        linkedAt: String(l.createdAt),
      }));
    return {
      hasPassword: Boolean(user.passwordHash),
      links,
    };
  }

  async unlinkProvider(actor: { id: string }, providerRaw: string) {
    if (!isProvider(providerRaw))
      throw new NotFoundException("PROVIDER_DISABLED");
    await this.repo.transact(
      ["users", "oauth-links"],
      (tables) => {
        const user = tables.users.find((u) => u.id === actor.id);
        if (!user || user.active === false)
          throw new UnauthorizedException("INVALID_SESSION");
        const userLinks = tables["oauth-links"].filter(
          (l) => l.userId === actor.id,
        );
        const index = tables["oauth-links"].findIndex(
          (l) => l.userId === actor.id && l.provider === providerRaw,
        );
        if (index < 0) throw new NotFoundException("OAUTH_LINK_NOT_FOUND");
        // Never orphan an account that has no password and only one linked OAuth provider.
        if (!user.passwordHash && userLinks.length <= 1)
          throw new ConflictException("CANNOT_UNLINK_LAST_AUTH");
        tables["oauth-links"].splice(index, 1);
        return { ...user };
      },
      (user) => [
        auditRecord("OAUTH_UNLINKED", user, { provider: providerRaw }),
      ],
    );
    return { unlinked: true, provider: providerRaw };
  }
}

/** The business code of a refusal (`BadRequestException("INVALID_OAUTH_STATE")`); null for 5xx. */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof HttpException) || error.getStatus() >= 500)
    return null;
  const body = error.getResponse();
  const message =
    typeof body === "string" ? body : (body as { message?: unknown }).message;
  return typeof message === "string" && /^[A-Z][A-Z0-9_]*$/.test(message)
    ? message
    : null;
}

/**
 * Start and callback are reached by browser navigation, not by the web's API client: a refusal
 * goes back to the web's sign-in callback page with its code (`/auth/callback?error=<CODE>`),
 * which explains it and offers the way back, instead of leaving the person on a JSON body.
 */
async function toBrowser(res: RedirectResponse, run: () => Promise<string>) {
  let target: string;
  try {
    target = await run();
  } catch (error) {
    const code = refusalCode(error);
    if (!code) throw error;
    target = webLink(`/auth/callback?${new URLSearchParams({ error: code })}`);
  }
  res.redirect(302, target);
}

@ApiTags("auth")
@ApiBearerAuth()
@Controller("auth")
export class OAuthController {
  constructor(@Inject(OAuthService) private oauth: OAuthService) {}

  @Public()
  @Get("providers")
  providers() {
    return this.oauth.enabledProviders();
  }

  @Public()
  @Throttle(SENSITIVE)
  @Get("oauth/:provider/start")
  async start(
    @Param("provider") provider: string,
    @Query("returnTo") returnTo: string | undefined,
    @Res() res: RedirectResponse,
  ) {
    await toBrowser(res, async () => {
      const { authorizeUrl } = await this.oauth.startAuth(provider, returnTo);
      return authorizeUrl;
    });
  }

  @Public()
  @Throttle(SENSITIVE)
  @Get("oauth/:provider/callback")
  async callback(
    @Param("provider") provider: string,
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") providerError: string | undefined,
    @Res() res: RedirectResponse,
  ) {
    await toBrowser(res, async () => {
      // The person refused (or the provider failed) on the provider's own page.
      if (providerError) throw new BadRequestException("OAUTH_ACCESS_DENIED");
      const { redirectUrl } = await this.oauth.handleCallback(
        provider,
        code,
        state,
      );
      return redirectUrl;
    });
  }

  @Public()
  @Throttle(SENSITIVE)
  @HttpCode(200)
  @Post("oauth/exchange")
  exchange(
    @Body() body: OAuthExchangeDto,
    @Res({ passthrough: true }) res: CookieResponse,
  ) {
    return withCookie(res, this.oauth.exchangeOneTimeCode(body.code));
  }

  @Get("oauth/links")
  links(@Req() req: SessionRequest) {
    return this.oauth.listLinks(req.user);
  }

  @Throttle(SENSITIVE)
  @HttpCode(200)
  @Post("oauth/link/:provider")
  link(
    @Param("provider") provider: string,
    @Body() body: OAuthLinkDto,
    @Req() req: SessionRequest,
  ) {
    return this.oauth.startAuth(
      provider,
      body?.returnTo ?? "/account",
      "link",
      req.user.id,
    );
  }

  @Throttle(SENSITIVE)
  @Delete("oauth/link/:provider")
  unlink(@Param("provider") provider: string, @Req() req: SessionRequest) {
    return this.oauth.unlinkProvider(req.user, provider);
  }
}
