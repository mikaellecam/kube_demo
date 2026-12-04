import { describe, expect, it } from "vitest";
import type { Response } from "express";
import { setStoredFileHeaders } from "./file-response";

function fakeRes(): { res: Response; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
  } as unknown as Response;
  return { res, headers };
}

describe("setStoredFileHeaders", () => {
  it("serves a safe image inline with its real type", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "image/png", "recu.png");
    expect(headers["Content-Type"]).toBe("image/png");
    expect(headers["Content-Disposition"]).toBe('inline; filename="recu.png"');
  });

  it("serves a PDF inline — treasurers read justificatifs in the tab", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "application/pdf", "ODR-0001.pdf");
    expect(headers["Content-Disposition"]).toContain("inline");
  });

  it("always sets nosniff", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "image/png", "a.png");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });

  // Rows written before uploads were sniffed can hold any client-supplied
  // string. Echoing `text/html` inline would be stored XSS on the API origin.
  it.each(["text/html", "image/svg+xml", "application/xhtml+xml", "text/javascript"])(
    "neutralises legacy hostile mimeType %s",
    (mime) => {
      const { res, headers } = fakeRes();
      setStoredFileHeaders(res, mime, "evil.html");
      expect(headers["Content-Type"]).toBe("application/octet-stream");
      expect(headers["Content-Disposition"]).toContain("attachment");
      expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    },
  );

  it("strips quotes and CRLF from the filename so the header cannot be split", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "image/png", 'a".png\r\nSet-Cookie: x=1');
    expect(headers["Content-Disposition"]).not.toContain("\r");
    expect(headers["Content-Disposition"]).not.toContain("\n");
    expect(headers["Content-Disposition"]).toBe('inline; filename="a_.png__Set-Cookie__x_1"');
  });

  it("replaces non-portable characters rather than dropping them", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "image/png", "«»");
    expect(headers["Content-Disposition"]).toBe('inline; filename="__"');
  });

  it("falls back to a placeholder when the name sanitises to nothing", () => {
    const { res, headers } = fakeRes();
    setStoredFileHeaders(res, "image/png", "");
    expect(headers["Content-Disposition"]).toBe('inline; filename="fichier"');
  });
});
