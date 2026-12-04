-- GENERAL-108: per-person module grants replace the single treasury toggle.
-- Everyone keeps exactly what they could do before: every non-money page at
-- write, and the money at write only where the toggle was on. NULL is "none".
UPDATE "ac_access"
SET "application_level" = 'write',
    "events_level" = 'write',
    "organisation_level" = 'write',
    "treasury_level" = CASE WHEN "treasury_access" THEN 'write'::"grant_level" END;
