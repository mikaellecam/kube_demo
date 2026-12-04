import { describe, expect, it } from "vitest";
import express from "express";
import { ExpressAdapter } from "@nestjs/platform-express";
import { mountLargeJsonRoutes } from "./large-json";

describe("the route-scoped JSON limit", () => {
  it("leaves Nest registering its own global JSON parser", () => {
    const app = express();
    mountLargeJsonRoutes(app);
    // Express builds its router lazily; any route forces it, as Nest's own setup does.
    app.get("/__probe", () => undefined);
    // What Nest checks before adding its parser. True here means every other
    // route's JSON body would arrive empty.
    // `isMiddlewareApplied` is private in the typings; this is the exact method
    // registerParserMiddleware calls, so the spec asks it directly.
    const adapter = new ExpressAdapter(app) as unknown as {
      isMiddlewareApplied(name: string): boolean;
    };
    expect(adapter.isMiddlewareApplied("jsonParser")).toBe(false);
  });

  it("still parses a large body on a content route, and only there", async () => {
    const app = express();
    mountLargeJsonRoutes(app);
    app.use(express.json()); // what Nest registers once the check above passes
    app.put("*", (req, res) => res.json({ size: JSON.stringify(req.body).length }));
    app.use(
      (
        err: { status?: number },
        _req: express.Request,
        res: express.Response,
        _n: express.NextFunction,
      ) => res.status(err.status ?? 500).end(),
    );
    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    const body = JSON.stringify({ text: "x".repeat(500_000) });
    const put = (path: string) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      }).then((r) => r.status);
    try {
      expect(await put("/api/event-projects/a/documents/b/content")).toBe(200);
      expect(await put("/api/event-document-templates/t/content")).toBe(200);
      expect(await put("/api/event-project-types")).toBe(413);
    } finally {
      server.close();
    }
  });
});
