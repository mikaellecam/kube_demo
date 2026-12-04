import type { WrittenContent } from "../entities/event-project-document.schema";

/** What a template can ask for. Anything else in `{{ }}` is left as written. */
export interface TemplateValues {
  titre: string;
  date: string;
  lieu: string;
  responsables: string;
  type: string;
}

const PLACEHOLDER = /\{\{\s*(titre|date|lieu|responsables|type)\s*\}\}/g;

/**
 * A copy of `content` with every `{{titre}}`-style placeholder in its text nodes
 * replaced (GENERAL-167). Walks the TipTap JSON rather than a string of it, so a
 * value can never break the JSON or turn into markup; the template itself is
 * left untouched.
 */
export function fillPlaceholders(content: WrittenContent, values: TemplateValues): WrittenContent {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      out[key] =
        key === "text" && typeof value === "string"
          ? value.replace(PLACEHOLDER, (_, name: keyof TemplateValues) => values[name])
          : walk(value);
    }
    return out;
  };
  return walk(content) as WrittenContent;
}

/** "samedi 1 mars 2027", in Paris time whatever the server's zone. */
export function frenchLongDate(date: Date): string {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Paris",
  }).format(date);
}

/** "Ana Martin, Bob Durand et Cy Leroy". */
export function frenchList(names: string[]): string {
  return new Intl.ListFormat("fr-FR", { style: "long", type: "conjunction" }).format(names);
}
