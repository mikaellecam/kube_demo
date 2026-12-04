/**
 * Android App Links configuration for the OAuth callback.
 *
 * WHY THIS EXISTS
 *
 * `@better-auth/expo` completes native sign-in by appending the freshly minted
 * session cookie to the callback URL as a query parameter, then redirecting the
 * in-app browser there. On iOS that is safe: expo-web-browser uses
 * ASWebAuthenticationSession, which binds the callback to the calling app.
 *
 * On Android it is not. expo-web-browser falls back to a polyfill over
 * `Linking`, so the redirect is dispatched through ordinary OS intent
 * resolution — and `bdi://` is an unclaimed custom scheme that ANY installed
 * app may declare an intent filter for. A malicious app can therefore receive
 * the callback, read `?cookie=`, and walk away with a working session.
 *
 * The fix is the one RFC 8252 prescribes: deliver the callback over a verified
 * https App Link instead of a custom scheme. Android checks domain ownership
 * against /.well-known/assetlinks.json, and an app that cannot prove ownership
 * is never offered the link.
 *
 * WHY A CUSTOM HOOK IS NEEDED
 *
 * The expo plugin refuses to attach the cookie to an https callback —
 * `node_modules/@better-auth/expo/dist/index.js`:
 *
 *     if (redirectURL.protocol === "http:" || redirectURL.protocol === "https:") return;
 *
 * so switching the callback to an App Link silently yields a redirect with no
 * session and sign-in simply stops working. `mobileCallbackRedirect()` in
 * better-auth.ts handles EXACTLY the configured URL, with a single-use exchange
 * code rather than the session itself (GENERAL-120).
 *
 * Everything here is inert until configured: with no ANDROID_APP_LINK_URL the
 * hook never matches and the app keeps using the existing bdi:// flow.
 */

export interface AppLinkConfig {
  /** Exact callback URL, e.g. https://api.sys.insahdf.fr/app/auth-callback */
  url: URL;
  /** Android application id, e.g. com.bdeinsahdf.mobile */
  packageName: string;
  /** SHA-256 signing-certificate fingerprints, colon-separated hex. */
  fingerprints: string[];
}

/** A SHA-256 fingerprint as Play Console and `eas credentials` print it. */
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i;

/**
 * Read the App Link configuration, or null when it is not set up.
 *
 * Throws on a *partial* or malformed configuration rather than silently
 * degrading: a half-configured App Link looks like it works right up until the
 * callback is delivered to nobody, and the failure surfaces on a real device
 * long after the deploy.
 */
export function readAppLinkConfig(): AppLinkConfig | null {
  const rawUrl = process.env.ANDROID_APP_LINK_URL?.trim();
  const packageName = process.env.ANDROID_PACKAGE_NAME?.trim();
  const rawFingerprints = process.env.ANDROID_CERT_FINGERPRINTS?.trim();

  if (!rawUrl && !packageName && !rawFingerprints) return null;

  if (!rawUrl || !packageName || !rawFingerprints) {
    throw new Error(
      "Android App Links are partially configured. Set ANDROID_APP_LINK_URL, " +
        "ANDROID_PACKAGE_NAME and ANDROID_CERT_FINGERPRINTS together, or none of them.",
    );
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`ANDROID_APP_LINK_URL is not a valid URL: ${rawUrl}`);
  }
  // An http callback would be interceptable on the network, which defeats the
  // point of moving off the custom scheme.
  if (url.protocol !== "https:") {
    throw new Error(`ANDROID_APP_LINK_URL must be https, got ${url.protocol}`);
  }

  const fingerprints = rawFingerprints
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter(Boolean);
  if (fingerprints.length === 0) {
    throw new Error("ANDROID_CERT_FINGERPRINTS is empty.");
  }
  for (const f of fingerprints) {
    if (!FINGERPRINT.test(f)) {
      throw new Error(
        `Invalid SHA-256 fingerprint ${f}. Expected 32 colon-separated hex bytes, ` +
          "as printed by `eas credentials` or the Play Console.",
      );
    }
  }

  return { url, packageName, fingerprints };
}

/**
 * Whether a redirect target is the configured App Link callback.
 *
 * Compared on origin + pathname EXACTLY. Never a prefix or wildcard match: this
 * predicate is the sole gate on attaching a sign-in code to an https redirect,
 * so anything looser hands codes to whatever page asked for one.
 * Query and fragment are ignored because the OAuth layer adds its own.
 */
export function isAppLinkCallback(location: string, config: AppLinkConfig): boolean {
  let target: URL;
  try {
    target = new URL(location);
  } catch {
    return false;
  }
  return target.origin === config.url.origin && target.pathname === config.url.pathname;
}

/** The Digital Asset Links statement Android fetches to verify domain ownership. */
export function assetLinksStatement(config: AppLinkConfig) {
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: config.packageName,
        sha256_cert_fingerprints: config.fingerprints,
      },
    },
  ];
}
