import { describe, expect, it } from "vitest";
import type { EventFormField, EventFormSchema } from "../entities/event.schema";
import { AnswersValidationError, normalizeFormSchema, validateAnswers } from "./form-schema";

function schema(fields: EventFormField[]): EventFormSchema {
  return { version: 1, fields };
}

const shortText = (over: Partial<EventFormField> = {}): EventFormField => ({
  id: "name",
  type: "SHORT_TEXT",
  label: "Ton nom ?",
  required: false,
  ...over,
});
const single = (over: Partial<EventFormField> = {}): EventFormField => ({
  id: "size",
  type: "MULTIPLE_CHOICE",
  label: "Taille",
  required: false,
  options: ["S", "M", "L"],
  ...over,
});
const multi = (over: Partial<EventFormField> = {}): EventFormField => ({
  id: "diet",
  type: "CHECKBOXES",
  label: "Régimes",
  required: false,
  options: ["Végé", "Vegan", "Sans gluten"],
  ...over,
});

describe("normalizeFormSchema", () => {
  it("returns the canonical empty form for null/undefined", () => {
    expect(normalizeFormSchema(undefined)).toEqual({ version: 1, fields: [] });
    expect(normalizeFormSchema(null)).toEqual({ version: 1, fields: [] });
  });

  it("assigns a fresh id when one is missing", () => {
    const out = normalizeFormSchema(schema([shortText({ id: "" })]));
    expect(out.fields).toHaveLength(1);
    expect(out.fields[0].id).toMatch(/[0-9a-f-]{36}/);
  });

  it("de-duplicates ids across fields", () => {
    const out = normalizeFormSchema(schema([shortText({ id: "dup" }), single({ id: "dup" })]));
    expect(out.fields[0].id).not.toEqual(out.fields[1].id);
  });

  it("trims labels and drops blank-label fields", () => {
    const out = normalizeFormSchema(
      schema([shortText({ label: "  Prénom  " }), shortText({ id: "x", label: "   " })]),
    );
    expect(out.fields).toHaveLength(1);
    expect(out.fields[0].label).toBe("Prénom");
  });

  it("strips options from non-choice fields", () => {
    const out = normalizeFormSchema(schema([shortText({ options: ["nope"] })]));
    expect(out.fields[0].options).toBeUndefined();
  });

  it("trims, de-dupes and drops blank options for choice fields", () => {
    const out = normalizeFormSchema(schema([single({ options: [" S ", "S", "", "M"] })]));
    expect(out.fields[0].options).toEqual(["S", "M"]);
  });

  it("drops a choice field whose options are all blank", () => {
    const out = normalizeFormSchema(schema([single({ options: ["", "  "] })]));
    expect(out.fields).toHaveLength(0);
  });

  it("caps fields at 30 and options at 20", () => {
    const many = Array.from({ length: 40 }, (_, i) => shortText({ id: `f${i}`, label: `Q${i}` }));
    expect(normalizeFormSchema(schema(many)).fields).toHaveLength(30);
    const opts = Array.from({ length: 30 }, (_, i) => `o${i}`);
    expect(normalizeFormSchema(schema([single({ options: opts })])).fields[0].options).toHaveLength(
      20,
    );
  });
});

describe("validateAnswers", () => {
  it("returns null when the form has no fields and no answers are sent", () => {
    expect(validateAnswers(schema([]), null)).toBeNull();
    expect(validateAnswers(schema([]), {})).toBeNull();
  });

  it("rejects answers when the form has no questions", () => {
    expect(() => validateAnswers(schema([]), { x: "y" })).toThrow(AnswersValidationError);
  });

  it("accepts a valid text answer", () => {
    const out = validateAnswers(schema([shortText()]), { name: "  Alice  " });
    expect(out).toEqual({ name: "Alice" });
  });

  it("omits optional unanswered fields", () => {
    expect(validateAnswers(schema([shortText()]), {})).toBeNull();
    expect(validateAnswers(schema([shortText()]), { name: "   " })).toBeNull();
  });

  it("enforces required fields", () => {
    expect(() => validateAnswers(schema([shortText({ required: true })]), {})).toThrow(
      /obligatoire/,
    );
    expect(() => validateAnswers(schema([multi({ required: true })]), { diet: [] })).toThrow(
      /obligatoire/,
    );
  });

  it("rejects unknown answer keys", () => {
    expect(() => validateAnswers(schema([shortText()]), { ghost: "x" })).toThrow(/inconnue/);
  });

  it("validates single-choice membership", () => {
    expect(validateAnswers(schema([single()]), { size: "M" })).toEqual({ size: "M" });
    expect(() => validateAnswers(schema([single()]), { size: "XXL" })).toThrow(/Option/);
  });

  it("rejects an array answer for a single-choice field", () => {
    expect(() => validateAnswers(schema([single()]), { size: ["M"] })).toThrow(/une seule/);
  });

  it("validates checkbox subset, de-dupes, and rejects bad options", () => {
    expect(validateAnswers(schema([multi()]), { diet: ["Végé", "Végé", "Vegan"] })).toEqual({
      diet: ["Végé", "Vegan"],
    });
    expect(() => validateAnswers(schema([multi()]), { diet: ["Carnivore"] })).toThrow(/Option/);
  });

  it("rejects a string answer for a checkbox field", () => {
    expect(() => validateAnswers(schema([multi()]), { diet: "Végé" })).toThrow(/liste/);
  });

  it("requires NUMBER answers to parse as a number", () => {
    const n = shortText({ id: "age", type: "NUMBER", label: "Âge" });
    expect(validateAnswers(schema([n]), { age: " 21 " })).toEqual({ age: "21" });
    expect(() => validateAnswers(schema([n]), { age: "vingt" })).toThrow(/nombre/);
  });

  it("rejects an over-length text answer", () => {
    const big = "x".repeat(2001);
    expect(() => validateAnswers(schema([shortText()]), { name: big })).toThrow(/trop longue/);
  });
});
