import { SetMetadata } from "@nestjs/common";
import type { AcModuleKey } from "../types";

export const AC_MODULE_KEY = "ac_module";

/**
 * Which module of an A&C space this route belongs to (GENERAL-108). A person
 * acting for the org needs read on it for a GET and write for anything else,
 * enforced by `AcModuleGuard`. The verb decides, as in CharterWriteBlockGuard:
 * a POST that only reads (the audience preview) sits in a write flow anyway.
 *
 * Inert for every session but a person acting for an org, so it sits on the
 * controllers the BDE shares with the A&Cs without touching the BDE side.
 *
 * Every controller admitting AC_ACCOUNT carries it or is on the open list in
 * `ac-module-coverage.spec.ts`. The guard fails open on a route without it,
 * like GroupsGuard, so that spec is what stops a new route from being open to
 * every member of every org.
 */
export const AcModule = (module: AcModuleKey) => SetMetadata(AC_MODULE_KEY, module);
