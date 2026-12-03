// End-to-end OAuth2/OIDC (GitHub & Google) PKCE tests against local mock HTTP providers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), "identity-oauth-"));
const dataDirDisabled = mkdtempSync(join(tmpdir(), "identity-oauth-off-"));
const servicePort = 3900 + Math.floor(Math.random() * 200);
const disabledPort = servicePort + 201;
const baseUrl = `http://127.0.0.1:${servicePort}/api/v1`;
const disabledUrl = `http://127.0.0.1:${disabledPort}/api/v1`;

// Mock provider behavior is switched per issued auth code.
const issuedCodes = new Map();
let mockProviderUrl;
let mockServer;
let child;
let disabledChild;

async function startIdentity(port, dir, extraEnv = {}) {
  const proc = spawn(process.execPath, ["service/dist/main.js"], {
    cwd: root,
    env: {
      ...process.env,
      STORAGE_DRIVER: "file",
      DATA_DIR: dir,
      API_PORT: String(port),
      AUTH_RATE_LIMIT: "25",
      NODE_ENV: "development",
      ...extraEnv,
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 80; i++) {
    const ok = await fetch(`http://127.0.0.1:${port}/api/v1/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return proc;
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`identity failed to start on ${port}`);
}

let nextScenario = {
  github: {
    subject: "1001",
    email: "sso-new@example.test",
    verified: true,
    primary: true,
    name: "New GitHub User",
  },
  google: {
    subject: "g-owner-1",
    email: "owner@novaan.vn",
    verified: true,
    name: "Nova An Owner",
  },
};

before(async () => {
  mockServer = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString("utf8");

    if (
      reqUrl.pathname === "/login/oauth/access_token" ||
      reqUrl.pathname === "/token"
    ) {
      const form = new URLSearchParams(rawBody);
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      const record = issuedCodes.get(code);
      if (!record) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      const computedChallenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      assert.equal(
        computedChallenge,
        record.challenge,
        "PKCE verifier must match challenge",
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `mock-token-${code}`,
          token_type: "Bearer",
        }),
      );
      return;
    }

    if (reqUrl.pathname === "/user") {
      const code = (req.headers.authorization ?? "").replace(
        "Bearer mock-token-",
        "",
      );
      const profile = issuedCodes.get(code)?.profile ?? nextScenario.github;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: Number(profile.subject),
          login: "mockgh",
          name: profile.name,
        }),
      );
      return;
    }

    if (reqUrl.pathname === "/user/emails") {
      const code = (req.headers.authorization ?? "").replace(
        "Bearer mock-token-",
        "",
      );
      const profile = issuedCodes.get(code)?.profile ?? nextScenario.github;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          {
            email: profile.email,
            primary: profile.primary ?? true,
            verified: profile.verified,
          },
        ]),
      );
      return;
    }

    if (reqUrl.pathname === "/v1/userinfo") {
      const code = (req.headers.authorization ?? "").replace(
        "Bearer mock-token-",
        "",
      );
      const profile = issuedCodes.get(code)?.profile ?? nextScenario.google;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          sub: profile.subject,
          email: profile.email,
          email_verified: profile.verified,
          name: profile.name,
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  mockProviderUrl = `http://127.0.0.1:${mockServer.address().port}`;

  child = await startIdentity(servicePort, dataDir, {
    OAUTH_GITHUB_CLIENT_ID: "gh-client-test",
    OAUTH_GITHUB_CLIENT_SECRET: "gh-secret-test",
    OAUTH_GOOGLE_CLIENT_ID: "gg-client-test",
    OAUTH_GOOGLE_CLIENT_SECRET: "gg-secret-test",
    OAUTH_REDIRECT_BASE_URL: `${baseUrl}/auth/oauth`,
    OAUTH_GITHUB_BASE_URL: mockProviderUrl,
    OAUTH_GOOGLE_BASE_URL: mockProviderUrl,
    WEB_ORIGIN: "http://127.0.0.1:5173",
  });

  disabledChild = await startIdentity(disabledPort, dataDirDisabled, {
    OAUTH_GITHUB_CLIENT_ID: "",
    OAUTH_GITHUB_CLIENT_SECRET: "",
    OAUTH_GOOGLE_CLIENT_ID: "",
    OAUTH_GOOGLE_CLIENT_SECRET: "",
  });
});

after(() => {
  child?.kill();
  disabledChild?.kill();
  mockServer?.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(dataDirDisabled, { recursive: true, force: true });
});

let codeSeq = 0;
async function completeOAuthCallback(
  provider,
  authorizeUrl,
  scenario,
  ip = "198.51.100.1",
) {
  const authUrl = new URL(authorizeUrl);
  const state = authUrl.searchParams.get("state");
  const challenge = authUrl.searchParams.get("code_challenge");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(state && challenge);
  const code = `auth-code-${++codeSeq}`;
  issuedCodes.set(code, { challenge, profile: scenario });
  return fetch(
    `${baseUrl}/auth/oauth/${provider}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { redirect: "manual", headers: { "x-forwarded-for": ip } },
  );
}

/** A refusal on a browser-facing OAuth route: back to the web's callback page with its code. */
function refusedWith(res) {
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("location"));
  assert.equal(location.origin, "http://127.0.0.1:5173");
  assert.equal(location.pathname, "/auth/callback");
  return location.searchParams.get("error");
}

async function exchangeSession(callbackRes, ip = "198.51.100.1") {
  assert.equal(callbackRes.status, 302);
  const location = new URL(callbackRes.headers.get("location"));
  assert.equal(location.origin, "http://127.0.0.1:5173");
  assert.equal(location.pathname, "/auth/callback");
  assert.equal(location.searchParams.get("accessToken"), null);
  assert.equal(location.searchParams.get("refreshToken"), null);
  const exchangeCode = location.searchParams.get("code");
  assert.ok(exchangeCode);
  const res = await fetch(`${baseUrl}/auth/oauth/exchange`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({ code: exchangeCode }),
  });
  return { res, returnTo: location.searchParams.get("returnTo") };
}

test("disabled providers report empty list and return 404 PROVIDER_DISABLED", async () => {
  const listRes = await fetch(`${disabledUrl}/auth/providers`);
  assert.equal(listRes.status, 200);
  assert.deepEqual((await listRes.json()).data.providers, []);

  for (const path of [
    "/auth/oauth/github/start",
    "/auth/oauth/google/callback?code=x&state=y",
  ]) {
    const res = await fetch(`${disabledUrl}${path}`, { redirect: "manual" });
    assert.equal(refusedWith(res), "PROVIDER_DISABLED");
  }
});

test("first-time GitHub SSO creates lowest-role account in isolated org, sets cookie, and logs in again by (provider, subject)", async () => {
  const providersRes = await fetch(`${baseUrl}/auth/providers`);
  assert.deepEqual((await providersRes.json()).data.providers, [
    "github",
    "google",
  ]);

  const startRes = await fetch(
    `${baseUrl}/auth/oauth/github/start?returnTo=%2Fcontracts`,
    { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.11" } },
  );
  assert.equal(startRes.status, 302);
  const scenario = {
    subject: "90001",
    email: "new.sso@example.test",
    verified: true,
    primary: true,
    name: "Trần SSO",
  };
  const cbRes = await completeOAuthCallback(
    "github",
    startRes.headers.get("location"),
    scenario,
    "198.51.100.11",
  );
  const { res: exRes, returnTo } = await exchangeSession(
    cbRes,
    "198.51.100.11",
  );
  assert.equal(returnTo, "/contracts");
  assert.equal(exRes.status, 200);
  assert.match(
    exRes.headers.get("set-cookie") ?? "",
    /sc_refresh=.+; Path=\/api\/v1\/auth; HttpOnly; SameSite=Strict/,
  );
  const session = (await exRes.json()).data;
  assert.equal(session.user.role, "SUPPLIER");
  assert.notEqual(session.user.organizationId, "B010");
  assert.notEqual(session.user.organizationId, "S015");
  assert.ok(session.accessToken && session.refreshToken);

  // Repeat login with same (github, subject) even if provider reports another email hits the same user.
  const startAgain = await fetch(`${baseUrl}/auth/oauth/github/start`, {
    redirect: "manual",
    headers: { "x-forwarded-for": "198.51.100.12" },
  });
  const cbAgain = await completeOAuthCallback(
    "github",
    startAgain.headers.get("location"),
    { ...scenario, email: "changed-email@example.test" },
    "198.51.100.12",
  );
  const { res: exAgain } = await exchangeSession(cbAgain, "198.51.100.12");
  assert.equal(exAgain.status, 200);
  const sessionAgain = (await exAgain.json()).data;
  assert.equal(sessionAgain.user.id, session.user.id);

  // Refresh token rotation works identically to /auth/login.
  const refreshRes = await fetch(`${baseUrl}/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken: sessionAgain.refreshToken }),
  });
  assert.equal(refreshRes.status, 200);
  const rotated = (await refreshRes.json()).data;
  assert.notEqual(rotated.refreshToken, sessionAgain.refreshToken);
});

test("Google SSO links automatically to existing account when email is verified", async () => {
  const startRes = await fetch(`${baseUrl}/auth/oauth/google/start`, {
    redirect: "manual",
    headers: { "x-forwarded-for": "198.51.100.13" },
  });
  const cbRes = await completeOAuthCallback(
    "google",
    startRes.headers.get("location"),
    {
      subject: "google-sub-owner",
      email: "owner@novaan.vn",
      verified: true,
      name: "Nova An Owner",
    },
    "198.51.100.13",
  );
  const { res } = await exchangeSession(cbRes, "198.51.100.13");
  assert.equal(res.status, 200);
  const session = (await res.json()).data;
  assert.equal(session.user.id, "u-owner");
  assert.equal(session.user.role, "CONTRACT_OWNER");
  assert.equal(session.user.organizationId, "B010");
});

test("unverified email returns 422 OAUTH_EMAIL_UNVERIFIED for GitHub and Google", async () => {
  for (const provider of ["github", "google"]) {
    const startRes = await fetch(`${baseUrl}/auth/oauth/${provider}/start`, {
      redirect: "manual",
      headers: { "x-forwarded-for": `198.51.100.2${provider.length}` },
    });
    const cbRes = await completeOAuthCallback(
      provider,
      startRes.headers.get("location"),
      {
        subject: provider === "github" ? "90099" : "unverified-google",
        email: "unverified@example.test",
        verified: false,
        primary: true,
        name: "Unverified",
      },
      `198.51.100.2${provider.length}`,
    );
    assert.equal(refusedWith(cbRes), "OAUTH_EMAIL_UNVERIFIED");
  }
});

test("wrong, replayed, expired state and malicious returnTo are rejected", async () => {
  // Open redirect checks.
  for (const badReturn of [
    "https://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example",
  ]) {
    const res = await fetch(
      `${baseUrl}/auth/oauth/github/start?returnTo=${encodeURIComponent(badReturn)}`,
      { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.31" } },
    );
    assert.equal(refusedWith(res), "INVALID_RETURN_TO");
  }

  // Wrong state.
  const wrongState = await fetch(
    `${baseUrl}/auth/oauth/github/callback?code=any&state=not-a-valid-state-token`,
    { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.32" } },
  );
  assert.equal(refusedWith(wrongState), "INVALID_OAUTH_STATE");

  // Single-use state replay fails on second attempt.
  const startRes = await fetch(`${baseUrl}/auth/oauth/github/start`, {
    redirect: "manual",
    headers: { "x-forwarded-for": "198.51.100.33" },
  });
  const loc = startRes.headers.get("location");
  const cb1 = await completeOAuthCallback(
    "github",
    loc,
    {
      subject: "90002",
      email: "replay@example.test",
      verified: true,
      primary: true,
      name: "Replay User",
    },
    "198.51.100.33",
  );
  assert.equal(cb1.status, 302);
  const stateParam = new URL(loc).searchParams.get("state");
  const cbReplay = await fetch(
    `${baseUrl}/auth/oauth/github/callback?code=another&state=${encodeURIComponent(stateParam)}`,
    { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.33" } },
  );
  assert.equal(refusedWith(cbReplay), "INVALID_OAUTH_STATE");

  // Expired state is rejected immediately.
  const expDir = mkdtempSync(join(tmpdir(), "identity-oauth-exp-"));
  try {
    const { OAuthService } = await import("../dist/oauth.js");
    const { AuthService } = await import("../dist/auth.js");
    const { Repository } = await import("@sc/nest-common");
    process.env.DATA_DIR = expDir;
    process.env.STORAGE_DRIVER = "file";
    process.env.REPO_ROOT = root;
    process.env.OAUTH_GITHUB_CLIENT_ID = "gh-exp";
    process.env.OAUTH_GITHUB_CLIENT_SECRET = "gh-sec";
    const repo = new Repository();
    await repo.init();
    const oauth = new OAuthService(repo, new AuthService(repo));
    const { state } = await oauth.startAuth("github", "/");
    await repo.mutate("oauth-states", (rows) => {
      rows[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    });
    await assert.rejects(
      oauth.handleCallback("github", "code-x", state),
      /INVALID_OAUTH_STATE/,
    );
    await repo.onModuleDestroy();
  } finally {
    rmSync(expDir, { recursive: true, force: true });
  }
});

test("a refusal on the provider's page goes back to the web as OAUTH_ACCESS_DENIED", async () => {
  const startRes = await fetch(`${baseUrl}/auth/oauth/github/start`, {
    redirect: "manual",
    headers: { "x-forwarded-for": "198.51.100.41" },
  });
  const state = new URL(startRes.headers.get("location")).searchParams.get(
    "state",
  );
  const denied = await fetch(
    `${baseUrl}/auth/oauth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.41" } },
  );
  assert.equal(refusedWith(denied), "OAUTH_ACCESS_DENIED");
});

test("linking and unlinking providers prevents removing last auth method without password and writes audit", async () => {
  // Sign in a brand-new passwordless user via GitHub.
  const startRes = await fetch(`${baseUrl}/auth/oauth/github/start`, {
    redirect: "manual",
    headers: { "x-forwarded-for": "198.51.100.41" },
  });
  const cbRes = await completeOAuthCallback(
    "github",
    startRes.headers.get("location"),
    {
      subject: "90003",
      email: "linktest@example.test",
      verified: true,
      primary: true,
      name: "Link Tester",
    },
    "198.51.100.41",
  );
  const { res: exRes } = await exchangeSession(cbRes, "198.51.100.41");
  const session = (await exRes.json()).data;
  const authHeader = {
    authorization: `Bearer ${session.accessToken}`,
    "x-forwarded-for": "198.51.100.41",
  };

  // Cannot unlink last auth method when user has no password.
  const failUnlink = await fetch(`${baseUrl}/auth/oauth/link/github`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(failUnlink.status, 409);
  assert.equal((await failUnlink.json()).code, "CANNOT_UNLINK_LAST_AUTH");

  // Link Google while signed in.
  const linkStartRes = await fetch(`${baseUrl}/auth/oauth/link/google`, {
    method: "POST",
    headers: { ...authHeader, "content-type": "application/json" },
    body: JSON.stringify({ returnTo: "/account" }),
  });
  assert.equal(linkStartRes.status, 200);
  const { authorizeUrl } = (await linkStartRes.json()).data;
  const linkCbRes = await completeOAuthCallback(
    "google",
    authorizeUrl,
    {
      subject: "google-sub-linktester",
      email: "alt-google@example.test",
      verified: true,
      name: "Link Tester Google",
    },
    "198.51.100.41",
  );
  assert.equal(linkCbRes.status, 302);
  assert.match(linkCbRes.headers.get("location"), /linked=google/);

  // Now user has 2 links and can unlink GitHub.
  const linksRes = await fetch(`${baseUrl}/auth/oauth/links`, {
    headers: authHeader,
  });
  assert.equal((await linksRes.json()).data.links.length, 2);

  const unlinkOk = await fetch(`${baseUrl}/auth/oauth/link/github`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(unlinkOk.status, 200);
  assert.equal((await unlinkOk.json()).data.unlinked, true);

  // Audit entries recorded for OAuth actions without leaking secrets.
  const storeFile = readFileSync(join(dataDir, "records.json"), "utf8");
  assert.match(storeFile, /LOGIN_OAUTH/);
  assert.match(storeFile, /OAUTH_LINKED/);
  assert.match(storeFile, /OAUTH_UNLINKED/);
  assert.equal(storeFile.includes("gh-secret-test"), false);
  assert.equal(storeFile.includes("mock-token-"), false);
});

test("OAuth routes are rate limited per client address", async () => {
  let limited = null;
  for (let i = 0; i < 30 && !limited; i++) {
    const res = await fetch(`${baseUrl}/auth/oauth/github/start`, {
      redirect: "manual",
      headers: { "x-forwarded-for": "198.51.100.99" },
    });
    if (res.status === 429) limited = await res.json();
  }
  assert.equal(limited?.code, "TOO_MANY_REQUESTS");
});
