ALTER TABLE "XpTransaction" DISABLE TRIGGER "XpTransaction_immutable";

DELETE FROM "XpTransaction" x
USING "Creator" c
WHERE c."userId" = x."userId" AND c."isGuest" = true;

ALTER TABLE "XpTransaction" ENABLE TRIGGER "XpTransaction_immutable";

DELETE FROM "CreatorAchievement" a
USING "Creator" c
WHERE c."userId" = a."userId" AND c."isGuest" = true;

DELETE FROM "UserXpBalance" b
USING "Creator" c
WHERE c."userId" = b."userId" AND c."isGuest" = true;

DELETE FROM "LeaderboardSnapshot" l
USING "Creator" c
WHERE c."userId" = l."userId" AND c."isGuest" = true;
