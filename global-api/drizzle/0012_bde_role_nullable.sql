-- Make role_id nullable on bde_pole_members so that deleting a role
-- cascades to NULL instead of blocking.
ALTER TABLE "bde_pole_members" ALTER COLUMN "role_id" DROP NOT NULL;
