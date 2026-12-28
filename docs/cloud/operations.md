# Cloud operations and release checks

## Read-only health dashboard

Run these commands from the linked Adport checkout. Verify the active cloud deployment and team before reading its logs. Deployment-specific queries worked when a project-level query returned no records. Keep raw logs out of artifacts.

```sh
vercel inspect https://app.adport.dev --scope "$TEAM"
vercel logs "$DEPLOYMENT_ID" --scope "$TEAM" --since 2h --json --limit 1000 | node scripts/cloud/operations.mjs
supabase db query --remote --read-only --file scripts/cloud/operations.sql
```

The local dashboard groups request timings and bounded failure labels. It exits 1 for an alert or insufficient evidence and 2 for malformed input. A deployment log sample can be truncated. Record sample size, window and deployment with results. An unobserved cron is unknown. Check the scheduler separately if the sample excludes hourly work. A 401 may be an OAuth challenge. Investigate repeated failures after authentication separately.

Initial investigation thresholds are 5% failures or p95 above 10 seconds in at least 20 observations, any pool timeout or HTTP 5xx, pending delivery failures or retries, monitoring over 243 seconds, and a last observed run older than 90 minutes. Inspect due work, lease expiry, provider rate limits and plan eligibility before retrying. Compare snapshots over time. Lock waits are a point-in-time observation, distinct from pool queue delay. Audit activity counts organizations with audit events and misses read-only users.

Use the [independent hosted checker](../maintainers/connectors/README.md#check-hosted-mcp-independently) for account failures. Check the project name before reconnecting. Use the provider's supported manager or shared-login flow only after confirming the identity and account scope. Never propagate a credential across projects by copying its database row.

## Cost allocation

Pipe a JSON object with one period and currency into `node scripts/cloud/unit-costs.mjs`. Use invoice totals and matching usage for that period. The total-spend ratios are separate views of the same spend. Do not add them. Supply allocated costs for the remaining ratios and label those results as estimates. Omit unverified inputs. Missing values and zero denominators produce null.

| Spend | Matching volume |
| --- | --- |
| totalSpend | activeOrganizations, enabledAdAccounts |
| mcpSpend | mcpRequests |
| reportSpend | reports |
| providerSpend | providerRequests, run once per provider |
| storageSpend | gibMonths |
| processingSpend | processedAssets |

A log sample cannot establish total requests. Use time-weighted stored bytes for GiB-months. Report deliveries may include multiple recipients per report.

## Isolated capacity and recovery

From a clean checkout with no environment files, run `pnpm test:cloud-integration --capacity --restore-drill`. This creates a uniquely named local stack on separate ports. Never point the runner at a linked or shared database. It builds the cloud server, runs integration tests, then uses ten synthetic projects, mocked provider reads and actual policy previews. Discovery uses loopback HTTP with a restricted reporting catalog. Dashboard reads exercise the account repository. Report and preview timings exclude HTTP. Each load level is one burst. Latency includes a small database round trip. The query time includes both queuing and execution. Repeat sustained runs at a representative workload before changing pool limits. The production pooler, internet latency and real provider quotas are outside this test.

Release gates are zero unexpected failures, no double claims or email deliveries, no overdue fixture work, and valid restored records. Do not promote changes if any gate fails. Investigate schema or key mismatches in isolation. The drill restores selected data to a second database and verifies tenant binding, credential decryption, the enabled account, unconsumed preview, linked audit event and billing agreement. It rejects cross-project decryption. It does not recreate auth sessions, object storage, roles, policies or a whole production instance.

Proposed recovery objectives are at most 24 hours of data loss and four hours to restore service. Confirm backup retention and a tested recovery point before accepting those targets. During an incident, suspend writes and deliveries, restore into a separate restricted environment, apply matching migrations and permissions, retrieve the matching key versions through the authorized secret store, verify tenant isolation and compare counts. Invalidate stale approvals and reconcile provider operations and email deduplication before resuming. Record actual recovery time and the newest verified transaction. Obtain operator approval for cutover and retain the prior environment for rollback.
