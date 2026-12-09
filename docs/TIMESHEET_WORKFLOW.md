# Timesheet Workflow

How a timesheet entry moves between statuses, who may move it, and what each move records.

A timesheet entry is one member's hours for one calendar day on one engagement assignment. Entries hang off
`EngagementAssignment`, so "one entry per member per engagement per day" is a database unique constraint rather
than a rule application code has to remember.

## Status flow

```mermaid
stateDiagram-v2
  direction LR

  [*] --> DRAFT : Member saves hours for a day
  DRAFT : Displayed as "-"
  DRAFT : Member can edit

  DRAFT --> SUBMITTED : Member submits\nAdministrator submits on behalf (reason required)

  SUBMITTED : Awaiting a manager
  SUBMITTED --> DRAFT : Member edits hours or remarks\n(resubmission required)
  SUBMITTED --> DRAFT : Manager returns for corrections (corrections required)\nreturnedAt is set until resubmitted
  SUBMITTED --> APPROVED : Any assigned manager approves (comment required)\nAdministrator approves on behalf (reason required)\nSystem auto-approves after 7 days (see Auto-approval)

  APPROVED : Read-only to member and manager
  APPROVED : Eligible for payment
  APPROVED --> DRAFT : Administrator reopens (reason required)\nreopenedAt is set

  APPROVED --> [*]
```

There is deliberately **no rejection status**. A manager who disagrees with an entry returns it for corrections,
which sends it back to `DRAFT` with the corrections to make, or escalates to an administrator. Adding `REJECTED` would have to answer every
question `DRAFT` already answers - can a member edit it, can a manager approve it - with the same answers.

Reopening likewise returns an entry to `DRAFT` rather than introducing a fourth status. The fact that the entry
was once approved survives in `reopenedAt` plus the `REOPENED` audit record, which is what the UI badges from.

Returning for corrections works the same way. The entry goes back to `DRAFT` with `returnedAt`, `returnedByHandle`
and `returnComment` set, which is what shows it as "Returned for Corrections" with what to fix. The member edits and
resubmits it like any draft, and resubmitting clears those fields; the request stays on the `RETURNED` audit record.

## Status semantics

| Status | Displayed as | Member can edit | Manager can approve | Payable |
| --- | --- | --- | --- | --- |
| `DRAFT` | `-` | yes | no | no |
| `SUBMITTED` | `Submitted` | yes, but the entry resets to `DRAFT` | yes | no |
| `APPROVED` | `Approved` | no | no, already approved | yes |

## Who is who

Authorization is resolved per assignment, server-side, before any endpoint touches an entry. The result is
returned to clients as `viewerRole` so the UI renders from a server decision rather than guessing from JWT
roles.

| Role | How it is established |
| --- | --- |
| `MEMBER` | the caller is the assignment's `memberId` |
| `MANAGER` | a live `EngagementManager` row exists for the assignment's engagement (`removedAt IS NULL`) |
| `ADMINISTRATOR` | the caller holds a `PrivilegedUserRoles` role, or is a machine token with `manage:timesheets` |

`PrivilegedUserRoles` **is** the administrator definition for timesheets: `Administrator` plus the Topcoder
Project, Task, and Talent Manager platform roles.

Note the asymmetry, which is load-bearing rather than incidental. A platform manager role makes someone an
**administrator** here, not an approving **manager**. Manager authority comes only from an `EngagementManager`
row. So a Topcoder Project Manager who is not assigned to an engagement acts on its timesheets through the
administrator path - override reason required, audited as `ADMIN_OVERRIDE` - rather than approving as a manager.
That is what stops the audit requirements being sidestepped by a role that merely has "manager" in its name.

A caller with none of those relationships receives **`404`**, never `403`. A `403` would confirm that the
assignment exists, which is enough to enumerate assignment ids by probing.

## Role x action matrix

| Action | Member (assignee) | Assigned manager | Administrator | Unrelated caller |
| --- | --- | --- | --- | --- |
| Read the timesheet | yes | yes | yes | `404` |
| Create or edit a draft | yes | `403` | yes | `404` |
| Edit a submitted entry | yes, resets to `DRAFT` | `403` | yes | `404` |
| Edit an approved entry | `409` | `409` | yes, reason required | `404` |
| Submit | yes | `403` | yes, reason required | `404` |
| Approve | `403` | yes, comment required | yes, reason + comment required | `404` |
| Return a submitted entry for corrections | `403` | yes, corrections required | yes, reason + corrections required | `404` |
| Reopen an approved entry | `403` | `403` | yes, reason required | `404` |
| List timesheets (landing) | n/a | own engagements only | all eligible | empty or `403` |
| Read an entry's audit history | `403` | `403` | yes | `404` |

Every administrator action that overrides a member's or a manager's work requires a reason, and that reason is
recorded with the administrator's identity, the timestamp, and the previous value and status.

## Derived transitions

The status resulting from a write is **derived by the server** by comparing stored values with incoming ones.
Any status a client sends is ignored - the global `ValidationPipe` runs with `whitelist: true`, so an unknown
field never reaches the service in the first place, and the service does not read one either.

| Stored | Incoming change | Result | Audit action |
| --- | --- | --- | --- |
| *(no row)* | a valid entry | created as `DRAFT` | `CREATED` |
| `DRAFT` | hours or remarks differ | stays `DRAFT` | `UPDATED` |
| `SUBMITTED` | hours or remarks differ | → `DRAFT`, `submittedAt`/`submittedBy` cleared | `UNSUBMITTED` |
| `SUBMITTED` | nothing material differs | no-op, no audit noise | *(none)* |
| `APPROVED` | member or manager caller | `409` | *(none)* |
| `APPROVED` | administrator with a reason | applied, previous values preserved | `ADMIN_OVERRIDE` |
| `APPROVED` | administrator with no reason | `400` | *(none)* |

A transition on one entry never affects its siblings in the same request: a member editing one of five submitted
days resets that day and leaves the other four `SUBMITTED`.

## Auto-approval

A submission no manager has acted on is approved by the system once it is safe to (`TimesheetAutoApprovalService`,
daily on `TIMESHEET_AUTO_APPROVAL_CRON`, UTC, default `0 2 * * *`; off unless `TIMESHEET_AUTO_APPROVAL_ENABLED=true`).

The work period is **one submission**: the entries a member submitted together, which share their assignment and exact
`submittedAt`, running from their earliest to their latest work date - the same period the submitted email shows the
managers. A submission is approved as a whole only when all of these hold:

1. its hours add up to no more than the expected hours for the period: the assignment's standard hours per day times
   the weekdays (Monday to Friday) in the period that fall inside the assignment dates - the same figure the payment
   summary reports as `expectedHours`. Weekend days expect nothing, and an assignment without standard hours is never
   auto-approved;
2. the engagement has at least one current manager;
3. it has been pending approval for at least 7 days since it was submitted (`TIMESHEET_AUTO_APPROVAL_PENDING_DAYS`).
   Working days are not stored per assignment, so these are calendar days;
4. none of its work dates is in the future (a period ending today counts as past);
5. it was submitted on or after the start date, `TIMESHEET_AUTO_APPROVAL_START_DATE` (`YYYY-MM-DD`, UTC, default
   `2026-11-24`, the day auto-approval went live). Timesheets submitted earlier stay with the managers.

Anything else waits for a manager as before. Entries a manager already approved or returned, or that the member edited
back to draft, are no longer part of the submission. Approved entries carry `approvedByHandle: "System"`,
`approvedBy: "system"` and the comment `Auto Approved by the system`; the audit records are `APPROVED` with actor role
`SYSTEM`. The approval is guarded on every entry still being submitted at that `submittedAt`, so a manager approving at
the same moment, or a second API instance running the same schedule, matches nothing and is skipped - no entry is
approved twice and no email goes out twice. Each run logs how many submissions it approved and why it left the rest.

## Concurrent approval

Approval is a single conditional update guarded on the entries still being `SUBMITTED`, and that guard is the
entire concurrency control - no row locks, no retries:

```sql
UPDATE "EngagementTimesheetEntry"
   SET status = 'APPROVED', ...
 WHERE id IN (:entryIds) AND status = 'SUBMITTED'
```

Two managers approving the same selection at the same moment therefore approve every entry exactly once. The
entries the guard skipped come back in the response with the status they actually had and the handle of the
manager who got there first, rather than the whole batch failing:

```json
{
  "approved": ["entry-1", "entry-2", "entry-3"],
  "skipped": [{ "id": "entry-4", "currentStatus": "APPROVED", "approvedByHandle": "maryj" }]
}
```

## Validation

| Rule | Behaviour |
| --- | --- |
| Hours must be numeric, decimals allowed | `8`, `8.5`, `9.5` accepted; anything unparseable is `400` |
| Hours must not be negative | `400` |
| Hours must not exceed 24 for one day | `400`. A soft warning above the assignment's `standardHoursPerDay` is a UI concern |
| A date range must not span more than 31 days | `400`, on both reads and writes |
| `toDate` must not precede `fromDate` | `400` |
| The same work date twice in one payload | `400` |
| Entries outside the assignment's start/end dates | **allowed** - assignment dates are often set loosely - and returned with `outsideAssignmentWindow: true` so the administrator view can flag them |

Hours are stored as `DECIMAL(5,2)` and travel as strings. Approved hours become a payment amount, so they must
sum exactly; a JSON number would put them through a float on the way.

## Audit trail

Every mutation writes an `EngagementTimesheetAudit` record **inside the same transaction as the change**, so a
mutation that succeeds while its audit record fails is impossible in both directions. Each record carries the
action, previous and updated values and statuses, the actor's id, handle and role, the timestamp, and the
approval comment or override reason.

Entry-scoped rows carry `timesheetEntryId`; manager assignment and removal are engagement-scoped and carry
`engagementId` instead. Exactly one of the two is set on every row, enforced by a database check constraint.

## Lifecycle events

Each mutation, once it commits, sends its email (`TimesheetEmailService`, published as `external.action.email`). One
action sends one email per recipient, covering every entry it touched. The topic itself is published on the bus only
when `TIMESHEET_LIFECYCLE_EVENTS_ENABLED=true` (off by default: nothing consumes these topics), and always after the
emails, so a lifecycle publish the bus rejects cannot take the emails down with it. An event or email failure is logged
and never fails the mutation; an email whose template ID is not configured is skipped.

| Topic | When | Emailed to | Template env var |
| --- | --- | --- | --- |
| `engagement.timesheet.submitted` | entries submitted, including on a member's behalf | every current manager, separately | `SENDGRID_TIMESHEET_SUBMITTED_TEMPLATE_ID` |
| `engagement.timesheet.unsubmitted` | a submitted entry was edited and reset to draft | the member | `SENDGRID_TIMESHEET_RESUBMISSION_REQUIRED_TEMPLATE_ID` |
| `engagement.timesheet.approved` | entries approved | the member | `SENDGRID_TIMESHEET_APPROVED_TEMPLATE_ID` |
| `engagement.timesheet.reopened` | an administrator reopened approved entries | the member | `SENDGRID_TIMESHEET_ADMIN_CHANGED_TEMPLATE_ID` (`changeType: "reopened"`) |
| `engagement.timesheet.auto-approved` | the system auto-approved a submission | every current manager and every Flexi Talent Manager (the Identity role named by `FLEXI_TALENT_MANAGER_ROLE_NAME`), separately and once each, and the member | `SENDGRID_TIMESHEET_AUTO_APPROVED_MANAGER_TEMPLATE_ID` and `SENDGRID_TIMESHEET_AUTO_APPROVED_MEMBER_TEMPLATE_ID` (templates in [`emails/timesheet-auto-approved-manager.html`](./emails/timesheet-auto-approved-manager.html) and [`emails/timesheet-auto-approved-member.html`](./emails/timesheet-auto-approved-member.html)) |
| `engagement.timesheet.returned-for-corrections` | a manager returned submitted entries for corrections | the member | `SENDGRID_TIMESHEET_RETURNED_FOR_CORRECTIONS_TEMPLATE_ID` (template in [`emails/timesheet-returned-for-corrections.html`](./emails/timesheet-returned-for-corrections.html)) |
| `engagement.timesheet.reverted-to-draft` | an administrator moved submitted entries back to draft | the member | `SENDGRID_TIMESHEET_REVERTED_TO_DRAFT_TEMPLATE_ID` (template in [`emails/timesheet-reverted-to-draft.html`](./emails/timesheet-reverted-to-draft.html)) |
| `engagement.timesheet.overridden` | an administrator changed an approved entry | the member | `SENDGRID_TIMESHEET_ADMIN_CHANGED_TEMPLATE_ID` (`changeType: "modified"`) |

Assigning a manager to an engagement emails that manager (`SENDGRID_ENGAGEMENT_MANAGER_ASSIGNED_TEMPLATE_ID`).
Removing one sends nothing.

An administrator can also remind managers about timesheets still waiting for approval, from the Work App's Pending
Timesheet Approvals tab (`POST /timesheets/pending-approval/reminders`). Each selected engagement's current
managers get one email each (`SENDGRID_TIMESHEET_APPROVAL_REMINDER_TEMPLATE_ID`, template in
[`emails/timesheet-approval-reminder.html`](./emails/timesheet-approval-reminder.html)).

From the Pending Timesheet Submissions tab an administrator can likewise remind members who have not submitted for a
work period (`POST /timesheets/pending-submission/reminders`). One email per selected assignment, to the member's
Topcoder email and - when the assignment's Candidate Wipro ID holds an email address - their Wipro email
(`SENDGRID_TIMESHEET_SUBMISSION_REMINDER_TEMPLATE_ID`, template in
[`emails/timesheet-submission-reminder.html`](./emails/timesheet-submission-reminder.html)). Its link opens the
member's timesheet on that work period.

Timesheet template data: `recipientFirstName`, `recipientHandle`, `engagementTitle`, `memberHandle`,
`actorHandle`, `memberDisplayName`, `managerDisplayNames` and `actorDisplayName` (`Name (handle)` as on the timesheet
page; the managers are comma-separated), `entryCount`, `totalHours`, `workDates` (`DD-MM-YYYY` list), `fromDate`, `toDate`, `workPeriod` (`DD-MM-YYYY - DD-MM-YYYY`), `comment`
(approval comment or override reason, empty otherwise), `timesheetUrl`, and `changeType` on the administrator
template. Manager-assigned data: `recipientFirstName`, `recipientHandle`, `engagementTitle`, `actorHandle`,
`timesheetsUrl`. Approval reminder data: `recipientFirstName`, `recipientHandle`, `timesheetsUrl` (the
engagements app's timesheet list, opened on Pending Approval). Submission reminder data: `recipientFirstName`,
`recipientHandle`, `engagementTitle`, `fromDate`, `toDate`, `workPeriod`, `timesheetUrl` (the member's timesheet,
opened on the work period).

## Endpoints

See [`TIMESHEET_API.md`](./TIMESHEET_API.md) for the request and response contract.

| Method | Path |
| --- | --- |
| `GET` | `/engagements/:engagementId/assignments/:assignmentId/timesheets` |
| `PUT` | `/engagements/:engagementId/assignments/:assignmentId/timesheets/entries` |
| `POST` | `/engagements/:engagementId/assignments/:assignmentId/timesheets/submit` |
| `POST` | `/engagements/:engagementId/assignments/:assignmentId/timesheets/approve` |
| `POST` | `/engagements/:engagementId/assignments/:assignmentId/timesheets/reopen` |
| `GET` | `/engagements/:engagementId/assignments/:assignmentId/timesheets/entries/:entryId/audit` |
| `GET` | `/timesheets/engagements` |

None of these declares a scope. `PermissionsGuard` refuses every non-administrator human once scopes are
declared, and members and managers are exactly who these endpoints are for, so the guard enforces authentication
and the service resolves authorization per assignment - the same shape as the member-facing engagements
endpoints.
