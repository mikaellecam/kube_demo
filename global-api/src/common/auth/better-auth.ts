import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { isAppLinkCallback, readAppLinkConfig, type AppLinkConfig } from "./app-link";
import { envList, envOr } from "@common/config/env";
import { genericOAuth } from "better-auth/plugins";
import { bearer } from "better-auth/plugins";
import { oneTimeToken } from "better-auth/plugins";
import { expo } from "@better-auth/expo";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@common/database/schema";

export type BetterAuthInstance = ReturnType<typeof createAuth>;

/** How long an account-link code stays usable. Short: both sessions are open. */
export const LINK_CODE_TTL_MINUTES = 5;

/**
 * A link code a human retypes off one screen into another, so it is short and
 * unambiguous rather than long and random-looking: 8 chars from a 32-symbol
 * alphabet (~40 bits) with I/O/0/1 removed so nobody mistypes them.
 *
 * `randomInt` is the CSPRNG, and rejection-free because 32 divides evenly into
 * its range — no modulo bias.
 */
export function generateLinkCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 8; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

function requireEnv(key: string): string {
  const v = process.env[key];
  if (!v) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return v;
}

/**
 * Fallback group for a user Authentik sent no `groups` claim for. Authentik is
 * the source of truth; this only smooths a first login that happens before the
 * user has been placed in a group.
 *
 * It may ONLY ever infer `students` — the unprivileged group.
 *
 * It used to also return `["bde"]` for an `@bde-insa-hdf.com` address, which
 * was a privilege-escalation path: `mapProfileToUser` runs with
 * `overrideUserInfo: true`, so this is re-evaluated on EVERY sign-in rather than
 * just the first, and Authentik's default user-settings flow lets a user edit
 * their own email address (the brand sets no `default_user_change_email`, so
 * Authentik's default of `true` applies). Anyone able to reach a state with no
 * group claim could therefore choose to be resolved as BDE_STAFF — which lifts
 * the blanket student block in SessionGuard and opens every route gated on group
 * alone.
 *
 * Inferring nothing at all would be stricter still: `resolveAuthGroup` returns
 * null and SessionGuard answers 403 GROUP_NOT_RECOGNISED, which is also the
 * signal that a provider's `groups` scope mapping is missing. That is the right
 * end state, but it locks out anyone not yet placed in a group, so the
 * unprivileged arm is kept until the production provider's mapping is confirmed.
 *
 * @insa-hdf.fr → students
 * anything else → no group (SessionGuard rejects the request)
 */
function inferGroupsFromEmail(email: string, existing: string[]): string[] {
  if (existing.length > 0) return existing;
  if (email.toLowerCase().endsWith("@insa-hdf.fr")) return ["students"];
  return [];
}

/**
 * Which mobile variants this environment serves. Production ships only the
 * `bdi` scheme; a staging API serves the staging app and must be told so.
 * Non-production defaults to all three so local development works unconfigured.
 *
 * Exported because the App Link fallback page (auth-callback.controller.ts) has
 * to hand the session to the SAME scheme this trusts as an origin. Two copies of
 * this default would drift, and the failure — a callback delivered to a scheme
 * the server rejects — only shows up on a real device.
 */
export function resolveMobileSchemes(): string[] {
  return envList(
    "MOBILE_APP_SCHEMES",
    process.env.NODE_ENV === "production" ? ["bdi"] : ["bdi", "bdi-dev", "bdi-staging"],
  ).map((s) => s.replace(/:\/*$/, ""));
}

/**
 * The mobile OAuth callback: a single-use code bound to the app, never the session itself.
 *
 * THE HOLE THIS CLOSES
 *
 * `@better-auth/expo` finishes a native sign-in by putting the session's raw
 * `Set-Cookie` on the callback URL as `?cookie=` (custom schemes only; it bails
 * out on https, which is why the Android App Link used to need a hook of its own
 * to do the same). Anyone who saw that URL held a working session: an app
 * registering `bdi://`, or the browser history of a device whose App Link
 * verification failed and that rendered the rescue page instead.
 *
 * THE FLOW (GENERAL-120)
 *
 *   1. The app mints a random verifier and puts sha256(verifier) on its
 *      callbackURL as `?cc=`. It rides through the OAuth state (stored in the
 *      verification table), so no extra endpoint is needed to deliver it.
 *   2. This hook stores the `Set-Cookie` under a random code bound to that
 *      challenge, for MOBILE_CODE_TTL_SECONDS, and redirects with `?code=`.
 *   3. The app POSTs code + verifier to /mobile/redeem-code over TLS and gets
 *      the cookie back as a real Set-Cookie, which the expo client stores.
 *
 * A code that is merely single-use would not help: an app holding an
 * intercepted callback redeems it first, because it renders nothing. Binding it
 * to a verifier only the real app holds is the whole point. The challenge
 * itself may leak (it sits in the redirect); a hash does not give the verifier
 * back.
 *
 * Registered AFTER expo() so it sees, and strips, the `?cookie=` that plugin
 * adds to custom-scheme redirects. The App Link is matched on origin + pathname
 * exactly, never a prefix, so no other https redirect can ever be touched.
 *
 * A callback without `cc` gets no session at all: the cookie is stripped and
 * nothing replaces it. Only builds from before the code (bundle < 1.0.26, all on
 * runtime 1.0.0) sent one, and since 2026-10-13 the update gate's minimum
 * runtime walls those anyway, so their `?cookie=` hand-off was retired.
 */
export const MOBILE_CODE_TTL_SECONDS = 60;
const CHALLENGE_PARAM = "cc";
const mobileCodeIdentifier = (code: string) => `mobile-callback-code:${code}`;

/** What the app puts in `?cc=`: sha256(verifier), hex. */
export function challengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("hex");
}

/**
 * The redirect the callback should send instead, or null to leave it alone.
 * Pure (storage is passed in as `mintCode`) so the decision is testable
 * without a running better-auth.
 */
export async function mobileCallbackRedirect(
  location: string,
  setCookie: string | null,
  target: { appLink: AppLinkConfig | null; isTrustedOrigin: (url: string) => boolean },
  mintCode: (challenge: string, setCookie: string) => Promise<string>,
): Promise<string | null> {
  // Nothing to hand over unless this response actually carries a session.
  if (!setCookie?.includes("session_token=")) return null;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  const isAppLink = target.appLink !== null && isAppLinkCallback(location, target.appLink);
  // The same test expo() applies before attaching its cookie to a custom scheme.
  const isAppScheme =
    url.protocol !== "http:" && url.protocol !== "https:" && target.isTrustedOrigin(location);
  if (!isAppLink && !isAppScheme) return null;

  // Never the session itself on an app redirect: expo() puts it on bdi://.
  url.searchParams.delete("cookie");
  const challenge = url.searchParams.get(CHALLENGE_PARAM);
  if (challenge) url.searchParams.set("code", await mintCode(challenge, setCookie));
  return url.toString();
}

/** The cookie a stored code releases for this verifier, or null. */
export function redeemedCookie(
  stored: { value: string; expiresAt: Date } | null,
  verifier: string,
  now = new Date(),
): string | null {
  if (!stored || stored.expiresAt <= now) return null;
  const { challenge, cookie } = JSON.parse(stored.value) as { challenge: string; cookie: string };
  const expected = Buffer.from(challenge);
  const actual = Buffer.from(challengeFor(verifier));
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? cookie : null;
}

export function mobileCallbackCode(appLink: AppLinkConfig | null): BetterAuthPlugin {
  return {
    id: "bde-mobile-callback-code",
    hooks: {
      after: [
        {
          matcher: (context: { path?: string }) =>
            !!(
              context.path?.startsWith("/callback") || context.path?.startsWith("/oauth2/callback")
            ),
          handler: createAuthMiddleware(async (ctx) => {
            const headers = ctx.context.responseHeaders;
            const location = headers?.get("location");
            if (!location) return;
            const redirect = await mobileCallbackRedirect(
              location,
              headers?.get("set-cookie") ?? null,
              { appLink, isTrustedOrigin: (url) => ctx.context.isTrustedOrigin(url) },
              async (challenge, cookie) => {
                const code = randomBytes(32).toString("hex");
                await ctx.context.internalAdapter.createVerificationValue({
                  identifier: mobileCodeIdentifier(code),
                  value: JSON.stringify({ challenge, cookie }),
                  expiresAt: new Date(Date.now() + MOBILE_CODE_TTL_SECONDS * 1000),
                });
                return code;
              },
            );
            if (redirect) ctx.setHeader("location", redirect);
          }),
        },
      ],
    },
    endpoints: {
      redeemMobileCallbackCode: createAuthEndpoint(
        "/mobile/redeem-code",
        { method: "POST" },
        async (ctx) => {
          const { code, verifier } = (ctx.body ?? {}) as Record<string, unknown>;
          let cookie: string | null = null;
          if (typeof code === "string" && typeof verifier === "string") {
            const identifier = mobileCodeIdentifier(code);
            const stored = await ctx.context.internalAdapter.findVerificationValue(identifier);
            // Burned on ANY attempt, right verifier or wrong: one try per code.
            if (stored)
              await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
            cookie = redeemedCookie(stored, verifier);
          }
          // One answer for every failure, malformed body included.
          if (!cookie) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- better-call types APIError as a bare constructor; it is an Error subclass at runtime.
            throw new APIError("UNAUTHORIZED", {
              message: "La connexion a expiré. Réessaie de te connecter.",
            });
          }
          // Replayed as one comma-joined header: only the expo client reads this
          // route, and it parses exactly that shape (it is what `?cookie=` carried).
          ctx.setHeader("set-cookie", cookie);
          return ctx.json({ ok: true });
        },
      ),
    },
  };
}

/**
 * Fingerprint / Face ID sign-in once a mobile session has expired (GENERAL-122).
 *
 * Sessions slide (30 days, refreshed on use), so an active student never signs
 * in again. This is for the one who comes back after longer: instead of
 * Authentik, the app proves it is the same device, behind its biometrics.
 *
 *   1. With a session, the app asks for a device credential: a random token the
 *      server keeps only as a hash, tied to this user and to the session it
 *      came from. The app stores it in the Keychain / Keystore behind
 *      biometrics, so only a fingerprint or a face can read it back.
 *   2. Session gone, the app reads it (the OS prompts) and trades it at
 *      /mobile/device-session for a fresh session, which the credential is then
 *      tied to. An Authentik sign-in re-ties it too (/mobile/device-credential/link).
 *
 * Revoking that session (Appareils connectés, "revoke all", the admin's revoke
 * in admin-users.controller.ts) deletes the credential with it, so a revoked
 * device cannot come back without Authentik. Neither can a disabled or deleted
 * account. And it dies MOBILE_DEVICE_TTL_DAYS after it was issued, whatever
 * happens: past that, Authentik again, so an account closed there cannot be
 * kept alive from here forever.
 *
 * Kept in better-auth's `verification` table, identifier
 * `mobile-device:<userId>:<deviceId>`: no migration, and each row carries its
 * own expiry.
 */
export const MOBILE_DEVICE_TTL_DAYS = 90;
export const mobileDevicePrefix = (userId: string) => `mobile-device:${userId}:`;
const mobileDeviceIdentifier = (credentialId: string) => `mobile-device:${credentialId}`;
type StoredDevice = { tokenHash: string; sessionToken: string };

const hashDeviceToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** True when `token` is the one this stored credential was issued with. */
export function deviceTokenMatches(storedValue: string, token: string): boolean {
  const { tokenHash } = JSON.parse(storedValue) as StoredDevice;
  const expected = Buffer.from(tokenHash);
  const actual = Buffer.from(hashDeviceToken(token));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const retied = (storedValue: string, sessionToken: string) =>
  JSON.stringify({ ...(JSON.parse(storedValue) as StoredDevice), sessionToken });

export function mobileDeviceLogin(
  isDisabled: (userId: string) => Promise<boolean>,
): BetterAuthPlugin {
  // One answer for every refusal.
  const refuse = () =>
    new APIError("UNAUTHORIZED", { message: "Reconnecte-toi avec ton mot de passe." });
  const ownCredential = (credentialId: unknown, userId: string): credentialId is string =>
    typeof credentialId === "string" && credentialId.startsWith(`${userId}:`);

  return {
    id: "bde-mobile-device-login",
    endpoints: {
      createMobileDeviceCredential: createAuthEndpoint(
        "/mobile/device-credential",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const { session } = ctx.context.session;
          const credentialId = `${session.userId}:${randomBytes(16).toString("hex")}`;
          const token = randomBytes(32).toString("hex");
          const stored: StoredDevice = {
            tokenHash: hashDeviceToken(token),
            sessionToken: session.token,
          };
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: mobileDeviceIdentifier(credentialId),
            value: JSON.stringify(stored),
            expiresAt: new Date(Date.now() + MOBILE_DEVICE_TTL_DAYS * 86_400_000),
          });
          return ctx.json({ credentialId, token });
        },
      ),
      signInMobileDevice: createAuthEndpoint(
        "/mobile/device-session",
        { method: "POST" },
        async (ctx) => {
          const { credentialId, token } = (ctx.body ?? {}) as Record<string, unknown>;
          if (typeof credentialId !== "string" || typeof token !== "string") {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- see redeemMobileCallbackCode.
            throw refuse();
          }
          const identifier = mobileDeviceIdentifier(credentialId);
          const stored = await ctx.context.internalAdapter.findVerificationValue(identifier);
          // A wrong token is refused but does not delete the credential: the
          // credential id is not secret enough to let anyone burn it.
          if (
            !stored ||
            stored.expiresAt <= new Date() ||
            !deviceTokenMatches(stored.value, token)
          ) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- see redeemMobileCallbackCode.
            throw refuse();
          }
          // The row exists, so the id is one we minted: its prefix is the user.
          const userId = credentialId.slice(0, credentialId.indexOf(":"));
          const user = await ctx.context.internalAdapter.findUserById(userId);
          if (!user || (await isDisabled(userId))) {
            await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- see redeemMobileCallbackCode.
            throw refuse();
          }
          const session = await ctx.context.internalAdapter.createSession(userId);
          await setSessionCookie(ctx, { session, user });
          await ctx.context.internalAdapter.updateVerificationByIdentifier(identifier, {
            value: retied(stored.value, session.token),
          });
          return ctx.json({ ok: true });
        },
      ),
      linkMobileDeviceCredential: createAuthEndpoint(
        "/mobile/device-credential/link",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const { credentialId } = (ctx.body ?? {}) as Record<string, unknown>;
          const { session } = ctx.context.session;
          const stored = ownCredential(credentialId, session.userId)
            ? await ctx.context.internalAdapter.findVerificationValue(
                mobileDeviceIdentifier(credentialId),
              )
            : null;
          // Gone, expired or someone else's: the app drops its copy.
          if (!stored || stored.expiresAt <= new Date()) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- see redeemMobileCallbackCode.
            throw new APIError("NOT_FOUND", { message: "Identifiant d'appareil inconnu." });
          }
          await ctx.context.internalAdapter.updateVerificationByIdentifier(stored.identifier, {
            value: retied(stored.value, session.token),
          });
          return ctx.json({ ok: true });
        },
      ),
      deleteMobileDeviceCredential: createAuthEndpoint(
        "/mobile/device-credential/delete",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const { credentialId } = (ctx.body ?? {}) as Record<string, unknown>;
          if (ownCredential(credentialId, ctx.context.session.user.id)) {
            await ctx.context.internalAdapter.deleteVerificationByIdentifier(
              mobileDeviceIdentifier(credentialId),
            );
          }
          return ctx.json({ ok: true });
        },
      ),
    },
    hooks: {
      // BEFORE, while the session doing the revoking still exists ("revoke all"
      // deletes it too). Only ever touches the caller's own credentials.
      before: [
        {
          matcher: (context: { path?: string }) =>
            context.path === "/revoke-session" ||
            context.path === "/revoke-sessions" ||
            context.path === "/revoke-other-sessions",
          handler: createAuthMiddleware(async (ctx) => {
            // bearer() turns an Authorization header into the session cookie for
            // the endpoint only, not for other plugins' hooks: read it here too.
            const bearerToken = ctx.headers
              ?.get("authorization")
              ?.replace(/^Bearer /i, "")
              .split(".")[0];
            const current =
              (await getSessionFromCtx(ctx)) ??
              (bearerToken ? await ctx.context.internalAdapter.findSession(bearerToken) : null);
            if (!current) return;
            const revoked = (ctx.body as { token?: unknown } | undefined)?.token;
            const drop = (device: StoredDevice) =>
              ctx.path === "/revoke-session"
                ? device.sessionToken === revoked
                : ctx.path === "/revoke-other-sessions"
                  ? device.sessionToken !== current.session.token
                  : true;
            const rows = await ctx.context.adapter.findMany<{ identifier: string; value: string }>({
              model: "verification",
              where: [
                {
                  field: "identifier",
                  operator: "starts_with",
                  value: mobileDevicePrefix(current.user.id),
                },
              ],
            });
            for (const row of rows) {
              if (drop(JSON.parse(row.value) as StoredDevice)) {
                await ctx.context.internalAdapter.deleteVerificationByIdentifier(row.identifier);
              }
            }
          }),
        },
      ],
    },
  };
}

export function createAuth(db: NodePgDatabase<typeof schema>) {
  const issuer = requireEnv("AUTHENTIK_ISSUER");
  const frontendUrl = requireEnv("FRONTEND_URL");
  // Read once at boot so a malformed App Link config fails startup loudly
  // rather than at the first sign-in on a real device.
  const appLink = readAppLinkConfig();
  // Only a developer's own machine — never staging, never production.
  const isLocalDev = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "local";
  const mobileSchemes = resolveMobileSchemes();
  // Authentik's OIDC endpoints, PINNED rather than discovered.
  //
  // WHY THIS IS NOT `discoveryUrl`
  //
  // better-auth fetches the discovery document on EVERY `/sign-in/oauth2` and
  // AGAIN inside `validateAuthorizationCode` on the callback, with no caching
  // and no timeout (generic-oauth/routes.mjs and generic-oauth/index.mjs: each
  // call site is guarded only by `if (c.discoveryUrl)`). So every sign-in
  // attempt, successful or not, cost two server-side HTTPS round trips to
  // Authentik — and Authentik runs Django with `CONN_MAX_AGE=0`, so each one
  // opened a brand-new PostgreSQL connection, which Postgres serves by forking
  // a backend process.
  //
  // On 2026-09-02 that took the platform down for 8 minutes. Measured on the
  // box: the `.well-known/openid-configuration` flood carried `user_agent:
  // Bun/1.4.0` from our own IP (this API, not browsers), 18% of all Authentik
  // requests, at p50 525 ms and p95 21.8 s. Process creation went 5.6 -> 32.8/s
  // and context switches 1.7k -> 17k/s until the 97 usable connection slots
  // were gone. A refused connection costs ~1 ms and a successful one ~500 ms,
  // so retrying was CHEAPER than succeeding and the failure sustained itself.
  //
  // Pinning these three removes the API's discovery traffic entirely: sign-in
  // initiation now talks to Authentik zero times.
  //
  // Derived from the issuer's ORIGIN, not hardcoded, so staging and local point
  // at their own Authentik. Note these three endpoints are global in Authentik,
  // NOT per-application — only `issuer`, `jwks_uri` and `end_session_endpoint`
  // carry the application slug. Verified against the live discovery document
  // 2026-09-03. If Authentik ever moves them, this is the one place to change.
  const authentikOrigin = new URL(issuer).origin;
  const authorizationUrl = `${authentikOrigin}/application/o/authorize/`;
  const tokenUrl = `${authentikOrigin}/application/o/token/`;
  const userInfoUrl = `${authentikOrigin}/application/o/userinfo/`;

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    secret: requireEnv("BETTER_AUTH_SECRET"),
    baseURL: requireEnv("BETTER_AUTH_URL"),
    // One Authentik user = one better-auth user, never two sharing a row.
    //
    // By default a sign-in whose Authentik `sub` is unknown but whose email
    // already belongs to a user is LINKED into that user, and Authentik's email
    // mapping always sends `email_verified: True`, so the gate never holds.
    // Authentik does not enforce unique emails, so a second Authentik user with
    // somebody's address (a hand-provisioned account, a re-created one) would be
    // merged into their row, and `overrideUserInfo` would then flip its groups to
    // whichever login signed in last. A role-account group landing on a person
    // makes `is_role_account` stick on them for good.
    //
    // Refused instead: that sign-in fails with `account_not_linked` and lands on
    // the dashboard login page. Logins already linked are untouched, since they
    // are found by their own `sub`. The one legitimate "several logins, one
    // person" case goes through `student_identities`, never through this.
    account: { accountLinking: { disableImplicitLinking: true } },
    // FRONTEND_URL is the dashboard. The bdi:// entries are the Expo mobile
    // app's deep-link scheme (must match app.json `scheme` + expoClient scheme);
    // the exp:// wildcards let the Expo dev client complete the OAuth callback
    // in development only.
    trustedOrigins: [
      frontendUrl,
      // Mobile deep-link schemes this environment must trust. The Expo app
      // ships ONE PER VARIANT — `bdi` (production), `bdi-staging`, `bdi-dev`
      // (see the app's app.config.ts) — and the better-auth Expo client sends
      // its scheme as the `expo-origin` header on every API call. A scheme
      // missing from this list fails the origin check with 403 INVALID_ORIGIN
      // and sign-in becomes impossible for that variant. The scheme is also the
      // iOS OAuth callback target, so it must be trusted for the redirect too.
      ...mobileSchemes.flatMap((s) => [`${s}://`, `${s}://*`]),
      // The verified Android App Link callback, when configured. Redirecting
      // there has to pass better-auth's own origin check.
      ...(appLink ? [appLink.url.origin, `${appLink.url.origin}/*`] : []),
      // Expo Go / dev-client origins, for LOCAL development only. Gated on an
      // explicit "development" rather than `!== "production"`, because a
      // deployed staging box runs NODE_ENV=staging and has no business
      // trusting exp:// or a LAN wildcard.
      ...(process.env.NODE_ENV === "development"
        ? ["exp://", "exp://**", "exp://192.168.*.*:*/**"]
        : []),
    ],
    user: {
      additionalFields: {
        groups: {
          type: "string[]",
          required: false,
          defaultValue: [],
          input: false,
        },
        // Set on a&c-account service accounts. Mirrored from the Authentik
        // attribute `org_id`. Null for everyone else.
        orgId: {
          type: "string",
          required: false,
          defaultValue: null,
          input: false,
        },
      },
    },
    session: {
      // 30 days so a student signs in on Authentik once per install, then
      // unlocks with the opt-in biometric lock (GENERAL-121). Shared with the
      // dashboard, so staff sessions last as long; accepted 2026-10-06. Safe
      // only because the mobile callback no longer carries the session itself
      // (mobileCallbackCode above): an intercepted callback would be worth this.
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: {
        enabled: process.env.NODE_ENV === "production",
        maxAge: 60 * 5,
      },
    },
    // The /api/auth/* routes are terminal Express middleware mounted ahead of
    // the Nest router, so the app's ThrottlerGuard never sees them — this is
    // the only limiter protecting sign-in. Set explicitly rather than left on
    // the library defaults (10 s / 100 req), which are far too loose for the
    // OAuth entry point: each unauthenticated sign-in costs an outbound round
    // trip to Authentik plus a database write.
    rateLimit: {
      enabled: true,
      window: 60,
      max: 30,
      // The bare window/max above does NOT describe what /sign-in gets.
      // better-auth's own `getDefaultSpecialRules()` matches any path starting
      // "/sign-in" and OVERWRITES both values with { window: 10, max: 3 },
      // applied before customRules are consulted. Keys here are matched against
      // the path with the /api/auth basePath stripped, and `*` is a wildcard.
      //
      // Left on that default, the whole campus shares 3 sign-in attempts per 10
      // seconds: the limiter keys on (ip, path), and campus NAT puts every
      // student behind one egress address. From the 4th tap in any 10s window
      // everyone on campus wifi gets a 429 — no attacker required, and one
      // `curl` loop at 1 req/s would hold the school out indefinitely.
      //
      // These are sized for a shared NAT address, not one person. /get-session
      // is the loosest because every app cold start calls it.
      customRules: {
        "/sign-in/oauth2": { window: 60, max: 300 },
        // Every mobile sign-in navigates the in-app browser through this
        // endpoint (@better-auth/expo client.js opens it to plant the state
        // cookie before redirecting to Authentik). It is not covered by any
        // other rule, so it was falling to the global 30/60s above: THIRTY
        // mobile sign-ins per minute for the whole campus behind NAT, then a
        // hard lockout. That alone would break a rentrée with Authentik in
        // perfect health.
        "/expo-authorization-proxy": { window: 60, max: 300 },
        "/oauth2/callback/*": { window: 60, max: 300 },
        "/get-session": { window: 60, max: 600 },
      },
    },
    // Authentik is the source of truth for identity (`overrideUserInfo: true`
    // rewrites name/email/groups from the OIDC profile at every sign-in), so
    // the app has no use for better-auth's own profile-mutation endpoints.
    //
    // `/update-user` in particular is a core endpoint that is always mounted,
    // rejects only `email`, and writes `name` straight through. Since
    // /api/auth/* is terminal middleware ahead of the Nest router, it is reached
    // without the guard chain — so leaving it enabled hands any session a way to
    // rewrite the name that the SessionGuard's student auto-claim reads.
    // The resolver no longer matches on name for that path (allowNameMatch:
    // false), which is the real fix; this removes the mutation primitive too.
    disabledPaths: ["/update-user", "/delete-user", "/change-email"],
    // Where a failed OAuth callback puts the user.
    //
    // Left unset, better-auth's own /api/auth/error route answers — in
    // production, and with no custom error page configured — with a 302 to the
    // RELATIVE path "/":
    //
    //     if (isProduction && !options.onAPIError?.customizeDefaultErrorPage)
    //       return new Response(null, { status: 302, headers: { Location: `/?${queryParams}` } });
    //
    // That resolves against the API host, not the dashboard, so the user lands
    // on api.sys.insahdf.fr/?error=… which serves nothing. The report that comes
    // back is "the callback disappeared".
    //
    // What reaches it is rarely an outage. better-auth stamps every OAuth state
    // with a HARDCODED ten-minute TTL (`expiresAt: Date.now() + 600 * 1e3` in
    // oauth2/state.ts — there is no option for it), so any sign-in that spends
    // longer than that on the Authentik side fails `parseState` on the way back:
    // a fumbled password, a password reset, MFA enrolment.
    //
    // It must be set HERE and cannot be passed per request as
    // `errorCallbackURL`, because that value is stored INSIDE the state blob
    // that just failed to parse. This global is the only error target readable
    // at that point.
    //
    // One consequence to keep in mind: it is a single static URL for every
    // client, so a mobile sign-in that dies this way lands on the dashboard
    // login page inside the in-app browser. Wrong audience, but strictly better
    // than a blank 404, and the app recovers as soon as the browser is
    // dismissed. Giving mobile its own target needs a per-request value, which
    // this hook does not get.
    onAPIError: {
      errorURL: `${frontendUrl.replace(/\/+$/, "")}/login`,
    },
    advanced: {
      // better-auth resolves the caller's IP as `value.split(",")[0]` — the
      // LEFTMOST X-Forwarded-For entry, i.e. whatever the client sent. Left on
      // that default, rotating a spoofed header defeats the limiter above.
      //
      // x-real-ip is safer here, but understand WHY, because it is fragile:
      // Traefik does NOT overwrite this header. `forwardedheaders.rewrite()`
      // sets X-Real-Ip only when it is absent. What actually protects us is an
      // earlier step — with default config Traefik trusts no client and DELETES
      // every X-Forwarded-*/X-Real-Ip header before regenerating them, so the
      // header is absent by the time it is set. Safe by stripping, not by
      // overwriting.
      //
      // The consequence: setting `forwardedHeaders.trustedIPs` or
      // `insecure: true` on the entrypoint — one line, commonly added to fix
      // access logs or to sit behind Cloudflare — stops the stripping and makes
      // this header fully attacker-controlled. Re-run scripts/verify-ip-trust.py
      // against the deployment after ANY reverse-proxy change.
      ipAddress: {
        ipAddressHeaders: [envOr("AUTH_IP_HEADER", "x-real-ip")],
      },
      // The dashboard and the API are cross-ORIGIN: dashboard.bde.insahdf.fr
      // calls api.sys.insahdf.fr, so `secure: true` is required and every call
      // is a CORS request (allowed for exactly FRONTEND_URL, see main.ts).
      //
      // ⚠️ `sameSite: "none"` is looser than this deployment needs, and the
      // comment that used to be here justified it incorrectly — it claimed the
      // two hosts are on "different eTLD+1 domains". They are not. `.fr` is the
      // public suffix and there is no `*.insahdf.fr` entry in the Public Suffix
      // List, so both resolve to the eTLD+1 `insahdf.fr` and are therefore
      // SAME-SITE. `sameSite: "lax"` would still send the session cookie on the
      // dashboard's XHR and still allow the OAuth state cookie to be set, because
      // same-site subrequests and same-site top-level navigations both qualify.
      //
      // Why it matters: "none" permits the cookie on requests from genuinely
      // cross-site pages, which is what leaves CsrfOriginGuard as the ONLY CSRF
      // defence and gives the missing frame-ancestors/CSP finding its teeth.
      // Under "lax" the browser would block that class of request for free.
      //
      // Not changed yet because it is the authentication path and the analysis
      // above has not been exercised against a browser. To switch: set "lax",
      // then verify (1) dashboard sign-in end to end, (2) a dashboard write
      // (the CSRF guard path), (3) the Authentik → /api/auth/oauth2/callback
      // redirect. Mobile is unaffected either way — it uses the bearer plugin
      // and the Expo client's own cookie handling, not browser SameSite rules.
      //
      // LOCAL DEVELOPMENT ONLY: `secure` cookies are accepted over HTTPS or from
      // a secure context, and browsers grant that exemption to `localhost` but
      // NOT to a LAN address. So an API reached at http://192.168.x.x — a phone
      // or an iOS Simulator on another machine — silently DROPS the OAuth state
      // cookie, and every sign-in dies at the callback with `state_mismatch`
      // and no other symptom.
      //
      // Narrowed to development/local on purpose. Staging is public HTTPS and
      // must keep `secure`, so this deliberately does NOT key off
      // `NODE_ENV !== "production"` — that reads as equivalent and would ship
      // insecure cookies to a public host.
      defaultCookieAttributes: isLocalDev
        ? { sameSite: "lax" as const, secure: false }
        : { sameSite: "none" as const, secure: true },
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "authentik",
            authorizationUrl,
            tokenUrl,
            userInfoUrl,
            clientId: requireEnv("AUTHENTIK_CLIENT_ID"),
            clientSecret: requireEnv("AUTHENTIK_CLIENT_SECRET"),
            scopes: ["openid", "profile", "email", "groups"],
            pkce: true,
            overrideUserInfo: true,
            mapProfileToUser: (profile: Record<string, unknown>) => {
              const rawGroups = Array.isArray(profile.groups) ? (profile.groups as string[]) : [];
              const email = profile.email as string;
              // Deduped on the way IN. SessionGuard dedupes what it reads, so a
              // repeated group never affected authorization — but the column
              // itself kept the duplicates, and anything reading it raw (the BDI
              // permissions table) rendered each group twice. `overrideUserInfo`
              // rewrites this on every sign-in, so cleaning it here is enough.
              const groups = [...new Set(inferGroupsFromEmail(email, rawGroups))];
              const orgId =
                typeof profile.org_id === "string"
                  ? profile.org_id
                  : typeof profile.orgId === "string"
                    ? profile.orgId
                    : null;
              return {
                email,
                name:
                  (profile.name as string | undefined) ??
                  (profile.preferred_username as string | undefined) ??
                  email,
                groups,
                orgId,
              };
            },
          },
        ],
      }),
      // Backs the account-link code: one human proves they control two Authentik
      // logins by generating a code in one session and entering it in the other.
      //
      // Chosen when this backend could not send email at all, so an emailed code
      // was not an option and the alternative was hand-rolling a signed token
      // (the member-card HMAC is the only such primitive here, and it has no
      // purpose claim, so reusing its key would make a link token and a card
      // token interchangeable).
      //
      // `common/mail` since made SMTP available, but this stays as it is: both
      // sides of an account link are already-authenticated sessions, so there is
      // nothing an email would prove that the two sessions do not, and routing
      // it through the mailer would put a paid, rate-limited dependency in the
      // path of an operation that needs neither.
      //
      // `disableClientRequest` keeps the generate route server-initiated: the app
      // never calls it directly, only the guarded /api/me/link-code wrapper does,
      // because /api/auth/* is terminal middleware that bypasses the whole Nest
      // guard chain. `disableSetSessionCookie` because we want the proof of
      // identity, NOT to swap the caller into the other session.
      oneTimeToken({
        expiresIn: LINK_CODE_TTL_MINUTES,
        disableClientRequest: true,
        disableSetSessionCookie: true,
        storeToken: "hashed",
        generateToken: () => Promise.resolve(generateLinkCode()),
      }),
      bearer(),
      expo(),
      // AFTER expo(): it rewrites the redirect expo() has just put `?cookie=` on.
      mobileCallbackCode(appLink),
      mobileDeviceLogin(async (userId) => {
        const [row] = await db
          .select({ disabledAt: schema.user.disabledAt })
          .from(schema.user)
          .where(eq(schema.user.id, userId))
          .limit(1);
        return row?.disabledAt != null;
      }),
    ],
  });
}
