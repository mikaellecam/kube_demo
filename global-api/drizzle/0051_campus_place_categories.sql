-- 0051 — Campus-only V1: drop the off-campus (Valenciennes city) place categories.
-- The map covers only the Mont-Houy campus for V1, so the city-wide filter chips
-- (Bars, Loisirs, Culture, Partenaires BDE) are removed. The campus categories
-- (Sports, Restauration, Services, Lieux cultes de l'INSA) remain; BDI manages the
-- rest from the dashboard. Their place links are removed first.

DELETE FROM "place_category_links"
WHERE "category_id" IN (
  SELECT "id" FROM "place_categories"
  WHERE "slug" IN ('bars', 'loisirs', 'culture', 'partenaires-bde')
);
--> statement-breakpoint
DELETE FROM "place_categories"
WHERE "slug" IN ('bars', 'loisirs', 'culture', 'partenaires-bde');
