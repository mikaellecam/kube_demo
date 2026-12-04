import { NestFactory } from "@nestjs/core";
import { Logger, RequestMethod, ValidationPipe } from "@nestjs/common";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import { toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import { AppModule } from "./app.module";
import { mountLargeJsonRoutes } from "@common/http/large-json";
import { AUTH_INSTANCE } from "@common/auth/auth.tokens";
import { envInt, envOptional, envOr } from "@common/config/env";
import type { BetterAuthInstance } from "@common/auth/better-auth";

const authLogger = new Logger("BetterAuth");

/**
 * Recognised NODE_ENV values. Anything else fails startup rather than being
 * silently treated as "not production", which is the direction every
 * environment-dependent default here leans.
 */
const NODE_ENVS = ["development", "local", "test", "staging", "production"] as const;

/**
 * The deployment environment, defaulting to the SAFE value.
 *
 * This used to default to "development", which was backwards: `envOr` treats a
 * blank value as unset (deliberately — see common/config/env.ts), and
 * `.env.example` ships `NODE_ENV=` blank with a header saying to copy it to
 * deployed environments. A compose `env_file` line `NODE_ENV=` therefore sets
 * the empty string, which overrides the image's own `ENV NODE_ENV=production`
 * and put a deployed API into development mode: Swagger published at /api/docs,
 * `trust proxy` 0 (collapsing every per-IP rate-limit bucket into one shared
 * one), `exp://` origins trusted, and placeholder A&C account minting enabled.
 *
 * Defaulting to "production" means a missing or blank value degrades to the
 * restrictive configuration. A typo now throws at boot instead of quietly
 * selecting the permissive branch of five different checks.
 */
function resolveNodeEnv(): (typeof NODE_ENVS)[number] {
  const raw = envOr("NODE_ENV", "production");
  const match = NODE_ENVS.find((candidate) => candidate === raw);
  if (!match) {
    throw new Error(
      `NODE_ENV must be one of: ${NODE_ENVS.join(", ")} (got "${raw}"). ` +
        "Leave it unset to default to production.",
    );
  }
  return match;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const nodeEnv = resolveNodeEnv();

  // Enable CORS BEFORE mounting better-auth so the auth route handler below
  // (which is terminal in the Express middleware chain) doesn't bypass it.
  // The /api/auth/* routes would otherwise respond without CORS headers,
  // breaking the cross-origin sign-in XHR from the dashboard.
  app.enableCors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    credentials: true,
  });

  const auth = app.get<BetterAuthInstance>(AUTH_INSTANCE);
  const expressApp = app.getHttpAdapter().getInstance() as Express;

  // Rate limiting is only as good as `req.ip`. Behind Traefik every request
  // otherwise appears to come from the proxy and all callers share one bucket.
  // Trusting exactly N hops (1 = Traefik alone) makes Express read the address
  // the proxy itself appended, which a client cannot forge — unlike the
  // leftmost X-Forwarded-For entry, which anyone can set. Do NOT use `true`:
  // that trusts the whole chain and hands the spoofing back.
  //
  // Defaulted on "not development" rather than "is production", because a
  // deployed staging box runs NODE_ENV=staging and sits behind the same proxy.
  const trustProxyHops = envInt("TRUST_PROXY_HOPS", nodeEnv === "development" ? 0 : 1);
  expressApp.set("trust proxy", trustProxyHops);

  // Written event documents and templates carry large TipTap JSON: a 2 MB limit
  // on those routes only. See large-json.ts for why the parser must be wrapped.
  mountLargeJsonRoutes(expressApp);

  // Mount better-auth as raw Express middleware BEFORE NestJS routes.
  // This preserves the full URL path (including /api/auth) which better-auth's
  // internal router needs to match its routes correctly.
  //
  // NOTE: these routes bypass the entire Nest guard chain, the throttler
  // included. They are rate limited by better-auth's own limiter, configured in
  // better-auth.ts.
  const authHandler = toNodeHandler(auth);
  expressApp.all("/api/auth/*", (req, res) => {
    // Wrapped because these routes are TERMINAL middleware mounted ahead of the
    // Nest router: Nest's exception filter never sees them, so anything thrown
    // inside better-auth's own request pipeline escapes to the process and
    // takes the whole API down. That is not hypothetical — a blank
    // AUTH_IP_HEADER made its getIp() throw `Invalid header name: ''` on every
    // sign-in, so one phone tapping "Se connecter" crash-looped the server.
    //
    // A bug in the auth library, or a request shaped in a way it mishandles,
    // must degrade to a 500 for that caller, never an outage for everyone.
    void Promise.resolve(authHandler(req, res)).catch((err: unknown) => {
      authLogger.error(
        `Unhandled error in better-auth handler (${req.method} ${req.url})`,
        err instanceof Error ? err.stack : String(err),
      );
      if (!res.headersSent) {
        res.status(500).json({ statusCode: 500, message: "Internal server error" });
      }
    });
  });

  // All NestJS routes live under /api/* (so /me, /organizations, etc. become
  // /api/me, /api/organizations). better-auth's /api/auth/* routes are
  // handled by the Express middleware above, before this prefix takes effect.
  // Everything lives under /api, EXCEPT the Digital Asset Links statement:
  // Android fetches the literal path /.well-known/assetlinks.json to verify the
  // App Link callback, does not follow redirects, and will not look elsewhere.
  app.setGlobalPrefix("api", {
    exclude: [
      { path: ".well-known/assetlinks.json", method: RequestMethod.GET },
      // The OAuth callback URL the app registers as an App Link is
      // /app/auth-callback, with no /api prefix — Android matches the literal
      // path from the manifest's pathPrefix, so it cannot live anywhere else.
      { path: "app/auth-callback", method: RequestMethod.GET },
    ],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Never mounted in production, whatever else is set — the OpenAPI document
  // describes every route, DTO field and grant across all 78 controllers, which
  // is exactly the enumeration an attacker would otherwise decompile the app
  // for. Local development still gets it automatically; a staging box can opt in
  // with ENABLE_SWAGGER=true. The production arm is a hard floor, not a default,
  // so no env value can turn it back on.
  const swaggerEnabled =
    nodeEnv !== "production" &&
    (nodeEnv === "development" || nodeEnv === "local" || envOptional("ENABLE_SWAGGER") === "true");
  if (swaggerEnabled) {
    const config = new DocumentBuilder()
      .setTitle("BDE INSA HdF API")
      .setDescription("Backend API for the BDE platform — Treasury, Organizations, and more.")
      .setVersion("1.0")
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup("api/docs", app, document);
  }

  const port = process.env.PORT || 8001;
  await app.listen(port);
  console.log(`BDE API running on port ${port} (NODE_ENV=${nodeEnv})`);
  if (swaggerEnabled) {
    console.log(`Swagger docs: http://localhost:${port}/api/docs`);
  }
}
void bootstrap();
