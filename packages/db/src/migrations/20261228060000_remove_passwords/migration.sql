-- track0 has no passwords any more: every way in (an email code, Google,
-- GitHub, SSO) proves who owns the email. Passwords from earlier
-- development builds go.
--
-- An account made with a password never proved its address, and anyone
-- could make one under someone else's. Its sessions are signed out, so
-- nobody keeps using it on that basis; the owner signs in again with an
-- email code, which proves the address. Workspaces and issues stay.
DELETE FROM "session"
WHERE "user_id" IN (
  SELECT "account"."user_id"
  FROM "account"
  JOIN "user" ON "user"."id" = "account"."user_id"
  WHERE "account"."provider_id" = 'credential' AND "user"."email_verified" = false
);
--> statement-breakpoint
DELETE FROM "account" WHERE "provider_id" = 'credential';
