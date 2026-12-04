import { describe, expect, it } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type {
  ResolveInput,
  ResolveOutcome,
  StudentResolverService,
} from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import type { CreateCotisantDto } from "../dto/cotisant.dto";
import { CotisantsService } from "./cotisants.service";

/**
 * The stand's "pas encore de compte" is open to every BDE login, so what it
 * passes the resolver IS the security boundary: never a name match (it would
 * land the payment on, or reveal, someone else's record) and never an email
 * (it would be written to the key a sign-in binds on).
 */
const stand: AuthenticatedUser = {
  sub: "stand-login",
  email: "stand@bde.fr",
  name: "Stand",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.BDE_STAFF,
  orgId: null,
  grants: [],
};

function setup(outcome: ResolveOutcome) {
  const calls: ResolveInput[] = [];
  const resolver = {
    resolveOrCreate: (input: ResolveInput) => {
      calls.push(input);
      return Promise.resolve(outcome);
    },
  } as unknown as StudentResolverService;
  const service = new CotisantsService(
    {} as Database,
    resolver,
    {} as EventEmitter2,
    {} as CotisationBatchesService,
    new MandateService(),
  );
  const resolve = (dto: Partial<CreateCotisantDto>) =>
    service["resolveStudentForCreate"](dto as CreateCotisantDto, stand);
  return { resolve, calls };
}

const ghost = { id: "ghost-1" } as never;

describe("stand ghost creation", () => {
  it("creates a COTISATION ghost with no name match and no email", async () => {
    const { resolve, calls } = setup({ kind: "created", student: ghost });
    await expect(
      resolve({ firstName: " Léa ", lastName: "Martin", promotion: "3A", phone: "0612345678" }),
    ).resolves.toBe("ghost-1");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      firstName: "Léa",
      lastName: "Martin",
      allowNameMatch: false,
      createdVia: "COTISATION",
      createdBy: "stand-login",
    });
    expect(calls[0].schoolEmail ?? null).toBeNull();
  });

  it("needs both names", async () => {
    const { resolve, calls } = setup({ kind: "created", student: ghost });
    await expect(resolve({ firstName: "Léa", lastName: "  " })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(calls).toHaveLength(0);
  });

  it("never hands candidate rows back to a stand login", async () => {
    const { resolve } = setup({
      kind: "ambiguous",
      candidates: [{ id: "someone", phone: "0700000000" }] as never,
      reason: "DUPLICATE_GHOSTS" as never,
    });
    const err = await resolve({ firstName: "Léa", lastName: "Martin" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(JSON.stringify((err as ConflictException).getResponse())).not.toContain("0700000000");
  });
});
