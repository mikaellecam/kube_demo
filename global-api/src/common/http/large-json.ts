import { json, type Express } from "express";

/** Routes whose body is TipTap JSON: a written event document (GENERAL-166) or a template (GENERAL-167). */
export const LARGE_JSON_ROUTES = [
  "/api/event-projects/:projectId/documents/:documentId/content",
  "/api/event-document-templates/:templateId/content",
];

/**
 * Raise the JSON body limit to 2 MB on the content routes only; every other
 * route keeps Express's 100 KB default from Nest's own parser.
 *
 * The parser is WRAPPED on purpose. Nest decides whether to register its global
 * JSON parser by looking for an existing layer whose function is named
 * `jsonParser` (`ExpressAdapter.isMiddlewareApplied`), and `json()` returns
 * exactly that name. Mounted bare, this route-scoped parser made Nest skip its
 * own, and every JSON body outside these two routes reached the API empty
 * (staging, 2026-10-18). `large-json.spec.ts` pins that Nest still registers it.
 */
export function mountLargeJsonRoutes(app: Express): void {
  const contentJson = json({ limit: "2mb" });
  app.use(LARGE_JSON_ROUTES, (req, res, next) => contentJson(req, res, next));
}
