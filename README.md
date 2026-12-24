# Engagements API v6

Engagements API for managing temporary contract work opportunities.

## Tech Stack

- NestJS
- TypeScript
- PostgreSQL
- Prisma
- pnpm

## Prerequisites

- Node.js 26.13.1 (use the version in `.nvmrc`)
- pnpm 11.15.1

## Getting Started

1. Clone the repository.
2. Install dependencies:

```bash
pnpm install
```

3. Copy `.env.example` to `.env` and update values.
4. Run database migrations:

```bash
pnpm prisma:migrate
```

5. Start the development server:

```bash
pnpm start:dev
```

## Deployment

CircleCI builds and deploys the service to ECS on every push matching the
branch or tag filters in `.circleci/config.yml`. Both development and production
images run `appStartUp.sh`, which applies committed Prisma migrations with
`prisma migrate deploy` before starting the API. It uses the deployed
`DATABASE_URL`; a failed migration stops the container before the API starts.
Container restarts run the same check and skip migrations already applied.

The production image includes the Prisma CLI, schema, configuration, and
`prisma/migrations` directory. To apply the same migrations manually with the
appropriate `DATABASE_URL` configured, run `pnpm prisma:migrate:deploy`.

## External Prisma client

Services that aggregate engagement data directly can install the
`packages/engagements-prisma-client` Git subdirectory as
`@topcoder/engagements-api-v6`. Generated Prisma files are isolated in its
`generated` directory, so regeneration does not overwrite the public package
contract. The package re-exports all engagement models, enums, Prisma helpers,
and `PrismaClient`, together with the supported factory:

```ts
import { createEngagementsPrismaClient } from '@topcoder/engagements-api-v6';

const engagements = createEngagementsPrismaClient(
  process.env.ENGAGEMENTS_DATABASE_URL,
  { log: ['warn', 'error'] },
);
```

`createEngagementsPrismaClient(connectionString, options?)` creates the Prisma
7 PostgreSQL driver adapter, preserves the optional `schema` query parameter in
the connection URL, and returns a disconnected client that connects lazily on
its first query. Call `$disconnect()` during application shutdown. The factory
throws `TypeError` when `connectionString` is empty or not a string; Prisma may
raise its normal configuration and database errors while creating or using the
client. Connection-defining `adapter` and `accelerateUrl` options are owned by
the factory and intentionally excluded from its options type.

Run the package smoke test without connecting to a database with:

```bash
pnpm test:external-client
```

## Configuration

Set the following environment variables (see `.env.example` for defaults):

| Variable | Description |
| --- | --- |
| `PORT` | Port the API listens on. |
| `DATABASE_URL` | PostgreSQL connection string used by Prisma. |
| `AUTH_SECRET` | Shared secret for JWT verification in local/dev scenarios. |
| `VALID_ISSUERS` | JSON array of allowed JWT issuers. |
| `TOPCODER_API_URL_BASE` | Base URL for Topcoder API services. |
| `SKILL_NAME_CACHE_TTL_MS` | How long, in milliseconds, a standardized skill name resolved for engagement responses is reused before it is looked up again. Defaults to `3600000` (one hour); `0` turns the cache off. Failed lookups are never cached. |
| `SKILL_NAME_CACHE_MAX_ENTRIES` | Most skill names kept in that cache; the oldest are dropped first. Defaults to `5000`. |
| `PLATFORM_UI_BASE_URL` | Platform UI base URL used to generate anonymous feedback links. |
| `FLEXI_TALENT_IGNORED_PROJECT_IDS` | Comma-separated Work project IDs excluded from all Flexi Talent engagement and member responses. |
| `TIMESHEET_IGNORED_PROJECT_IDS` | Comma-separated Work project IDs (e.g. test projects) excluded from the timesheet landing list (`GET /timesheets/engagements`) for every viewer. |
| `TEST_PROJECT_IDS` | Comma-separated Work project IDs treated as test projects. Left out of `GET /engagements` and `GET /timesheets/approved` only when the caller passes `excludeTestProjects=true` (the Work App "Hide test projects" checkbox). |
| `AUTH0_URL` | Auth0 token endpoint for M2M client credentials. |
| `M2M_CLIENT_ID` | Auth0 M2M client ID. |
| `M2M_CLIENT_SECRET` | Auth0 M2M client secret. |
| `AUTH0_AUDIENCE` | Auth0 audience for M2M tokens. |
| `SENDGRID_ASSIGNMENT_OFFER_TEMPLATE_ID` | SendGrid template ID for assignment offer emails. Template data `contractDuration` is the assignment duration in weeks (decimals allowed, e.g. `12.4`), so the template should label it as weeks. |
| `SENDGRID_ENGAGEMENT_ASSIGNMENT_UPDATED_TEMPLATE_ID` | SendGrid template ID for engagement assignment update emails. Template data `contractDuration` and `durationWeeks` hold the assignment duration in weeks (decimals allowed); `durationMonths` is no longer sent. |
| `SENDGRID_ASSIGNMENT_OFFER_ACCEPTED_TEMPLATE_ID` | SendGrid template ID for assignment offer accepted emails. |
| `SENDGRID_ASSIGNMENT_OFFER_REJECTED_TEMPLATE_ID` | SendGrid template ID for assignment offer rejected emails. |
| `SENDGRID_UNDER_REVIEW_TEMPLATE_ID` | SendGrid template ID for notifying applicants their application is under review. |
| `SENDGRID_REJECTED_TEMPLATE_ID` | SendGrid template ID for notifying applicants their application was not selected. |
| `SENDGRID_APPLICATION_REVOKED_TEMPLATE_ID` | SendGrid template ID for telling a member their application was revoked, sent when an admin removes a selected assignment they had not accepted yet (`DELETE /engagements/:id/assignments/:assignmentId/offer`). Template: [`docs/emails/application-revoked.html`](docs/emails/application-revoked.html), subject `Engagement application revoked!`. Template data: `firstName`, `lastName`, `handle`, `email`, `engagementTitle`. Disabled while empty. |
| `SENDGRID_TIMESHEET_SUBMITTED_TEMPLATE_ID` | SendGrid template ID for telling engagement managers a timesheet was submitted for approval. |
| `SENDGRID_TIMESHEET_RESUBMISSION_REQUIRED_TEMPLATE_ID` | SendGrid template ID for telling a member that edited submitted entries went back to draft and need resubmitting. |
| `SENDGRID_TIMESHEET_APPROVED_TEMPLATE_ID` | SendGrid template ID for telling a member their timesheet entries were approved. |
| `SENDGRID_TIMESHEET_ADMIN_CHANGED_TEMPLATE_ID` | SendGrid template ID for telling a member an administrator reopened or modified approved entries. |
| `SENDGRID_TIMESHEET_AUTO_APPROVED_MANAGER_TEMPLATE_ID` | SendGrid template ID for telling each engagement manager the system auto-approved a submission. Template: [`docs/emails/timesheet-auto-approved-manager.html`](docs/emails/timesheet-auto-approved-manager.html), subject `The timesheets for Topcoder engagement have been Auto approved!`. Uses the timesheet template data, notably `engagementTitle`, `managerDisplayNames`, `workPeriod`, `totalHours`, `comment` and `timesheetUrl`. Disabled while empty. |
| `SENDGRID_TIMESHEET_AUTO_APPROVED_MEMBER_TEMPLATE_ID` | SendGrid template ID for telling the member the system auto-approved their submission. Template: [`docs/emails/timesheet-auto-approved-member.html`](docs/emails/timesheet-auto-approved-member.html), subject `The timesheets for your Topcoder engagement have been Auto approved!`. Same data as the manager email. Disabled while empty. |
| `TIMESHEET_LIFECYCLE_EVENTS_ENABLED` | `true` to publish the `engagement.timesheet.*` lifecycle topics on the bus (see `docs/TIMESHEET_WORKFLOW.md`, Lifecycle events). Off when empty; the timesheet emails are sent either way. |
| `TIMESHEET_AUTO_APPROVAL_ENABLED` | `true` to run timesheet auto-approval (see `docs/TIMESHEET_WORKFLOW.md`, Auto-approval). Off when empty. |
| `TIMESHEET_AUTO_APPROVAL_CRON` | When auto-approval runs, as a cron expression in UTC. Defaults to `0 2 * * *` (daily at 02:00). |
| `TIMESHEET_AUTO_APPROVAL_PENDING_DAYS` | Days a submission must have been pending approval before it can be auto-approved. Defaults to `7`. |
| `TIMESHEET_AUTO_APPROVAL_START_DATE` | Only timesheets submitted on or after this day (`YYYY-MM-DD`, UTC) are auto-approved; older ones stay with the managers. Defaults to `2026-11-24`. An unreadable value falls back to the default. |
| `SENDGRID_TIMESHEET_RETURNED_FOR_CORRECTIONS_TEMPLATE_ID` | SendGrid template ID for telling a member a manager returned their submitted timesheet entries for corrections. Template: [`docs/emails/timesheet-returned-for-corrections.html`](docs/emails/timesheet-returned-for-corrections.html), subject `The timesheets for your Topcoder engagement have been returned for corrections!`. Uses the timesheet template data (see `docs/TIMESHEET_WORKFLOW.md`), notably `engagementTitle`, `managerDisplayNames`, `workPeriod`, `totalHours`, `actorHandle` (the returning manager), `comment` (the required corrections) and `timesheetUrl`. Disabled while empty. |
| `SENDGRID_TIMESHEET_REVERTED_TO_DRAFT_TEMPLATE_ID` | SendGrid template ID for telling a member an administrator moved their submitted timesheet entries back to draft. Template: [`docs/emails/timesheet-reverted-to-draft.html`](docs/emails/timesheet-reverted-to-draft.html), subject `Your Topcoder engagement timesheets have been moved back to Draft status!`. Uses the timesheet template data (see `docs/TIMESHEET_WORKFLOW.md`), notably `engagementTitle`, `managerDisplayNames`, `workPeriod`, `totalHours`, `actorHandle`, `comment` (the reason) and `timesheetUrl`. Disabled while empty. |
| `SENDGRID_ENGAGEMENT_MANAGER_ASSIGNED_TEMPLATE_ID` | SendGrid template ID for telling a member they were made a manager of an engagement. |
| `SENDGRID_TIMESHEET_APPROVAL_REMINDER_TEMPLATE_ID` | SendGrid template ID for the reminder administrators send engagement managers about timesheets awaiting their approval. Template: [`docs/emails/timesheet-approval-reminder.html`](docs/emails/timesheet-approval-reminder.html), subject `Reminder: Timesheets Awaiting Your Approval`. Template data: `recipientFirstName`, `recipientHandle`, `timesheetsUrl`. Reminders return 503 while empty. |
| `SENDGRID_TIMESHEET_SUBMISSION_REMINDER_TEMPLATE_ID` | SendGrid template ID for the reminder administrators send members about timesheets they have not submitted for a work period. Template: [`docs/emails/timesheet-submission-reminder.html`](docs/emails/timesheet-submission-reminder.html), subject `Reminder: Timesheets Pending Submission`. Template data: `recipientFirstName`, `recipientHandle`, `engagementTitle`, `fromDate`, `toDate`, `workPeriod` (`DD-MM-YYYY - DD-MM-YYYY`), `timesheetUrl`. Sent to the member's Topcoder email and, when the assignment's Candidate Wipro ID is an email address, to that too. Reminders return 503 while empty. |
| `SENDGRID_ENGAGEMENT_LEAD_SUBMITTED_TEMPLATE_ID` | SendGrid template ID for telling the Flexi Talent Managers a new engagement lead was submitted. Template data: `handle`, `leadId`, `leadUrl`, `leadType`, `accountName`, `roleTitle`. Disabled while empty. |
| `SENDGRID_ENGAGEMENT_LEAD_SUBMISSION_CONFIRMATION_TEMPLATE_ID` | SendGrid template ID for confirming to the intake form's submitter, at their work email, that the lead was received ([`docs/emails/engagement-lead-submission-confirmation.html`](docs/emails/engagement-lead-submission-confirmation.html)). Template data: `leadId`, `leadName` (role title, or `Lead <id>` without one), `accountName`. Disabled while empty. |
| `RECAPTCHA_SECRET` | Google reCAPTCHA v3 secret for the public intake endpoints (`POST /engagement-leads/intake` and `/intake/wipro-direct`). When set, each request needs a valid `recaptchaToken` for the action platform-ui uses (`engagement_lead_intake` / `engagement_lead_intake_wipro_direct`). Verification is off while empty. |
| `RECAPTCHA_MIN_SCORE` | Lowest reCAPTCHA v3 score accepted, 0-1. Defaults to `0.5`. Applies only when Google returns a score (v3 keys; v2 invisible keys return no score or action). |
| `RECAPTCHA_ALLOWED_HOSTNAMES` | Comma-separated hostnames a reCAPTCHA token may come from (for example `engagements.topcoder.com`). Any hostname is accepted while empty. Set it in deployed environments, because it is the main check for a v2 key. |
| `FLEXI_TALENT_MANAGER_ROLE_NAME` | Identity role whose members receive the lead submitted email and the managers' timesheet auto-approved email. Defaults to `Flexi Talent Manager`. |
| `WORK_APP_BASE_URL` | Optional work app base URL used for the lead link in that email; derived from `TOPCODER_API_URL_BASE` (`https://work.<domain>`) when empty. |

## Authentication

This API uses JWT authentication for user requests and supports M2M tokens for service-to-service access. Provide a Bearer token with the required scopes for protected endpoints.

## Security & Authorization

The API supports both user JWTs and machine-to-machine (M2M) tokens. User tokens are evaluated for roles and scopes, while M2M tokens rely on scopes. Administrators, Topcoder Project Managers, Topcoder Task Managers, and Topcoder Talent Managers have elevated privileges for management operations.

| Scope | Description | Endpoints |
| --- | --- | --- |
| `read:engagements` | View engagement listings and details | `GET /engagements`, `GET /engagements/:id`, `GET /engagements/active` |
| `write:engagements` | Create and update engagements | `POST /engagements`, `PUT /engagements/:id` |
| `manage:engagements` | Full engagement management including deletion | `DELETE /engagements/:id` |
| `read:applications` | View applications | `GET /applications`, `GET /applications/:id`, `GET /engagements/:id/applications` |
| `write:applications` | Submit and update applications | `POST /engagements/:id/applications`, `PATCH /applications/:id/status`, `PATCH /applications/:id/approve` |

## M2M Token Configuration

M2M access uses Auth0 client credentials. Ensure the client is configured with the required scopes for the endpoints it calls. Tokens are validated by `tc-core-library-js` before being processed by the service.

## Role-Based Access

- Administrators, Topcoder Project Managers, Topcoder Task Managers, and Topcoder Talent Managers can bypass scope checks for most management operations.
- Regular members can view public engagements and manage their own applications.
- Assigned members can view the details of their own private engagements.
- Project Managers can view and update application statuses for engagements they created, while Task Managers and Talent Managers can do so across engagements.
- Talent Managers are server-scoped to engagements from projects where they are members when listing engagements.
- Flexi Talent read endpoints are stricter for human tokens: only Administrators and Talent Managers are allowed. M2M callers must include `read:engagements`.

## Response Notes

### Public skill filtering and display names

The public opportunities list accepts standardized skill UUIDs, human-readable
skill names, or a mixture of both:

```http
GET /v6/engagements/engagements?requiredSkills=React,11111111-1111-4111-8111-111111111111&page=1&perPage=20
```

- Supply `requiredSkills` as a comma-separated value or repeated query
  parameter. Up to 20 values are accepted; larger requests receive HTTP 400.
- Values use OR semantics. UUIDs are applied directly. Names must equal a
  standardized skill name after trimming and case normalization; partial and
  fuzzy suggestions are never accepted as filters.
- Name resolution uses server-side M2M credentials and does not require or
  forward a member token. The exact-name request is batched; bounded
  case-insensitive fallback lookups are used only for names not returned by the
  case-sensitive standardized-skills list seam.
- Unknown names and dependency/authentication failures fail closed. An
  all-name request with no resolved IDs returns an empty page without querying
  engagements; in a mixed request, valid UUIDs/resolved names still participate
  in the OR filter.
- Public list, active-list, and detail rows keep `requiredSkills` as the
  backward-compatible ID array and add `skills: [{ "id", "name" }]`. Display
  hydration is batched across a page and is non-fatal; a missing display name
  falls back to its ID. Protected/private response behavior is unchanged.
- Free-text `search` uses OR semantics across title, description, and an exact
  standardized skill name. Role, status, location, and explicit
  `requiredSkills` facets remain independent AND filters.

### Current-user application filter

`GET /engagements?includePrivate=true` includes private engagements for
Administrators, Talent Managers (including Topcoder Talent Managers), and M2M
callers. For other callers, including Project Managers, Task Managers, ordinary
members, and anonymous visitors, the flag is silently ignored and the API returns
HTTP 200 with the normal public engagement list. Pagination and other filters
are preserved, and protected fields and assignments remain excluded.
Explicit `status=ON_HOLD` requests still require private-read access.

The public opportunity list supports an optional current-user filter:

```http
GET /v6/engagements/engagements?appliedByMe=true&page=1&perPage=20
Authorization: Bearer <member JWT>
```

- `appliedByMe=true` requires an authenticated human-user JWT with a user id and
  returns only engagements having an application from that user. Each row adds
  that member's `applicationStatus` without exposing application contact or
  profile data. Anonymous requests receive HTTP 401 and M2M tokens receive
  HTTP 403.
- `appliedByMe=false`, or omitting the parameter, applies no current-user
  filter. Authentication remains optional and the existing public-list privacy,
  status, search, sorting, and pagination behavior is unchanged.
- `includePrivate=true&appliedByMe=true` retains member-scoped access to the
  authenticated member's own private engagements and assignments, including
  `ON_HOLD` engagements. The public fallback does not change this access.
- The response contract remains the normal engagement list shape:

```json
{
  "data": [
    {
      "id": "engagement-id",
      "title": "Frontend developer",
      "applicationStatus": "ACCEPTED",
      "applicationsCount": 3,
      "project": { "id": "project-id", "name": "Example project" },
      "projectName": "Example project"
    }
  ],
  "meta": {
    "page": 1,
    "perPage": 20,
    "totalCount": 1,
    "totalPages": 1
  }
}
```

The existing authenticated `GET /v6/engagements/applications` endpoint remains
the companion route for retrieving the current user's paginated application
records. The engagement-list filter performs its relation check in the same
database query and does not expose another member's application details.

Anonymous and ordinary-member responses from `GET /engagements`,
`GET /engagements/active`, and public `GET /engagements/:id` reads are produced
from an explicit public allow-list. They never include `account`, `smu`, `spoc`,
`receivedDateFromAccount`, `createdByEmail`, or assignment details. Privileged
`includePrivate=true` listings, authorized manager/M2M detail reads, assigned
members reading their own private engagement, and `GET /engagements/my-assignments`
retain the protected fields needed by those workflows.

- `GET /engagements`, `GET /engagements/active`, and `GET /engagements/my-assignments` include project metadata on each engagement record:
  - `projectName` (if available)
  - `project` object with `id` and optional `name`
- `PUT /engagements/:id` rejects project reassignment when the engagement's current project already has a `billingAccountId`.
- Flexi Talent endpoints exclude engagements and member assignment rows whose `projectId` is configured in `FLEXI_TALENT_IGNORED_PROJECT_IDS`.
- Flexi Talent list endpoints return pagination at the top level of the response body instead of the legacy nested `meta` shape:

```json
{
  "data": [],
  "page": 1,
  "perPage": 20,
  "total": 0,
  "totalPages": 0
}
```

## Flexi Talent Read Endpoints

All Flexi Talent routes live under `/engagements/flexi-talent`, require bearer authentication, and use `read:engagements` for M2M callers. Human callers must be Administrators or Talent Managers.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/engagements/flexi-talent/engagements/summary` | Engagement bucket counts: total (`ACTIVE`/`CLOSED`), active (`ACTIVE`), closed (`CLOSED`). |
| `GET` | `/engagements/flexi-talent/engagements` | Flat-paginated engagement list with bucket, title/project-name search, and current assigned-member counts. |
| `GET` | `/engagements/flexi-talent/engagements/:engagementId` | Engagement detail with project name, skill names, and all assignment rows. |
| `GET` | `/engagements/flexi-talent/members/summary` | Unique member counts from `ASSIGNED` and `COMPLETED` assignments on `ACTIVE`/`CLOSED` engagements. |
| `GET` | `/engagements/flexi-talent/members` | Flat-paginated `ASSIGNED`/`COMPLETED` member list grouped by `memberId`, with primary assignment context. |
| `GET` | `/engagements/flexi-talent/members/:memberId` | Member right-rail detail restricted to qualifying `ASSIGNED`/`COMPLETED` assignments. |
| `GET` | `/engagements/flexi-talent/members/:memberId/history` | Full unpaginated `ASSIGNED`/`COMPLETED` assignment history with current rows first. |

## Assignment acceptance dates

Assignments record `acceptedAt` on the first offer acceptance or administrative
transition to `ASSIGNED`. Later edits, completion, termination, and rejection do
not overwrite it. The Active Members dashboard uses this timestamp so activity
stays in its original UTC month. Run the
`20261019000000_record_assignment_acceptance` migration before deploying this
version. Existing assignments retain null because their true acceptance dates
cannot be recovered from `createdAt` or the mutable `updatedAt`; their application
and payment activity can still appear in reporting.

## Shared authentication and bus client (v6 refresh)

This branch uses `tc-core-library-js` **4.0.0-rc.1**. Use its named
`createJwtVerifier` / `createJwtAuthenticator`, `createM2MClient`, and
`createBusApiClient` exports for shared authentication and bus API publishing.
Service-specific roles, scopes, sessions and ownership checks remain in this service.
The former bus wrapper dependency and local JWT cryptography must not be reintroduced.

RSA verification requires an exact configured issuer and audience (`JWT_AUDIENCE`
for client tokens, `AUTH0_AUDIENCE` for machine/API tokens, or this service's explicit
issuer-policy settings). HMAC secrets must be at least 32 bytes; no default secret
is supplied. Expiry is enforced. Machine identity comes from the shared verifier,
not the presence of scopes. Supply real development credentials through the service's
existing environment configuration before deployment.

Bus publishers use `createBusApiClient(config).postEvent(event)` with the existing
event envelope and optional key. Configure `BUSAPI_URL` for v6 and the existing
OAuth credentials/token provider. The client uses bounded HTTPS requests and does
not retry POSTs automatically. Application retry/outbox behavior remains local.

See the [core migration guide](https://github.com/topcoder-platform/tc-core-library-js/blob/v4.0.0-rc.1/MIGRATION.md)
for the API mapping, compatibility requirements, and rollout scope.

## Alpine Node runtime packages

Container stages that install Node through APK constrain `nodejs-current` to the
major version in `NODE_VERSION`, rather than an exact Alpine package revision.
Alpine replaces older patch packages in its repositories; the compatible pin
allows current security patches while a build-time check rejects a different
Node major. The runtime keeps Alpine's dynamically linked Node and system
libraries. Existing non-root users and application entrypoints are preserved.
Build stages using a versioned official Node image retain their configured
version, and pnpm build arguments are explicitly declared in the consuming stage.

## Production technical and security runbook

[Service overview and runbook contents](docs/runbook-01-service-overview.md)
