import { AssignmentStatus } from "@prisma/client";

export const DEFAULT_PAGE = 1;
export const DEFAULT_PER_PAGE = 20;

export const ACTIVE_ASSIGNMENT_STATUSES: AssignmentStatus[] = [
  AssignmentStatus.SELECTED,
  AssignmentStatus.ASSIGNED,
];

export const MY_ASSIGNMENTS_STATUSES: AssignmentStatus[] = [
  AssignmentStatus.SELECTED,
  AssignmentStatus.ASSIGNED,
  AssignmentStatus.COMPLETED,
  AssignmentStatus.TERMINATED,
];

export const ASSIGNMENT_COMPLETION_STATUSES: AssignmentStatus[] = [
  AssignmentStatus.OFFER_REJECTED,
  AssignmentStatus.COMPLETED,
  AssignmentStatus.TERMINATED,
];

export const ERROR_MESSAGES = {
  MissingDuration:
    "Provide durationStartDate and durationEndDate, or durationWeeks, or durationMonths.",
  ProjectNotFound: "Project not found.",
  ProjectChangeBlockedByBillingAccount:
    "Cannot change engagement project because the current project has a billing account assigned.",
  InvalidSkills: "One or more required skills are invalid.",
  DuplicateApplication: "You have already applied to this engagement",
  MemberNotFound: "Member profile not found",
  EngagementNotOpen: "This engagement is no longer accepting applications",
  UnauthorizedApplicationAccess:
    "You do not have permission to view this application",
  EngagementNotAssigned:
    "Cannot add feedback to an engagement that is not assigned to a member",
  AssignmentNotFound: "Engagement assignment not found",
  TimesheetNotFound: "Timesheet not found",
  TimesheetEntriesNotFound:
    "One or more timesheet entries were not found on this assignment.",
  TimesheetEntryApprovedReadOnly:
    "Approved timesheet entries cannot be changed. Ask an administrator to reopen them.",
  TimesheetTmReadOnly:
    "Talent Manager can approve submitted timesheet entries but cannot edit or submit entries.",
  TimesheetOverrideReasonRequired:
    "An override reason is required when an administrator acts on another user's behalf.",
  TimesheetAssignmentNotActive:
    "Timesheet entries can only be entered or submitted while the assignment is active.",
  TimesheetManagerCannotEdit:
    "Managers can approve timesheet entries but cannot change hours or remarks.",
  TimesheetManagerCannotSubmit:
    "Managers cannot submit timesheet entries on a member's behalf.",
  TimesheetMemberCannotApprove:
    "Only an assigned manager or an administrator can approve timesheet entries.",
  TimesheetSummaryNotForMembers:
    "Only an assigned manager or an administrator can read approved-hours summaries.",
  TimesheetPaymentNotForMembers:
    "Only an assigned manager, a Talent Manager or an administrator can link timesheet entries to a payment.",
  TimesheetPaymentNotApproved: "Only approved timesheet entries can be paid.",
  TimesheetPaymentAlreadyPaid:
    "One or more entries were already paid, so nothing was linked.",
  TimesheetAuditAdminOnly:
    "Only an administrator can read timesheet audit history.",
  TimesheetReopenAdminOnly:
    "Only an administrator can reopen approved timesheet entries.",
  TimesheetReopenNotApproved:
    "Only approved timesheet entries can be reopened.",
  TimesheetRevertToDraftAdminOnly:
    "Only an administrator can revert submitted timesheet entries to draft.",
  TimesheetRevertToDraftNotSubmitted:
    "Only submitted timesheet entries can be reverted to draft.",
  TimesheetRevertToDraftConflict:
    "One or more entries changed status while being reverted, so nothing was reverted. Reload and try again.",
  TimesheetMemberCannotReturn:
    "Only an assigned manager or an administrator can return timesheet entries for corrections.",
  TimesheetReturnNotSubmitted:
    "Only submitted timesheet entries can be returned for corrections.",
  TimesheetReturnConflict:
    "One or more entries changed status while being returned, so nothing was returned. Reload and try again.",
  TimesheetManagerCannotDelete: "Managers cannot delete timesheet entries.",
  TimesheetDeleteRejected:
    "Only unpaid draft entries can be deleted, so nothing was deleted.",
  AssignmentRemoveNotSelected:
    "Only a selected assignment the member has not accepted yet can be removed. Terminate or complete an accepted assignment instead.",
  AssignmentRemoveHasTimesheets:
    "This assignment has timesheet entries, so it cannot be removed. Terminate it instead.",
  TimesheetSubmitFutureWorkPeriod:
    "You cannot submit timesheets for future work periods. Save your entries and submit them once the relevant work period begins.",
  TimesheetSubmitRejected:
    "Some entries cannot be submitted, so nothing was submitted.",
  TimesheetDuplicateWorkDate:
    "The same work date appears more than once in this request.",
  TimesheetHoursRequired: "Hours worked is required.",
  TimesheetRemarksRequired: "Remarks are required before submitting.",
  TimesheetHoursNumeric: "Hours worked must be a number.",
  TimesheetHoursNegative: "Hours worked cannot be negative.",
  TimesheetHoursTooHigh: "Hours worked cannot exceed 24 for a single day.",
  TimesheetRangeInverted: "The to date cannot be earlier than the from date.",
  TimesheetRangeTooLong:
    "Timesheet entries saved at once cannot span more than 31 days.",
  UnauthorizedTimesheetList:
    "You do not have permission to list timesheet engagements.",
  WorkPeriodSummaryRangeRequired:
    "Select the work period (from and to dates) to see its summary.",
  WorkPeriodSummaryRangeTooLong:
    "The work period summary cannot span more than 93 days.",
  UnauthorizedWorkPeriodList:
    "Only administrators and talent managers can view work periods.",
  UnauthorizedApprovedTimesheetList:
    "Only administrators and talent managers can list approved timesheets.",
  UnauthorizedPendingApprovalTimesheets:
    "Only administrators can view pending timesheet approvals or send approval reminders.",
  PendingApprovalRemindersNotConfigured:
    "Timesheet approval reminder emails are not configured.",
  UnauthorizedPendingSubmissionTimesheets:
    "Only administrators can view pending timesheet submissions or send submission reminders.",
  PendingSubmissionRemindersNotConfigured:
    "Timesheet submission reminder emails are not configured.",
  PendingSubmissionRangeTooLong:
    "The work period cannot span more than 31 days.",
  EngagementNotFound: "Engagement not found",
  ManagerUserIdRequired: "A Topcoder user id is required.",
  ManagerHandleUnresolved:
    "No Topcoder member was found for that user id. Send the manager's handle alongside the user id, or check the id.",
  ManagerInactive:
    "That member is inactive and cannot be assigned as a manager.",
  DuplicateEngagementManager:
    "That member is already assigned as a manager on this engagement.",
  EngagementManagerNotFound:
    "That member is not assigned as a manager on this engagement.",
  ManagerAuditAdminOrTmOnly:
    "Only an administrator or Talent Manager can read manager assignment history.",
  UnauthorizedManagerRead:
    "You do not have permission to view managers for this engagement.",
  UnauthorizedManagerChange:
    "Only administrators can change engagement manager assignments.",
  AssignmentEngagementMismatch:
    "Assignment does not belong to the specified engagement",
  FeedbackTokenExpired:
    "The feedback link has expired. Please request a new link.",
  FeedbackTokenInvalid:
    "Invalid feedback link. Please check the URL or request a new link.",
  MemberExperienceNotFound: "Member experience record not found",
  UnauthorizedExperienceAccess:
    "You do not have permission to access this experience record",
  EngagementHasMembers:
    "This engagement cannot be deleted because it has member assignment history. Cancel the engagement instead.",
};
