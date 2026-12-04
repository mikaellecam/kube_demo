import { Controller, Get, Header, Req } from "@nestjs/common";
import type { Request } from "express";
import { ApiExcludeController } from "@nestjs/swagger";
import { Public } from "./decorators/public.decorator";
import { SkipRateLimit } from "@common/throttler/throttling";
import { readAppLinkConfig } from "./app-link";
import { resolveMobileSchemes } from "./better-auth";

/**
 * Rescue page for the Android App Link OAuth callback.
 *
 * WHEN THIS RENDERS AT ALL
 *
 * Never, if everything works. A verified App Link is intercepted by Android and
 * handed to the app; the request never reaches this server. This route only runs
 * when domain verification did NOT succeed on that device, so the browser
 * followed the URL instead.
 *
 * Before this existed the student got Express's bare `Cannot GET
 * /app/auth-callback` — a JSON 404, mid-login, having done nothing wrong, with
 * no way to recover and no hint that anything could be done. Verification is
 * asynchronous, network-dependent and retried with backoff, so a share of
 * installs will land here no matter how correct the server side is.
 *
 * WHY IT HANDS OFF TO THE CUSTOM SCHEME
 *
 * The whole reason the callback moved to an App Link (see app-link.ts) is that
 * `bdi://` is unclaimed and any installed app may declare an intent filter for
 * it. That stopped mattering with the exchange code (GENERAL-120, see
 * `mobileCallbackRedirect` in better-auth.ts): the URL now carries `?code=`, a
 * 60-second single-use code that only the app holding the matching verifier
 * can redeem, so whoever else receives the hand-off gets nothing usable.
 *
 * Builds from before the code got `?cookie=` here, the session itself, which
 * made this page a deliberate compromise. That path was retired on 2026-10-13
 * once the update gate walled those builds, so it only ever passes on a code.
 *
 * Requires a TAP rather than redirecting on load. Browsers block custom-scheme
 * navigation without a user gesture anyway, so an automatic redirect would fail
 * silently on exactly the devices that need this — and a deliberate tap is the
 * consent this hand-off should have.
 */
@ApiExcludeController()
@Controller("app")
export class AuthCallbackController {
  @Get("auth-callback")
  @Public()
  @SkipRateLimit()
  @Header("Content-Type", "text/html; charset=utf-8")
  // Carries a sign-in code in the query string — must never be stored by a
  // proxy or the browser's back/forward cache.
  @Header("Cache-Control", "no-store, private")
  @Header("Referrer-Policy", "no-referrer")
  bridge(@Req() req: Request): string {
    const config = readAppLinkConfig();
    const scheme = resolveMobileSchemes()[0] ?? "bdi";

    // Rebuild the query from the parsed params rather than slicing the raw URL,
    // so nothing user-controlled reaches the page unencoded.
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === "string") params.append(key, value);
    }
    const target = `${scheme}:///?${params.toString()}`;

    // The app is only reachable here if an App Link was configured at all; with
    // no config this URL is not a callback and there is nothing to hand over.
    const canHandOff = config !== null && params.has("code");

    return page(escapeHtml(target), canHandOff);
  }
}

/** Escape for an HTML attribute or text node. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function page(target: string, canHandOff: boolean): string {
  const action = canHandOff
    ? `<a class="btn" href="${target}">Ouvrir l'application</a>
       <p class="hint">Si rien ne se passe, reviens dans l'application et réessaie de te connecter.</p>`
    : `<p class="hint">Reviens dans l'application et réessaie de te connecter.</p>`;

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Connexion — BDE INSA HdF</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center;
    justify-content: center; padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #F8F9FE; color: #1F2024;
  }
  .card { max-width: 26rem; text-align: center; }
  h1 { font-size: 1.35rem; margin: 0 0 .75rem; }
  p { margin: 0 0 1rem; line-height: 1.5; color: #494A50; }
  .btn {
    display: inline-block; background: #CD0101; color: #fff; text-decoration: none;
    font-weight: 700; padding: .9rem 1.6rem; border-radius: 999px;
  }
  .hint { font-size: .85rem; color: #71727A; margin-top: 1rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #1F2024; color: #F8F9FE; }
    p { color: #C5C6CC; } .hint { color: #8F9098; }
  }
</style>
</head>
<body>
  <main class="card">
    <h1>Connexion presque terminée</h1>
    <p>Ton téléphone n'a pas rouvert l'application automatiquement. Appuie sur le bouton pour finir de te connecter.</p>
    ${action}
  </main>
</body>
</html>`;
}
