# Adport for Slack · pilot

A project owner or admin can share one project’s totals with one Slack channel.
Each channel can receive one project. Run this pilot only in a workspace where you have permission to share advertising data.

## Configure the app

1. Create a Slack app from [the manifest](manifest.json) at [Your Apps](https://api.slack.com/apps). For a self-hosted deployment, replace both origins with your HTTPS Cloud origin. The app requests only `commands` and `incoming-webhook`. It does not read channel history.
2. Apply the [Slack migration](../../supabase/migrations/20261230001000_slack_reports.sql) after the other Cloud migrations. Deploy the Cloud app with the existing database encryption key and cron secret. Set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET` from Slack’s Basic Information in the server secret store. Leave these unset to hide the feature.
3. On Vercel the cron is included. Elsewhere, send an authenticated GET to `/api/slack/run` every ten minutes from 08:00 through 23:50 UTC with the cron secret as a bearer token. Each run claims up to four installations, once per UTC day. The pilot permits 384 attempts per day. Check failed or interrupted deliveries in Integrations settings. To avoid duplicate posts, a missed delivery is not automatically replayed.
4. Start in the development workspace. For another workspace, enable Slack’s unlisted distribution for a pilot after testing the install and disconnect flows. This manifest is not a Marketplace listing.

## Connect and verify

1. Sign in to Adport, choose a test project with approved data and open **Settings → Integrations → Slack**. Check its connected accounts first. Future account changes also affect this feed.
2. Optionally enter an amount and a three-letter currency. Reports flag spend at or above that amount in the matching currency. This is a report warning, not a live alert or a spending cap.
3. Confirm sharing, choose **Add to Slack** and select a private channel. Anyone in that channel, including guests, can see daily totals and request a report. Verify the workspace and channel shown on return.
4. Try `/adport sample` for a labeled private example without connecting an ad account. It uses a fixed example threshold and never reads project performance. Run `/adport today` or `/adport yesterday`. The reply is visible only to the requester. The default is yesterday. Allow one report per channel per minute. Verify a different channel cannot retrieve the report.
5. Check the scheduled message for spend, conversions and ROAS by currency. Dates use UTC. Partial reports include a warning. Campaign changes require a signed-in review in Adport.
6. **Disconnect Slack** removes the encrypted webhook and schedule from Adport. Also remove the app in Slack to revoke Slack’s authorization when no projects in the workspace use it. Disconnecting does not erase earlier channel messages.

Run `pnpm --filter @adport/cloud exec vitest run test/slack.test.ts` for offline tests. They use fake reports and intercept outgoing requests.
