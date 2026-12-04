/**
 * Pure helper for the dynamic contact-field blocks (mirrors the events
 * `form-schema.ts` model). Sanitises a BDE-authored field array before it is
 * stored: assigns stable ids, trims, enforces the known type union + size caps,
 * drops blank-value blocks, and keeps `placeId` only on LOCATION fields. Kept
 * framework-free so it unit-tests trivially.
 */
import { randomUUID } from "node:crypto";
import { type ContactField, type ContactFieldType } from "../entities/contact-entry.schema";

export const CONTACT_FIELD_TYPES: readonly ContactFieldType[] = [
  "PHONE",
  "EMAIL",
  "WEBSITE",
  "LOCATION",
  "HOURS",
  "TEXT",
];

export const CONTACT_FIELD_LIMITS = {
  maxFields: 20,
  maxLabelLength: 120,
  maxValueLength: 2000,
  maxPlaceIdLength: 128,
} as const;

const KNOWN_TYPES = new Set<ContactFieldType>(CONTACT_FIELD_TYPES);

function isKnownType(type: unknown): type is ContactFieldType {
  return typeof type === "string" && KNOWN_TYPES.has(type as ContactFieldType);
}

export function normalizeContactFields(input: unknown): ContactField[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: ContactField[] = [];
  for (const raw of input.slice(0, CONTACT_FIELD_LIMITS.maxFields)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (!isKnownType(r.type)) continue;
    const value = typeof r.value === "string" ? r.value.trim() : "";
    if (!value) continue; // a field with no value is meaningless

    let id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id || seen.has(id)) id = randomUUID();
    seen.add(id);

    const field: ContactField = {
      id,
      type: r.type,
      value: value.slice(0, CONTACT_FIELD_LIMITS.maxValueLength),
    };
    const label = typeof r.label === "string" ? r.label.trim() : "";
    if (label) field.label = label.slice(0, CONTACT_FIELD_LIMITS.maxLabelLength);
    if (r.type === "LOCATION") {
      const placeId = typeof r.placeId === "string" ? r.placeId.trim() : "";
      if (placeId) field.placeId = placeId.slice(0, CONTACT_FIELD_LIMITS.maxPlaceIdLength);
    }
    out.push(field);
  }
  return out;
}
