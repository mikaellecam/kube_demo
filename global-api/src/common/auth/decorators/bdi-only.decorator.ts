import { SetMetadata } from "@nestjs/common";

export const BDI_ONLY_KEY = "bdi_only";

/**
 * Reserve a controller or handler for TRUE Authentik `bdi` membership, refusing
 * the app-side "Accès complet (bureau)" tier.
 *
 * @AllowGroups(AuthGroup.BDI) no longer means this. The bureau tier passes it,
 * by design: "everything the BDI sees except the platform-admin core" is the
 * tier's whole definition. So the core is marked explicitly here, and
 * full-access.spec.ts pins the exact set of files carrying this decorator, plus
 * the inventory of @AllowGroups(AuthGroup.BDI) occurrences, so a new admin
 * surface fails CI until someone classifies it as reserved or widened.
 *
 * NOT used on ImpersonationController, deliberately. It reserves itself in code
 * (requireBdiSession, on the raw cookie identity), and a class-level decorator
 * would run in GroupsGuard ahead of the handler and permanently strand an
 * impersonating BDI: under an active impersonation `request.user` is the
 * TARGET, so POST /impersonation/stop would be refused and they could never
 * come back.
 *
 * Takes an argument so a route can opt back out of a @BdiOnly() class with
 * @BdiOnly(false); the reflector's route-over-class override does the rest.
 */
export const BdiOnly = (enabled = true) => SetMetadata(BDI_ONLY_KEY, enabled);
