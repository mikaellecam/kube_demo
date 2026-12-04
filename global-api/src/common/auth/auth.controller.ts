// Auth routes are mounted as raw Express middleware in main.ts (not via NestJS
// routing) because better-auth's internal router needs the full URL path
// including its basePath "/api/auth". NestJS controller prefixes strip the
// path before the handler sees it, which breaks better-auth's route matching.
//
// This file is intentionally empty — kept as documentation of the decision.
// See main.ts for the actual mount point.
