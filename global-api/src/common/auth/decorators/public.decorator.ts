import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";

/**
 * Mark an endpoint (method or controller) as public — SessionGuard will skip it.
 * Use for sign-in/callback routes, health checks, and API docs.
 * Usage: @Public()
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
