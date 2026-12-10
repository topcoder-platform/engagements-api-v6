# engagements-api-v6 — Architecture diagram

Manages contract work opportunities, applications, assignments, feedback and timesheet approval. Visibility depends on both opportunity state and caller relationship.

```mermaid
flowchart LR
    inputNode["Members and engagement managers"] -->|"HTTPS"| serviceNode["engagements-api-v6 on ECS"]
    serviceNode -->|"store applications and assignments"| dep0["PostgreSQL"]
    serviceNode -.->|"request notifications"| dep1["Bus API"]
```

CircleCI promotes an image digest to ECS. The production manifest identifies the service, task family and container-to-image mapping.

## References and evidence

- [docs/ASSIGNMENT_STATUS_FLOW.md](../docs/ASSIGNMENT_STATUS_FLOW.md) · [src/applications/applications.service.ts](../src/applications/applications.service.ts) · [docs/TIMESHEET_WORKFLOW.md](../docs/TIMESHEET_WORKFLOW.md)
- [Production target selection](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod.json)
- [Restricted infrastructure evidence](https://github.com/topcoder-platform/v6-services-iac/blob/dee28e8a34b08f5c049c863f49560f96f01b7ae7/services/engagements-api-v6/deploy/prod-baseline.json)
