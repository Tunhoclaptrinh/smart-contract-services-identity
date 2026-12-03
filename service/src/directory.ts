import {
  Controller,
  Get,
  Inject,
  Injectable,
  NotFoundException,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  CurrentUser,
  fold,
  Repository,
  RequirePermission,
} from "@sc/nest-common";
import type { Actor, RecordEntity } from "@sc/nest-common";
import { DirectoryPeopleQueryDto } from "./dto";

/** One account a contract drafter may name as a member or signer. */
export interface DirectoryPerson {
  userId: string;
  name: string;
  email: string;
  role: string;
  title: string;
}

export interface DirectoryPeople {
  organization: { id: string; name: string; kind: string };
  items: DirectoryPerson[];
  total: number;
}

/**
 * The people a contract drafter picks members and signers from, as CodeCash's upload form did
 * (`uploadFormOptions`): the active accounts of the drafter's own company, or of a supplier company
 * the contract is with. Other buyers' and the platform's accounts stay hidden, and an unknown or
 * hidden company is the same 404, so the route cannot be used to list who works where.
 */
@Injectable()
export class DirectoryService {
  constructor(@Inject(Repository) private repo: Repository) {}

  async people(
    actor: Actor,
    query: DirectoryPeopleQueryDto,
  ): Promise<DirectoryPeople> {
    const organizationId = query.organizationId ?? actor.organizationId;
    const organization = (await this.repo.list("organizations")).find(
      (row) => row.id === organizationId,
    );
    const own = organizationId === actor.organizationId;
    if (!organization || (!own && organization.kind !== "SUPPLIER"))
      throw new NotFoundException("ORGANIZATION_NOT_FOUND");

    const words = fold(query.search ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const items = (await this.repo.list("users"))
      .filter(
        (user) =>
          user.organizationId === organizationId && user.active !== false,
      )
      .filter((user) => {
        const haystack = fold(`${text(user.displayName)} ${text(user.email)}`);
        return words.every((word) => haystack.includes(word));
      })
      .map(person)
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
    return {
      organization: {
        id: String(organization.id),
        name: text(organization.name),
        kind: text(organization.kind),
      },
      items,
      total: items.length,
    };
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

function person(user: RecordEntity): DirectoryPerson {
  return {
    userId: String(user.id),
    name: text(user.displayName),
    email: text(user.email),
    role: text(user.role),
    title: text(user.title),
  };
}

@ApiTags("directory")
@ApiBearerAuth()
@Controller("directory")
export class DirectoryController {
  constructor(@Inject(DirectoryService) private directory: DirectoryService) {}

  /** `?organizationId=` a supplier company (default: the caller's own), `?search=` name or email. */
  @RequirePermission("contracts:draft-write")
  @Get("people")
  people(@CurrentUser() actor: Actor, @Query() query: DirectoryPeopleQueryDto) {
    return this.directory.people(actor, query);
  }
}
