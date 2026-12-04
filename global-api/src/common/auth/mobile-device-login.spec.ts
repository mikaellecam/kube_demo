import { describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer } from "better-auth/plugins";
import { expo } from "@better-auth/expo";
import { mobileDeviceLogin, mobileDevicePrefix } from "./better-auth";

/**
 * GENERAL-122: once a mobile session has expired, a biometric-gated device
 * credential trades for a fresh one, without Authentik. Run on the real routes
 * inside a real better-auth (in-memory adapter), bearer() first as in prod.
 */
describe("mobile device login", () => {
  const disabled = new Set<string>();
  const auth = betterAuth({
    baseURL: "http://localhost:8001",
    secret: "test-secret-that-is-long-enough-32ch",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    trustedOrigins: ["bdi://"],
    plugins: [
      bearer(),
      expo(),
      mobileDeviceLogin((userId) => Promise.resolve(disabled.has(userId))),
    ],
  });

  const post = (path: string, body: unknown, sessionToken?: string) =>
    auth.handler(
      new Request(`http://localhost:8001/api/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "expo-origin": "bdi://",
          ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  async function signedIn(email: string) {
    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.createUser({ email, name: email, emailVerified: true });
    const session = await ctx.internalAdapter.createSession(user.id);
    return { ctx, user, session };
  }

  async function enrolled(email: string) {
    const signed = await signedIn(email);
    const res = await post("/mobile/device-credential", {}, signed.session.token);
    expect(res.status).toBe(200);
    const device = (await res.json()) as { credentialId: string; token: string };
    return { ...signed, device };
  }

  it("needs a session to issue a credential", async () => {
    expect((await post("/mobile/device-credential", {})).status).toBe(401);
  });

  it("trades the credential for a session cookie, again and again", async () => {
    const { device, user, ctx } = await enrolled("a@insa.fr");
    for (let i = 0; i < 2; i++) {
      const res = await post("/mobile/device-session", device);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("better-auth.session_token=");
    }
    // The original session plus one per trade.
    expect(await ctx.internalAdapter.listSessions(user.id)).toHaveLength(3);
  });

  it("refuses a wrong token without burning the credential", async () => {
    const { device } = await enrolled("b@insa.fr");
    const wrong = await post("/mobile/device-session", { ...device, token: "0".repeat(64) });
    expect(wrong.status).toBe(401);
    expect((await post("/mobile/device-session", device)).status).toBe(200);
  });

  it("gives a malformed body the same answer", async () => {
    expect((await post("/mobile/device-session", { credentialId: 1 })).status).toBe(401);
  });

  it("refuses an expired credential", async () => {
    const { device, ctx } = await enrolled("c@insa.fr");
    await ctx.internalAdapter.updateVerificationByIdentifier(
      `mobile-device:${device.credentialId}`,
      { expiresAt: new Date(Date.now() - 1000) },
    );
    expect((await post("/mobile/device-session", device)).status).toBe(401);
  });

  it("refuses, and deletes, the credential of a disabled account", async () => {
    const { device, user, ctx } = await enrolled("d@insa.fr");
    disabled.add(user.id);
    expect((await post("/mobile/device-session", device)).status).toBe(401);
    disabled.delete(user.id);
    expect(
      await ctx.internalAdapter.findVerificationValue(`mobile-device:${device.credentialId}`),
    ).toBeNull();
  });

  it("dies with the session it is tied to when that session is revoked", async () => {
    const { device, session } = await enrolled("e@insa.fr");
    const other = await (await auth.$context).internalAdapter.createSession(session.userId);
    await post("/revoke-session", { token: session.token }, other.token);
    expect((await post("/mobile/device-session", device)).status).toBe(401);
  });

  it("follows the device to the session it last minted", async () => {
    const { device, session } = await enrolled("f@insa.fr");
    await post("/mobile/device-session", device);
    // Revoking the session it was issued from no longer touches it...
    await post("/revoke-session", { token: session.token }, session.token);
    expect((await post("/mobile/device-session", device)).status).toBe(200);
  });

  it("is re-tied by an Authentik sign-in through /link", async () => {
    const { device, session, ctx } = await enrolled("g@insa.fr");
    const fresh = await ctx.internalAdapter.createSession(session.userId);
    expect(
      (
        await post(
          "/mobile/device-credential/link",
          { credentialId: device.credentialId },
          fresh.token,
        )
      ).status,
    ).toBe(200);
    await post("/revoke-session", { token: fresh.token }, session.token);
    expect((await post("/mobile/device-session", device)).status).toBe(401);
  });

  it("survives revoke-other-sessions from its own session, not from another", async () => {
    const { device, session, ctx } = await enrolled("h@insa.fr");
    await post("/revoke-other-sessions", {}, session.token);
    expect((await post("/mobile/device-session", device)).status).toBe(200);

    const { device: second, session: secondSession } = await enrolled("i@insa.fr");
    const elsewhere = await ctx.internalAdapter.createSession(secondSession.userId);
    await post("/revoke-other-sessions", {}, elsewhere.token);
    expect((await post("/mobile/device-session", second)).status).toBe(401);
  });

  it("only lets its owner delete or re-tie it", async () => {
    const { device } = await enrolled("j@insa.fr");
    const stranger = await signedIn("k@insa.fr");
    const link = await post(
      "/mobile/device-credential/link",
      { credentialId: device.credentialId },
      stranger.session.token,
    );
    expect(link.status).toBe(404);
    await post("/mobile/device-credential/delete", device, stranger.session.token);
    expect((await post("/mobile/device-session", device)).status).toBe(200);
  });

  it("keys every credential under its user, for the admin's revoke", async () => {
    const { device, user } = await enrolled("l@insa.fr");
    expect(`mobile-device:${device.credentialId}`.startsWith(mobileDevicePrefix(user.id))).toBe(
      true,
    );
  });
});
