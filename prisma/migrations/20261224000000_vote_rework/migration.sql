-- Votes used to be only yes or no: count existing yeses as strong yeses, and
-- existing nos as strong nos
ALTER TABLE "levelsInVoting" RENAME COLUMN "yeses" TO "strongYes";
ALTER TABLE "levelsInVoting" RENAME COLUMN "nos" TO "strongNo";

UPDATE "levelsInVoting" SET "strongYes" = 0 WHERE "strongYes" IS NULL;
UPDATE "levelsInVoting" SET "strongNo" = 0 WHERE "strongNo" IS NULL;

-- AlterTable
ALTER TABLE "levelsInVoting" ALTER COLUMN "strongYes" SET NOT NULL,
ALTER COLUMN "strongYes" SET DEFAULT 0,
ALTER COLUMN "strongNo" SET NOT NULL,
ALTER COLUMN "strongNo" SET DEFAULT 0,
ADD COLUMN     "yes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "neutral" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "abstain" INTEGER NOT NULL DEFAULT 0;
