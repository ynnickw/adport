# Hosted product analytics

Adport Cloud uses explicit, optional server-side PostHog events to improve setup, returning use, agency adoption, and subscription conversion. The CLI, local MCP, and shared provider packages remain telemetry free. There is no browser PostHog SDK, autocapture, analytics cookie, session recording, or advertising-data export.

## Event contract

`apps/cloud/lib/product-analytics/analytics-events.ts` is the strict event/property allowlist. PostHog names add the `adport_` prefix. Common properties are HMAC-pseudonymous `organization_key` and `project_key`, effective `plan`, project `role`, `environment`, and `schema_version = 1`. `distinct_id` is a separate HMAC of the authenticated user ID. Domain separation prevents a user/project/company sharing an identifier.

| Event suffix | Trigger / allowed event properties |
| --- | --- |
| `analytics_enabled` | Saved opt-in. Re-enabling can repeat it; it is not signup. |
| `dashboard_viewed` | Explicit safe section enum `page`, after opt-in. No URL/query string. |
| `onboarding_progressed` | Saved `step`, `complete`, optional selected `agent`. Navigation is not agent connection. |
| `provider_connection_started` | Created OAuth transaction; `provider`. |
| `provider_connection_verified` | Grant exchanged, discovery verified, selection staged; `provider`. Account selection and enablement are separate. |
| `provider_connection_failed` | Authenticated callback outcome; `provider`, `stage` (`authorization` or `verification`). Invalid/unauthenticated callbacks are excluded. |
| `account_access_changed` | Saved account-access state; `provider`, `enabled`. Repeated saves can repeat the event. |
| `agent_connected` | Successful authorization-code exchange; `agent` family. |
| `tool_completed` | Cloud root registry call succeeded; `category`, `surface`. Nested tool calls are not counted again. Applied writes require the actual `applied` result, and previews require `pending_validation`. |
| `tool_failed` | Rejection/error or partial provider failure; `category`, `surface`, safe `reason`. |
| `organization_created`, `project_created` | Committed creation; no names or invited identities. |
| `plan_limit_reached` | Actual server rejection at an account, editing-seat, alert, scheduled-report or ad-write entitlement gate; `limit_kind`, `recommended_plan`, `surface` (`dashboard`, `mcp`, `api`). A full allowance, ordinary permissions error or tool discovery alone is not a rejection. |
| `paywall_shown` | Contextual upgrade modal mounted, or a billing comparison opened with an upgrade intent; `limit_kind`, `recommended_plan`, `source` (`limit_modal`, `compare_modal`, `billing_page`). Re-renders and interval changes do not count as new impressions. Not a count of MCP error messages. |
| `upgrade_clicked` | An available higher-tier plan action is submitted, or an owner-handoff link or Enterprise contact is selected; `target_plan`, `interval`, `source`, optional `limit_kind`, `action` (`checkout`, `change_plan`, `share`, `contact`). Not a successful copy, checkout or subscription. |
| `checkout_started` | Stripe returned a Checkout URL; `target_plan`, `interval`. |
| `subscription_status_changed` | Signed Stripe webhook committed a changed status; `subscription_status`, `target_plan`. Stripe event ID is HMACed as `$insert_id`. |

No raw user/org/project IDs, emails, names, ad-account IDs, campaign data, spend/revenue, report rows, tool inputs/results, tokens, IP/browser headers, raw URLs, or provider messages are forwarded. Person profile creation and GeoIP enrichment are disabled. No `$identify`, aliases, person properties, or groups are emitted.

## Consent and delivery

The authenticated dashboard/onboarding asks once, with equally available Allow/Decline choices. Privacy preferences stays available in navigation and on onboarding. The choice is stored in `private.product_analytics_preferences`, version 1, not browser storage. Only `adport_backend` can access this table; browser database roles have no grants. Deleting the Auth user cascades the preference.

The same authenticated user's consent covers hosted OAuth MCP/REST activity across their projects. API keys without a user are excluded. Delivery rechecks current consent, effective project membership, and archive status. Withdrawal stops future delivery, including queued events that have not started sending; it does not erase historical events. Consent and delivery can race with an already in-flight request. Handle historical deletion requests through the PostHog project's deletion workflow after computing the HMAC user ID server-side; never expose the salt.

Events run in Next.js `after()` with a two-second ingestion timeout. Delivery is best effort, with safe status-only warnings and no persistent event queue. Analytics failures cannot fail tool calls, checkout, or OAuth. Metrics are observational, not a financial ledger. PostHog receives the server's network request, not forwarded client IP/browser headers.

Billing interactions use the same first-party `/api/analytics` endpoint only after the user's opt-in, with an explicitly authorized project, an enumerated interaction payload, same-origin and rate-limit checks, and a fresh consent check before delivery. No raw paywall copy, account IDs, billing URLs or tool arguments enter the event payload. Dashboard impressions and server rejections are distinct: an MCP denial does not establish that the AI client displayed an upgrade, and client-side comparison prompts need not have a prior server rejection. Compare unique consenting users by `organization_key` and `limit_kind` through `paywall_shown` → `upgrade_clicked` (`action = checkout`) → `checkout_started` → `subscription_status_changed`. Treat those counts as a consented cohort, not as all free users.

## Configuration

Set these server-only variables on the Cloud deployment. Never commit their values.

- `POSTHOG_ENABLED=true`
- `POSTHOG_PROJECT_TOKEN`: write-only project token for the target PostHog project
- `POSTHOG_HOST`: exact ingestion origin, for example `https://us.i.posthog.com`; there is no fallback
- `POSTHOG_ID_SALT`: independent random secret, at least 32 characters; keep stable for cohort continuity
- `POSTHOG_ENVIRONMENT=production`
- `POSTHOG_EXCLUDED_PROJECT_IDS`: optional comma-separated project or company UUIDs for staff/test exclusions. Provider-test and synthetic-reviewer exclusions also apply.

Missing/invalid config fails closed. Vercel previews may emit only `staging`, production deployments only `production`. Do not put production credentials or database access into a preview to test analytics. Use separate staging/local salts; all test events must use a non-production environment.

Before enabling analytics on a deployment, apply the consent migration (`20261031153029_cloud_product_analytics_consent.sql`) through the normal migration workflow and publish a matching privacy policy. Then verify that Decline and withdrawal stop collection, inspect payloads against the allowlist, and set an event-retention period in PostHog that matches the published policy. Do not enable session replay or autocapture to fill missing data.

Rollback: set `POSTHOG_ENABLED=false` and redeploy. Keep consent preferences so a disabled period does not cause users to be prompted again. Changing the salt breaks identity continuity; do not rotate casually or attempt to merge historical identities using raw IDs.

Authoritative API contract: [PostHog capture API](https://posthog.com/docs/api/capture#single-event), [anonymous/profile-free events](https://posthog.com/docs/data/anonymous-vs-identified-events).

## Repeat usage

Successful report events include a boolean `has_rows`. Audit runs and dismissals count as audit activity. A nested recommendation counts once under its actual preview or apply outcome. The briefing page uses the existing consented dashboard event. The local CLI and local MCP collect nothing.

Run `node scripts/analytics/retention.mjs < /path/to/events.json` with an authorized, complete PostHog JSON event export. Keep the export outside Git. Include timestamp, distinct_id, event and properties for production tool outcomes and agent connections. Use a consistent observation window and allow at least seven days of follow-up. Results omit identifiers.

Counts describe observed consented activity, including dashboard report loads. A briefing reads two windows, so compare distinct dates rather than raw calls. Reports without the new flag are excluded. Weeks start Monday UTC. Second-day use means two different UTC dates in the export. A subsequent apply in the same project and recovery in the same user, project, surface and category are directional signals only. They cannot link individual operations. Inactivity covers projects with a recorded authorization in the export and no recent observed success. Missing consent, revoked access or incomplete exports can look like inactivity.
