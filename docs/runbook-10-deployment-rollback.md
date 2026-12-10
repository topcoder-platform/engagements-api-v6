# engagements-api-v6 — Deployment and rollback

## Production promotion

1. Review the code and configuration promoted to master. Record the currently healthy task revision and image digest before promotion. Release approval in CircleCI occurs at approve-prod before deploy-prod.
2. The production workflow builds the candidate and the deployment identity uses repository-bound OIDC. The deployer evaluates the candidate image and promotes the approved digest to ECS.
3. Follow service events to steady state. Compare the running image digest with the approved candidate, verify the task probe and exercise a representative read or worker outcome.

## Rollback decision and verification

If the rollout fails, inspect ECS deployment events and circuit-breaker status. Confirm which revision is actually serving. If operator action is required, the release owner can restore the last healthy compatible task revision through the approved ECS release process. Recheck task health, digest and the affected business operation.

A task rollback changes executable code. Evaluate schema compatibility, secret versions and external side effects before rolling back a release that has already processed writes or events.

## References and evidence

- [Production workflow](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/.circleci/config.yml) · [Production target selection](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod.json) · [Production deployment job](https://app.circleci.com/workflow/6de9ef87-c4aa-4815-b665-fffde0d0e2ba/job/357a5103-6755-481b-bbcf-80cca13d0fcb) · [Merged production PR](https://github.com/topcoder-platform/engagements-api-v6/pull/153)
- [deploy/release.py](../deploy/release.py) · [deploy/MIGRATION.md](../deploy/MIGRATION.md)
- [Production task probe](https://github.com/topcoder-platform/engagements-api-v6/blob/7d55e25f1de1985971e0bc708bbb28934d0a13f2/deploy/prod-healthcheck.json)
