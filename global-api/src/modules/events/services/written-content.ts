import { BadRequestException } from "@nestjs/common";
import type { WrittenContent } from "../entities/event-project-document.schema";

/** An empty TipTap document. */
export const EMPTY_CONTENT: WrittenContent = { type: "doc", content: [{ type: "paragraph" }] };

/** Below the 2 MB body limit main.ts sets for the content routes, with room for the envelope. */
const MAX_CONTENT_BYTES = 1_500_000;

/**
 * A TipTap document of bounded size; anything else is refused before it is
 * stored. Shared by written documents (GENERAL-166) and templates (GENERAL-167).
 */
export function assertContent(content: WrittenContent): WrittenContent {
  if (!content || content.type !== "doc" || (content.content && !Array.isArray(content.content))) {
    throw new BadRequestException("Contenu de document invalide.");
  }
  if (Buffer.byteLength(JSON.stringify(content)) > MAX_CONTENT_BYTES) {
    throw new BadRequestException("Document trop volumineux (1,5 Mo de texte au maximum).");
  }
  return content;
}
