-- Records the timesheet reminder emails administrators send, so the pending lists can show when one was last sent.
-- CreateEnum
CREATE TYPE "TimesheetReminderType" AS ENUM ('SUBMISSION', 'APPROVAL');

-- CreateTable
CREATE TABLE "EngagementTimesheetReminder" (
    "id" TEXT NOT NULL,
    "engagementAssignmentId" TEXT NOT NULL,
    "type" "TimesheetReminderType" NOT NULL,
    "fromDate" DATE,
    "toDate" DATE,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentBy" TEXT,

    CONSTRAINT "EngagementTimesheetReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EngagementTimesheetReminder_engagementAssignmentId_type_sen_idx" ON "EngagementTimesheetReminder"("engagementAssignmentId", "type", "sentAt");

-- AddForeignKey
ALTER TABLE "EngagementTimesheetReminder" ADD CONSTRAINT "EngagementTimesheetReminder_engagementAssignmentId_fkey" FOREIGN KEY ("engagementAssignmentId") REFERENCES "EngagementAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

