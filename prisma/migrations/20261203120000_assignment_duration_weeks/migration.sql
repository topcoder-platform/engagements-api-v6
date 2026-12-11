-- PM-6863: assignment duration is stored in weeks (decimals allowed) instead of whole months.
-- AlterTable
ALTER TABLE "EngagementAssignment" ADD COLUMN "durationWeeks" DOUBLE PRECISION;

-- Convert existing month durations to weeks (52 weeks / 12 months), rounded to 2 decimals.
UPDATE "EngagementAssignment"
SET "durationWeeks" = ROUND(("durationMonths" * 52.0 / 12)::numeric, 2)
WHERE "durationMonths" IS NOT NULL;

-- AlterTable
ALTER TABLE "EngagementAssignment" DROP COLUMN "durationMonths";
