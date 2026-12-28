# Deploy the dashboard

Run the open-source Adport dashboard on your own infrastructure, with Docker and your own Supabase. You need no Adport Cloud account or subscription.

The dashboard is the AGPL-3.0 Cloud application. If you only need the command line and a local MCP server, use the [simpler installation without a database](../self-hosting.md).

| You get | You supply |
| --- | --- |
| [Dockerfile](../../apps/cloud/Dockerfile) and [Compose file](../../compose.yml) for the production application | Supabase Auth, Storage and Postgres |
| Database [migrations](../../supabase/migrations) | A domain, TLS and a reverse proxy |
| A command to set the capacity of an organization | Your own apps on the ad platforms, approved for your use |

The Compose file does not start or reset a database.

## Prepare the infrastructure

1. **Provision a separate Supabase instance.** See the [official self-hosting guide](https://supabase.com/docs/guides/self-hosting). Never use Adport Cloud's database, app credentials or platform approvals.
2. **Back up** an existing installation, then preview the pending migrations. With Supabase CLI 3.4:

   ```sh
   supabase db push --remote=<database-url> --dry-run
   ```

3. **Apply the migrations** in order to your own database. Do not reset an existing database or point this command at another installation.
4. **Create a restricted database login** for the application that can assume the role `adport_backend`. The migrations create that role. Use a different login for migrations and administration.
5. **Secure the database.** Keep it private and use TLS.
6. **Configure Supabase Auth** with the site URL and redirects of your domain.
7. **Register your platform apps.** See [platform sign-in](../providers/cloud-onboarding.md) for callbacks and variables.

## Configure and start the application

### 1. Create the configuration

From a clean source checkout, copy the [example](../../apps/cloud/deploy/self-managed.env.example). Git ignores the new file.

```sh
cp apps/cloud/deploy/self-managed.env.example .env.self-managed
chmod 600 .env.self-managed
```

### 2. Generate three secrets

Run each command once and use a different value for each variable. Keep the values in your server's secret store and back them up.

| Variable | Command |
| --- | --- |
| `ADPORT_CLOUD_ENCRYPTION_KEY` | `openssl rand -base64 32` |
| `ADPORT_API_KEY_PEPPER` | `openssl rand -hex 32` |
| `ADPORT_MCP_OAUTH_SIGNING_KEY` | `openssl rand -base64 32` |

### 3. Fill in the other values

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public HTTPS address of your Supabase. The browser and the container must both reach it |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Publishable key of your Supabase |
| `SUPABASE_SECRET_KEY` | Secret key of your Supabase |
| `SUPABASE_DB_URL` | Database address with the restricted login |
| `ADPORT_DB_ROLE` | `adport_backend` |
| `ADPORT_CLOUD_BASE_URL` | Public HTTPS address of your dashboard |
| `ADPORT_DEPLOYMENT_MODE` | `self-managed` |
| `ADPORT_SOURCE_URL` | Source code of exactly the version you run |

Add the credentials of your platform apps with the names from [`apps/cloud/.env.example`](../../apps/cloud/.env.example).

- **Only the two `NEXT_PUBLIC_*` values** are used in the build. If you change one, rebuild, because it is part of the browser code. All other values are read at runtime.
- **Do not add** administrative database credentials, Stripe settings or Adport Cloud billing secrets.
- **`ADPORT_SOURCE_URL`** must include your own changes and the build instructions. Users reach it through the Source link or `/source`. This supports the AGPL duty to offer the source, which is your responsibility as operator.

### 4. Start it

```sh
docker compose --env-file .env.self-managed up --build -d
docker compose --env-file .env.self-managed ps
```

The app listens on localhost, port 3000. Set `ADPORT_HTTP_PORT` to use another port, and send HTTPS traffic to it through your reverse proxy.

## Configure an organization without a managed subscription

A self-managed installation has no checkout, billing reconciliation or Stripe webhook. New organizations keep the safe default limits until you give them capacity. You can do this for organizations you administer.

1. **Sign up** as the first user in your dashboard.
2. **Find the organization-group ID** with the admin tools of your own database.
3. **Set `ADPORT_SELF_MANAGED_ADMIN_DB_URL`** to the administrative connection in your protected environment, not in Compose. It must have the same host, port and database name as the application's connection, with a different login.
4. **Install the dependencies** from the same source checkout:

   ```sh
   corepack enable
   pnpm install --frozen-lockfile
   ```

5. **Preview the change** and check that it is the right organization:

   ```sh
   node --env-file=.env.self-managed apps/cloud/scripts/provision-self-managed.mjs ORGANIZATION_GROUP_UUID
   ```

6. **Apply it** with the same ID:

   ```sh
   node --env-file=.env.self-managed apps/cloud/scripts/provision-self-managed.mjs ORGANIZATION_GROUP_UUID --apply
   ```

The organization now has the Enterprise profile, with unlimited accounts and seats, and the change is in the audit log. Its audit history is kept for 3,650 days instead of 30. Roles, account access, approvals, budget limits and paused creation still apply.

The command refuses hosted mode and organizations linked to billing. It cannot be run through HTTP, the CLI tools, MCP or the browser.

## What you are responsible for

- **Costs:** there is no Adport Cloud charge. You pay for hosting and the platforms.
- **Operation:** support, backups, monitoring, email, Auth settings and platform apps.
- **Approvals:** copying the code does not give you a platform's approval.

Adport's product telemetry is off in this mode. The settings page shows that you operate the installation, instead of a checkout.

## Email alerts and scheduled reports

To enable [alerts and scheduled reports](alerts-and-reports.md), configure Amazon SES and an hourly job. The same job reads spend for [monthly budgets](project-brief.md#follow-monthly-budgets). It also tries again for seven days to email support messages that could not be sent.

Set these server variables:

- `CRON_SECRET`: at least 32 random characters.
- `SES_REGION`, `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY`: the Amazon SES region and an IAM key that is only allowed to use `ses:SendEmail`. The SES account needs production access in that region, or it can only send to verified addresses.
- `EMAIL_FROM`: the sender, for example `Adport <notifications@example.org>`. Verify its domain in the same SES region.

If one of the email values is missing, alerts are checked but no email is sent. The dashboard then shows a notice.

Apply `20261222120000_alerts_and_scheduled_reports.sql`, `20261228173000_report_readings.sql` and `20261228193000_missing_results_of_report_readings.sql` before deploying the code.

Vercel calls `/api/monitoring/run` hourly at minute 5. Elsewhere, call it every hour yourself:

```sh
curl --fail --silent --show-error --max-time 300 \
  --header "Authorization: Bearer ${CRON_SECRET:?}" \
  https://ads.example.org/api/monitoring/run
```

Each run has about five minutes. Unfinished work stays due for the next run. Database claims prevent overlapping jobs from sending the same message twice. A duplicate is still possible if SES accepts a message but the connection drops before Adport receives the confirmation.

The response counts checks, reports and emails. An Adport failure returns HTTP 500. An unavailable platform appears in the counts. Logs identify the platform and failure type without account data.

## Upgrades and operation

1. **Back up** the database, the Storage objects and the encryption and signing keys.
2. **Choose a reviewed commit,** then preview and apply its pending migrations.
3. **Update `ADPORT_SOURCE_URL`** and rebuild the container.

- **Access:** restrict administrators and do not expose the database port. Never run the application as a privileged database owner.
- **Monitoring:** the container's health check shows only that the app responds. Also check the database, Auth, Storage and platform connections.
- **Before launch:** go through the [production checklist](deployment-model.md#production-deployment-checklist).
- **Testing a checkout:** `pnpm test:cloud-integration` creates its own Docker and Supabase project and removes it afterwards. Run it from a clean checkout without customer data.

See [licensing](../licensing.md) for the Apache-2.0 packages and the AGPL application.
