# engagements-api-v6 — Service flow

## Processing sequence

1. Apply the caller's project or engagement permissions to the selected record before changing an application or assignment.
2. Persist the state transition and dispatch the configured notification. Timesheet submission and approval have a separate audit and reminder lifecycle.

## Failure at the boundary

A visible opening does not imply access to its applicants. For a missing result, check privacy state and project membership before investigating query failures.

Correlate application or assignment transitions with audit times and Bus notifications. For timesheets, check approval state and recipient eligibility separately.

## References and evidence

- [docs/ASSIGNMENT_STATUS_FLOW.md](../docs/ASSIGNMENT_STATUS_FLOW.md) · [src/applications/applications.service.ts](../src/applications/applications.service.ts) · [docs/TIMESHEET_WORKFLOW.md](../docs/TIMESHEET_WORKFLOW.md)
- [L1 troubleshooting guide](runbook-09-l1-troubleshooting.md)
