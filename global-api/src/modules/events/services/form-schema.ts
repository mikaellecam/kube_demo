/**
 * Pure helpers for the per-event custom questionnaire (the Google-Forms-style
 * builder). Two responsibilities, both framework-free so they unit-test like
 * `allocation.ts`:
 *
 *   - `normalizeFormSchema` runs on WRITE (create/update): it sanitises an
 *     organiser-authored form — assigns stable ids, trims, drops empties, strips
 *     options from non-choice fields and enforces the size caps.
 *   - `validateAnswers` runs on READ (register): it checks a student's answers
 *     against the (already-approved) form — required present, correct shape per
 *     type, choice values within `options` — and returns the normalised answers.
 *
 * Answers are keyed by field `id`, never by label, so labels can change without
 * breaking the mapping.
 */
import { randomUUID } from "node:crypto";
import {
  EVENT_CHOICE_FIELD_TYPES,
  type EventFieldType,
  type EventFormField,
  type EventFormSchema,
} from "../entities/event.schema";
import type { EventAnswers } from "../entities/event-registration.schema";

export const FORM_LIMITS = {
  maxFields: 30,
  maxOptions: 20,
  maxLabelLength: 200,
  maxOptionLength: 200,
  maxAnswerLength: 2000,
} as const;

const CHOICE_TYPES = new Set<EventFieldType>(EVENT_CHOICE_FIELD_TYPES);
const isChoice = (type: EventFieldType): boolean => CHOICE_TYPES.has(type);

/** Thrown by `validateAnswers`; the service maps it to a `BadRequestException`. */
export class AnswersValidationError extends Error {}

const EMPTY_SCHEMA: EventFormSchema = { version: 1, fields: [] };

/**
 * Sanitise an organiser-authored form before it is stored. Missing/duplicate ids
 * get a fresh uuid; blank-label fields are dropped; options are trimmed,
 * de-duplicated and kept only for choice fields; everything is clamped to the
 * size caps. Returns the canonical empty form when there is nothing to keep.
 */
export function normalizeFormSchema(input: EventFormSchema | null | undefined): EventFormSchema {
  if (!input || !Array.isArray(input.fields)) return { ...EMPTY_SCHEMA };
  const seenIds = new Set<string>();
  const fields: EventFormField[] = [];
  for (const raw of input.fields.slice(0, FORM_LIMITS.maxFields)) {
    if (!raw || typeof raw !== "object") continue;
    const type = raw.type;
    if (!isKnownType(type)) continue;
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label) continue; // a question needs a prompt

    let id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || seenIds.has(id)) id = randomUUID();
    seenIds.add(id);

    const field: EventFormField = {
      id,
      type,
      label: label.slice(0, FORM_LIMITS.maxLabelLength),
      required: raw.required === true,
    };

    if (isChoice(type)) {
      const options = dedupe(
        (Array.isArray(raw.options) ? raw.options : [])
          .map((o) => (typeof o === "string" ? o.trim() : ""))
          .filter((o) => o.length > 0)
          .map((o) => o.slice(0, FORM_LIMITS.maxOptionLength)),
      ).slice(0, FORM_LIMITS.maxOptions);
      if (options.length === 0) continue; // a choice field with no options is meaningless
      field.options = options;
    }
    fields.push(field);
  }
  return { version: 1, fields };
}

/**
 * Validate a student's answers against an event's form. Returns the normalised
 * answers to store, or `null` when the form has no questions (in which case any
 * submitted answers are rejected). Throws `AnswersValidationError` on any
 * mismatch.
 */
export function validateAnswers(
  schema: EventFormSchema | null | undefined,
  answers: EventAnswers | null | undefined,
): EventAnswers | null {
  const fields = schema?.fields ?? [];
  const provided = answers ?? {};
  if (typeof provided !== "object" || Array.isArray(provided)) {
    throw new AnswersValidationError("Réponses invalides.");
  }

  // No questionnaire ⇒ there must be nothing to answer.
  if (fields.length === 0) {
    if (Object.keys(provided).length > 0) {
      throw new AnswersValidationError("Cet événement n'a pas de questionnaire.");
    }
    return null;
  }

  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const key of Object.keys(provided)) {
    if (!byId.has(key)) {
      throw new AnswersValidationError("Réponse à une question inconnue.");
    }
  }

  const result: EventAnswers = {};
  for (const field of fields) {
    const raw = provided[field.id];
    // Presence is type-agnostic: a present-but-wrong-shape value must reach the
    // strict per-type check in `normalizeAnswer` (and be rejected), not be
    // silently dropped as "unanswered".
    if (!isPresent(raw)) {
      if (field.required) {
        throw new AnswersValidationError(`La question « ${field.label} » est obligatoire.`);
      }
      continue;
    }
    result[field.id] = normalizeAnswer(field, raw);
  }
  return Object.keys(result).length > 0 ? result : null;
}

// ── internals ────────────────────────────────────────────────────────────────

function isPresent(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === "string") return raw.trim().length > 0;
  if (Array.isArray(raw)) return raw.some((v) => typeof v === "string" && v.trim().length > 0);
  return true; // some other non-null value — present, and will fail the type check
}

function normalizeAnswer(field: EventFormField, raw: unknown): string | string[] {
  const options = field.options ?? [];
  switch (field.type) {
    case "CHECKBOXES": {
      if (!Array.isArray(raw)) {
        throw new AnswersValidationError(`« ${field.label} » attend une liste de réponses.`);
      }
      const values = dedupe(
        raw
          .map((v) => {
            if (typeof v !== "string") {
              throw new AnswersValidationError(`Réponse invalide pour « ${field.label} ».`);
            }
            return v.trim();
          })
          .filter((v) => v.length > 0),
      );
      for (const v of values) {
        if (!options.includes(v)) {
          throw new AnswersValidationError(`Option invalide pour « ${field.label} ».`);
        }
      }
      return values;
    }
    case "MULTIPLE_CHOICE":
    case "DROPDOWN": {
      const value = requireString(field, raw);
      if (!options.includes(value)) {
        throw new AnswersValidationError(`Option invalide pour « ${field.label} ».`);
      }
      return value;
    }
    case "NUMBER": {
      const value = requireString(field, raw);
      if (!Number.isFinite(Number(value))) {
        throw new AnswersValidationError(`« ${field.label} » attend un nombre.`);
      }
      return value;
    }
    default: {
      // SHORT_TEXT / LONG_TEXT
      return requireString(field, raw);
    }
  }
}

function requireString(field: EventFormField, raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AnswersValidationError(`« ${field.label} » attend une seule réponse.`);
  }
  const value = raw.trim();
  if (value.length > FORM_LIMITS.maxAnswerLength) {
    throw new AnswersValidationError(`La réponse à « ${field.label} » est trop longue.`);
  }
  return value;
}

function isKnownType(type: unknown): type is EventFieldType {
  return (
    type === "SHORT_TEXT" ||
    type === "LONG_TEXT" ||
    type === "NUMBER" ||
    type === "MULTIPLE_CHOICE" ||
    type === "CHECKBOXES" ||
    type === "DROPDOWN"
  );
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}
