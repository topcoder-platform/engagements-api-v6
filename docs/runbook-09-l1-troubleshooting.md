# engagements-api-v6 — L1 troubleshooting guide

## Initial triage

1. Record the UTC onset, affected operation, observed status and scope of impact. Identify the last successful request or event without collecting its payload.
2. Compare desired and running ECS task counts, deployment events and the latest task probe for `/v6/engagements/health`. Determine whether the first failure coincided with a new task revision.
3. Correlate application or assignment transitions with audit times and Bus notifications. For timesheets, check approval state and recipient eligibility separately.

## Application or timesheet missing from a manager view

A visible opening does not imply access to its applicants. For a missing result, check privacy state and project membership before investigating query failures.

If the affected state remains ambiguous, escalate to the service on-call with the revision, time window, correlation reference and dependency observations. Route suspected disclosure or incorrect authorization to Security through the restricted incident channel. Leave write retries, replay and rollback with the incident owner.

## Read-only ECS triage

With the production account and region selected, obtain the cluster and service from the linked target. This query returns rollout counts without fetching task environment values.

```bash
aws ecs describe-services --cluster "$ECS_CLUSTER" --services "$ECS_SERVICE" \
  --query 'services[].{desired:desiredCount,running:runningCount,pending:pendingCount,deployments:deployments[].[status,rolloutState,runningCount,desiredCount]}'
```

A healthy primary deployment with continuing business failures directs the investigation to the request or consumer path. Repeated task starts or a failed rollout directs it to the service events, stopped reason and application log stream.

## References and evidence

- [Production task probe](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod-healthcheck.json)
- [docs/ASSIGNMENT_STATUS_FLOW.md](../docs/ASSIGNMENT_STATUS_FLOW.md) · [src/applications/applications.service.ts](../src/applications/applications.service.ts) · [docs/TIMESHEET_WORKFLOW.md](../docs/TIMESHEET_WORKFLOW.md)
- [Logging and monitoring](runbook-08-logging-monitoring.md)
- [Deployment and rollback](runbook-10-deployment-rollback.md)
- [Production target selection](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod.json)
