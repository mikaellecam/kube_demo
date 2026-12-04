-- A&C activation links are gone: the BDE now names the président by account
-- e-mail (AcAccessService.addPresident). `INVITE` stays in ac_access_granted_via
-- for the rows it already produced.
DROP TABLE IF EXISTS "ac_access_invites";
