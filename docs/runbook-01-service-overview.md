# engagements-api-v6 — Service overview

Manages contract work opportunities, applications, assignments, feedback and timesheet approval. Visibility depends on both opportunity state and caller relationship.

CircleCI promotes an image digest to ECS. The production manifest identifies the service, task family and container-to-image mapping.

Reviewed against [`develop@b22b3f40`](https://github.com/topcoder-platform/engagements-api-v6/tree/b22b3f403108627a480bb4df83c14052dd87c563) and [`master@7d55e25f`](https://github.com/topcoder-platform/engagements-api-v6/tree/7d55e25f1de1985971e0bc708bbb28934d0a13f2) on 10 December 2026. The release job identifies the artifact deployed for a particular run.

## Runbook

- [Architecture diagram](runbook-02-architecture.md)
- [Service flow](runbook-03-service-flow.md)
- [Data flow and classification](runbook-04-data-classification.md)
- [API and Swagger reference](runbook-05-api-reference.md)
- [Authentication and authorization](runbook-06-authentication-authorization.md)
- [Secrets and certificate management](runbook-07-secrets-certificates.md)
- [Logging and monitoring](runbook-08-logging-monitoring.md)
- [L1 troubleshooting guide](runbook-09-l1-troubleshooting.md)
- [Deployment and rollback](runbook-10-deployment-rollback.md)
- [Backup, recovery and disaster recovery](runbook-11-backup-recovery-dr.md)
- [Vulnerability and patch management](runbook-12-vulnerability-patch-management.md)
- [Known risks and security exceptions](runbook-13-risks-exceptions.md)

## References and evidence

- [README.md](../README.md) · [.nvmrc](../.nvmrc)
- [Production workflow](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/.circleci/config.yml) · [Production target selection](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod.json) · [Production deployment job](https://app.circleci.com/workflow/6de9ef87-c4aa-4815-b665-fffde0d0e2ba/job/357a5103-6755-481b-bbcf-80cca13d0fcb) · [Merged production PR](https://github.com/topcoder-platform/engagements-api-v6/pull/153)
