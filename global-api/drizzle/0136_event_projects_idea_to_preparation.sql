-- GENERAL-161 follow-up: "Idée" is not a project status (a project exists once
-- it is being prepared). Move any IDEA row before the next migration drops it.
UPDATE "event_projects" SET "status" = 'PREPARATION', "updated_at" = now() WHERE "status" = 'IDEA';
