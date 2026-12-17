-- Leads now go through Sourcing and then Screening, and On Hold and Lost record the stage the lead
-- was in. Renaming the values moves the existing leads with them:
-- Under Review -> Sourcing, On Hold -> On Hold Sourcing, Lost (REJECTED) -> Lost Sourcing.
-- AlterEnum
ALTER TYPE "EngagementLeadStatus" RENAME VALUE 'UNDER_REVIEW' TO 'SOURCING';
ALTER TYPE "EngagementLeadStatus" RENAME VALUE 'ON_HOLD' TO 'ON_HOLD_SOURCING';
ALTER TYPE "EngagementLeadStatus" RENAME VALUE 'REJECTED' TO 'LOST_SOURCING';

-- Qualified and converted leads were already moved under review; catch any written since.
UPDATE "EngagementLead"
SET "status" = 'SOURCING'
WHERE "status" IN ('QUALIFIED', 'CONVERTED');

-- AlterEnum
ALTER TYPE "EngagementLeadStatus" ADD VALUE 'SCREENING';
ALTER TYPE "EngagementLeadStatus" ADD VALUE 'ON_HOLD_SCREENING';
ALTER TYPE "EngagementLeadStatus" ADD VALUE 'LOST_SCREENING';
