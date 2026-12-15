-- One-off: run as the owner of "XpTransaction" (or a superuser), not through prisma migrate.
-- Removes XP ledger rows that non-platform (guest) creators were given before awardXp skipped them.

BEGIN;

ALTER TABLE "XpTransaction" DISABLE TRIGGER "XpTransaction_immutable";

DELETE FROM "XpTransaction" x
USING "Creator" c
WHERE c."userId" = x."userId" AND c."isGuest" = true;

ALTER TABLE "XpTransaction" ENABLE TRIGGER "XpTransaction_immutable";

COMMIT;
