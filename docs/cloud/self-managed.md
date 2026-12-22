# Self-managed Cloud application

The AGPL-3.0 Cloud application can run on your own infrastructure. This is distinct from the database-free [CLI and stdio MCP installation](../self-hosting.md) and from the commercial Adport Cloud service.

The supplied [Dockerfile](../../apps/cloud/Dockerfile) and [Compose file](../../compose.yml) run the production standalone application. They do not start or reset a database or deploy a reverse proxy. Supply a separately managed Supabase Auth, Storage and Postgres instance.

## Prepare the infrastructure

1. Provision a dedicated Supabase instance (see the [official self-hosting guide](https://supabase.com/docs/guides/self-hosting)) and a domain with TLS. Never use Adport Cloud's database, application credentials, or provider approvals.
2. Apply the repository's ordered [migrations](../../supabase/migrations) to your **own** database. Review migration state and preview pending changes before applying; back up an existing installation. Supabase CLI 3.4 uses `db push --remote=<database-url> --dry-run` for an explicit database URL. Do not reset an existing database or point this at another installation.
3. The migrations establish the `adport_backend` role. Create a dedicated restricted runtime login that can assume this role, separate from the administrative login used for migrations and operator provisioning. Keep the database private, use TLS, and configure Auth's site URL and redirects for your domain.
4. Configure provider applications that you own and that the advertising platform permits your installation to use. Refer to the [hosted onboarding reference](../providers/cloud-onboarding.md) for provider-specific settings and checks.

## Configure and start the application

From a clean source checkout, copy the [configuration example](../../apps/cloud/deploy/self-managed.env.example) as `.env.self-managed` at the repository root (ignored by Git). Supply your own deployment values.

```sh
cp apps/cloud/deploy/self-managed.env.example .env.self-managed
chmod 600 .env.self-managed
```

Generate three independent values for the encryption key, API key pepper and MCP OAuth signing key. Keep them in your server's secret store, backed up securely.

```sh
openssl rand -base64 32
openssl rand -hex 32
openssl rand -base64 32
```

Set `ADPORT_SOURCE_URL` to the corresponding source for **the exact deployed version**, including any modifications and build instructions. Network users can access this via the login/dashboard Source link or `/source`. This supports the AGPL source-offer obligation; operators are responsible for supplying the corresponding source.

Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are build inputs. All database, encryption and provider secrets are runtime-only. Do not put administrative database credentials in the application environment. Do not configure Stripe or Adport Cloud billing secrets.

```sh
docker compose --env-file .env.self-managed up --build -d
docker compose --env-file .env.self-managed ps
```

The app binds to localhost on port 3000 by default. Route HTTPS through your own reverse proxy and change `ADPORT_HTTP_PORT` if needed. Use a public HTTPS Supabase URL reachable from the browser and the container. Changing the public Supabase URL or publishable key requires rebuilding because Next.js embeds them in the browser bundle.

## Configure an organization without a managed subscription

Self-managed mode has no hosted billing checkout, reconciliation or Stripe webhook. New organizations retain the normal safe default until the instance operator explicitly configures capacity; this keeps the existing database constraints and authorization rules shared with Cloud. An operator can grant self-managed capacity for an organization they administer, without any Stripe subscription.

After the initial user signs up, identify the intended organization-group ID using the admin tools for **your separate database**. From the same source checkout install the pinned workspace dependencies. Supply the administrative connection in the operator's protected environment as `ADPORT_SELF_MANAGED_ADMIN_DB_URL`, not in Compose. The administrator and runtime connection URLs must identify the same database host, port and database name (use separate logins).

```sh
corepack enable
pnpm install --frozen-lockfile
# Preview the operator's intended organization.
node --env-file=.env.self-managed apps/cloud/scripts/provision-self-managed.mjs ORGANIZATION_GROUP_UUID
# After verifying the target, apply the same explicit ID.
node --env-file=.env.self-managed apps/cloud/scripts/provision-self-managed.mjs ORGANIZATION_GROUP_UUID --apply
```

This operator-only command records the capacity in the existing plan schema (the unlimited-account/seat Enterprise capacity profile), with an audit entry. It refuses hosted mode and billing-linked organizations. It is not exposed through HTTP, CLI provider tools, MCP or browser actions. The usual project roles, account scopes, pending approvals, budget caps, paused creation and auditing remain in force. Self-managed capacity has no Adport Cloud subscription charge; hosting and provider costs are your responsibility. The dashboard displays an instance-operated settings page rather than commercial checkout.

Adport product telemetry is disabled in this mode. Configure your own support, backups, monitoring, email, Auth settings, and provider applications. Provider approval cannot be obtained by copying service code.

## Email alerts and scheduled reports

To enable [alerts and scheduled reports](alerts-and-reports.md), configure Amazon SES and an hourly job.

Set these server variables:

- `CRON_SECRET`: at least 32 random characters.
- `SES_REGION`, `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY`: the Amazon SES region and an IAM key that is only allowed to use `ses:SendEmail`. The SES account needs production access in that region, or it can only send to verified addresses.
- `EMAIL_FROM`: the sender, for example `Adport <notifications@example.org>`. Verify its domain in the same SES region.

If one of the email values is missing, alerts are checked but no email is sent. The dashboard then shows a notice.

Apply `20261222120000_alerts_and_scheduled_reports.sql` before deploying the code.

Vercel calls `/api/monitoring/run` hourly at minute 5. Elsewhere, call it every hour yourself:

```sh
curl --fail --silent --show-error --max-time 300 \
  --header "Authorization: Bearer ${CRON_SECRET:?}" \
  https://ads.example.org/api/monitoring/run
```

One run takes at most about five minutes. Work that does not fit stays due for the next run. Overlapping or repeated calls do not send an email twice, because due items and emails are claimed in the database. There is one exception: if the connection to SES breaks after SES accepted an email, Adport cannot know and sends it again. The response counts checks, reports and emails. It returns HTTP 500 if Adport itself failed; an unavailable ad platform is only counted. Logs contain the platform and the kind of failure, never account data.

## Upgrades and operation

- Back up the database, Storage objects and encryption/signing materials before upgrades.
- Choose a reviewed source commit, preview and apply its pending migrations to the dedicated instance, update the corresponding-source URL, then rebuild the container.
- Restrict administrator access and review the [production checklist](deployment-model.md). Do not expose the database port or use a privileged database owner for normal runtime calls.
- The container health check confirms that the application responds; operational monitoring should also verify the database, Auth, Storage and provider connectivity.
- To validate a development checkout without existing customer data, run `pnpm test:cloud-integration` from a clean checkout. It creates and cleans up its own Docker/Supabase project.

See [licensing](../licensing.md) for the separate Apache-2.0 packages and AGPL Cloud application.
