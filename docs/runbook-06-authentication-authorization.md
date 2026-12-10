# engagements-api-v6 — Authentication and authorization

## Trust decision

Human access depends on the route, platform role and project or engagement membership. Machine clients require the operation's scopes. Applicant-facing reads must retain the caller's member filter.

## Verification

For an authorized test identity, compare the requested operation, caller class and target resource with the policy in the linked implementation. Verify an allowed case and the corresponding denial in a controlled environment. Retain the policy revision and outcome. Omit credentials, raw claims and personal identifiers from audit evidence.

## References and evidence

- [src/auth/guards/permissions.guard.ts](../src/auth/guards/permissions.guard.ts) · [src/timesheets/timesheet-access.service.ts](../src/timesheets/timesheet-access.service.ts) · [docs/AUTHENTICATION.md](../docs/AUTHENTICATION.md)
- [src/auth/guards/permissions.guard.spec.ts](../src/auth/guards/permissions.guard.spec.ts) · [src/timesheets/timesheet-access.service.spec.ts](../src/timesheets/timesheet-access.service.spec.ts)
- [Data flow and classification](runbook-04-data-classification.md)
