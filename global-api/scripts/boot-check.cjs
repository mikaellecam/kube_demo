/**
 * Boot the compiled app to prove every provider AND controller resolves.
 *
 * Why this exists as a separate script rather than a spec: `tsc` and `nest
 * build` both pass when a controller injects a service no imported module
 * exports, because Nest only discovers that while wiring. And the obvious test
 * (`Test.createTestingModule({imports:[AppModule]}).compile()`) does NOT catch
 * it either, for two compounding reasons — `compile()` instantiates providers
 * but not controllers, and vitest's esbuild transform does not emit
 * `design:paramtypes`, so under vitest Nest sees constructors with no
 * dependencies at all and happily resolves nothing.
 *
 * Only the tsc-compiled output carries the decorator metadata, so the check has
 * to run against dist/. Nothing here touches Postgres: the pool is created
 * lazily and never dialled.
 *
 *   bun run build && bun run boot:check
 *
 * Exit 0 = the module graph is sound. Exit 1 = something will crash on deploy.
 */
const defaults = {
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:5999/unused",
  BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
  BETTER_AUTH_URL: "http://localhost:8001",
  FIELD_ENCRYPTION_KEY: require("node:crypto").randomBytes(32).toString("base64"),
  MEMBER_CARD_TOKEN_SECRET: require("node:crypto").randomBytes(32).toString("hex"),
  AUTHENTIK_ISSUER: "http://localhost/application/o/boot-check/",
  AUTHENTIK_CLIENT_ID: "boot-check",
  AUTHENTIK_CLIENT_SECRET: "boot-check",
  UPLOAD_DIR: "/tmp/bdi-boot-check/uploads",
  TREASURY_DIR: "/tmp/bdi-boot-check/treasury",
  MAP_DIR: "/tmp/bdi-boot-check/map",
  FRONTEND_URL: "http://localhost:5173",
  NODE_ENV: "development",
};
// A real local .env still wins; these only fill the gaps.
for (const [key, value] of Object.entries(defaults)) process.env[key] ??= value;

(async () => {
  try {
    const { NestFactory } = require("@nestjs/core");
    const { AppModule } = require("../dist/src/app.module.js");
    // Errors are logged; everything else is noise for a check like this.
    const app = await NestFactory.create(AppModule, { logger: ["error"] });
    await app.init();
    console.log("BOOT OK: every provider and controller resolved");
    await app.close();
    process.exitCode = 0;
  } catch (error) {
    console.error("BOOT FAILED:", String(error && error.message).slice(0, 800));
    process.exitCode = 1;
  }
})();
