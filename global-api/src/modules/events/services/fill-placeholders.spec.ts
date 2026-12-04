import { describe, expect, it } from "vitest";
import { fillPlaceholders, frenchList, frenchLongDate } from "./fill-placeholders";

const values = {
  titre: "Gala 2027",
  date: "samedi 1 mars 2027",
  lieu: "Salle des fêtes",
  responsables: "Ana Martin et Bob Durand",
  type: "Gala",
};

describe("template placeholders", () => {
  it("are filled in every text node, the template left untouched", () => {
    const template = {
      type: "doc" as const,
      content: [
        { type: "heading", content: [{ type: "text", text: "{{titre}}" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Le {{ date }} à {{lieu}}, par {{responsables}} ({{type}})." },
          ],
        },
      ],
    };
    const filled = fillPlaceholders(template, values);
    expect(JSON.stringify(filled)).toContain('"text":"Gala 2027"');
    expect(JSON.stringify(filled)).toContain(
      "Le samedi 1 mars 2027 à Salle des fêtes, par Ana Martin et Bob Durand (Gala).",
    );
    expect(JSON.stringify(template)).toContain("{{titre}}");
  });

  it("leave unknown placeholders and non-text fields alone", () => {
    const template = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          attrs: { title: "{{titre}}" },
          content: [{ type: "text", text: "{{inconnu}}" }],
        },
      ],
    };
    expect(fillPlaceholders(template, values)).toEqual(template);
  });

  it("cannot break the JSON or inject markup", () => {
    const filled = fillPlaceholders(
      { type: "doc", content: [{ type: "text", text: "{{titre}}" }] },
      { ...values, titre: '"}]<script>alert(1)</script>' },
    );
    expect((filled.content as { text: string }[])[0].text).toBe('"}]<script>alert(1)</script>');
  });

  it("dates read in Paris time and names as a French list", () => {
    expect(frenchLongDate(new Date("2027-02-28T23:30:00Z"))).toBe("lundi 1 mars 2027");
    expect(frenchList(["Ana Martin", "Bob Durand", "Cy Leroy"])).toBe(
      "Ana Martin, Bob Durand et Cy Leroy",
    );
  });
});
