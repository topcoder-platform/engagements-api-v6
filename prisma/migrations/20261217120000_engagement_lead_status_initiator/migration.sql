-- Putting a lead on hold or losing it now records who initiated it (Topcoder or the account), and
-- putting it on hold also records why. Leads already on hold or lost have neither.
-- CreateEnum
CREATE TYPE "EngagementLeadStatusInitiator" AS ENUM ('TOPCODER', 'ACCOUNT');

-- AlterTable
ALTER TABLE "EngagementLead" ADD COLUMN "onHoldReason" TEXT,
ADD COLUMN "statusInitiatedBy" "EngagementLeadStatusInitiator";
