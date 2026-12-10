# engagements-api-v6 — Data flow and classification

## Data in motion

Apply the caller's project or engagement permissions to the selected record before changing an application or assignment. Persist the state transition and dispatch the configured notification. Timesheet submission and approval have a separate audit and reminder lifecycle.

| Boundary | Data or operation | Handling |
| --- | --- | --- |
| Business data | Applications, contact information, assignments, timesheets and manager feedback | Restricted personnel and commercial data. |
| Engagement PostgreSQL | Applications, assignments, timesheet and approval history | Scope reads to the applicant, engagement or project as the operation requires. |
| Notification recipients | Assignment offers, application changes and timesheet notices | Keep employment information within the intended recipient set. |
| Diagnostic record | Time, operation, status and redacted correlation reference | Internal operational data. Restrict access to any identifier that can be joined back to a person. |
| Authentication boundary | Credentials, tokens and signed capabilities used by this workload | Restricted. Keep values out of URLs shared for support, exports and scan evidence. |

## Persistence and disclosure

Human access depends on the route, platform role and project or engagement membership. Machine clients require the operation's scopes. Applicant-facing reads must retain the caller's member filter.

Use the classifications above as engineering handling guidance. The data owner supplies the applicable retention period and deletion schedule for each production store and export.

## References and evidence

- [prisma/schema.prisma](../prisma/schema.prisma) · [docs/ASSIGNMENT_STATUS_FLOW.md](../docs/ASSIGNMENT_STATUS_FLOW.md) · [src/applications/applications.service.ts](../src/applications/applications.service.ts) · [docs/TIMESHEET_WORKFLOW.md](../docs/TIMESHEET_WORKFLOW.md)
- [Architecture diagram](runbook-02-architecture.md)
- [Backup, recovery and disaster recovery](runbook-11-backup-recovery-dr.md)
