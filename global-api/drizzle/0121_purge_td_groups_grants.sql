-- The td-groups module is gone (0120 dropped its tables). permission_grants.module
-- is free text, so its grants survive as dead rows unless removed here.
DELETE FROM "permission_grants" WHERE "module" = 'td-groups';
