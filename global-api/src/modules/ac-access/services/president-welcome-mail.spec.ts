import { describe, expect, it } from "vitest";
import { presidentWelcomeMail } from "./president-welcome-mail";

const build = (acLogo: { filename: string; content: Buffer } | null = null) =>
  presidentWelcomeMail({
    orgName: 'Club "Son & Lumière"',
    mandateYear: "2026-2027",
    dashboardUrl: "https://dashboard.example.org",
    acLogo,
  });

describe("presidentWelcomeMail", () => {
  it("carries the BDE logo inline, and the A&C logo only when there is one", () => {
    const without = build();
    expect(without.attachments?.map((a) => a.cid)).toEqual(["bde-logo"]);
    expect(without.html).toContain("cid:bde-logo");
    expect(without.html).not.toContain("cid:ac-logo");
    expect(without.attachments?.[0].content.length).toBeGreaterThan(1000);

    const withLogo = build({ filename: "a-b.webp", content: Buffer.from("x") });
    expect(withLogo.attachments?.map((a) => a.cid)).toEqual(["bde-logo", "ac-logo"]);
    expect(withLogo.html).toContain("cid:ac-logo");
  });

  it("escapes the org name into the markup but not into the plain-text body", () => {
    const mail = build();
    expect(mail.html).toContain("Club &quot;Son &amp; Lumière&quot;");
    expect(mail.html).not.toContain('Club "Son & Lumière"');
    expect(mail.text).toContain('Club "Son & Lumière"');
    expect(mail.subject).toContain('Club "Son & Lumière"');
  });

  it("keeps both bodies free of em and en dashes", () => {
    const mail = build();
    expect(mail.text).not.toMatch(/[—–]/);
    expect(mail.html).not.toMatch(/[—–]/);
    expect(mail.subject).not.toMatch(/[—–]/);
  });
});
