# Adport Cloud local development

## Prerequisites

- Node.js 22.13 or newer
- pnpm
- Docker Desktop or another Docker-compatible runtime
- Supabase CLI 2.114 or newer

## Start the development stack

```sh
corepack enable
pnpm install --frozen-lockfile
supabase start
```

On a new, disposable local database, `supabase start` initializes the local stack using the repository migrations. Existing local databases may contain accounts, test data or other work. A Git worktree does not necessarily create a separate Supabase project (the project ID and ports are configured in `supabase/config.toml`).

> **Destructive operation:** Only if you intentionally want to recreate a disposable local database, run `supabase db reset` from this repository after confirming the target and backing up any data you need. This removes local data and reapplies migrations and seeds. Do not run it against production or a shared local development database. For an existing stack, review migration state first and apply pending migrations without resetting data.

The repository uses ports in the `553xx` range so it does not collide with the default Supabase ports. Copy `apps/cloud/.env.example` to `apps/cloud/.env.local`, then obtain the local publishable and secret keys from `supabase status`. Never commit `.env.local`.

Generate independent random development values:

```sh
openssl rand -base64 32
openssl rand -base64 32
```

Use one for `ADPORT_CLOUD_ENCRYPTION_KEY` and the other for `ADPORT_API_KEY_PEPPER`.

Hosted provider authorization is configured separately from the local CLI and MCP installation. For OAuth connections, the app never asks a tenant for application secrets: each provider block in `.env.example` (for example `GOOGLE_ADS_*`, `META_*`, `TIKTOK_*`, `MICROSOFT_ADS_*`, `REDDIT_*`, `APPLE_ADS_*`) holds the operator-owned application configuration, and the matching Connections card stays disabled ("Awaiting app approval") until that block is fully set. Apple's block requires an approved service-provider registration; its ES256 private key stays server-side while tenant refresh tokens are encrypted per organization. Leaving every provider block empty is fine for builds and non-provider tests. See the [hosted onboarding guide](../providers/cloud-onboarding.md) for provider-specific OAuth and manual credential requirements, and rollout controls.

## Run

```sh
pnpm --filter @adport/cloud dev
```

The app root `/` is the sign-in screen (signed-in users are redirected to `/dashboard`); there is no marketing landing page in the cloud app. The marketing site lives on adport.dev. The dashboard is a sidebar shell with Overview, Connections, Accounts, Reports, Approvals, Audit log, Policies, Team, and Agent access.

### Google and GitHub sign-in

The sign-in screen supports email/password plus Google and GitHub through Supabase Auth. Social sign-ins use the same `/auth/callback` PKCE exchange as email signup. Once Auth confirms the email, a self-serve user receives an organization with a default project and owner membership. Users with an invitation can accept it to join their team.

To enable either provider, create its OAuth application and configure it under **Supabase Dashboard → Authentication → Sign In / Providers**. Use the Supabase project callback shown on that page (`https://<project-ref>.supabase.co/auth/v1/callback`) as the authorized callback URL in Google or GitHub. In Supabase's redirect allow list, include the Adport application callback for each deployed environment, for example:

- `http://localhost:3000/auth/callback`
- `https://app.adport.dev/auth/callback`

The Google and GitHub client secrets belong in Supabase Auth, not in the Adport repository or Vercel environment. Google only needs the basic identity scopes supplied by Supabase; it does not reuse the separate Google Ads OAuth application.

Hosted authorization callbacks are `${ADPORT_CLOUD_BASE_URL}/api/oauth/<provider>/callback` for the configured provider; the shared start route is `/api/oauth/<provider>/start`. If another process owns port 3000, set `ADPORT_CLOUD_BASE_URL` to the actual port and register the same redirect in each development provider app.

For a production-mode local check:

```sh
pnpm --filter @adport/cloud build:standalone
PORT=3100 HOSTNAME=127.0.0.1 node --env-file=apps/cloud/.env.local apps/cloud/.next/standalone/apps/cloud/server.js
```

## Verification

```sh
pnpm --filter @adport/cloud typecheck
pnpm --filter @adport/cloud test
pnpm test:cloud-integration
supabase db advisors --local --type security --level info
supabase db advisors --local --type performance --level warn
```

The ordinary test run does not opt in to database tests just because a local environment file exists. From a clean checkout, `pnpm test:cloud-integration` uses a unique local Supabase project, unoccupied ports, dedicated fixture databases and a production-mode HTTP server. It prefers port ranges below the usual ephemeral TCP range and, if startup fails, cleans up its own partial stack before retrying once on a different available range. It runs the opt-in database and HTTP suites serially, then removes only that test project. This is also run in CI. Do not point tests at a shared local or deployed database.

The database suite verifies:

- Auth-triggered personal tenants and RLS isolation;
- encrypted provider credentials with no plaintext in Postgres;
- hosted OAuth broker consent URLs, PKCE where supported, and application-identity injection for every OAuth provider;
- browser-safe provider error mapping (no echoed tokens or CLI instructions);
- API-key digest authentication and revocation;
- durable preview/apply pending operations and audit events;
- tenant member and safety-setting transactions;
- last-owner protection; and
- scheduled retention deletion.

## Local service URLs

- Cloud app: `http://localhost:3000`
- Supabase API: `http://127.0.0.1:55321`
- Postgres: `postgresql://postgres:postgres@127.0.0.1:55322/postgres`
- Studio: `http://127.0.0.1:55323`
- Local mail viewer: `http://127.0.0.1:55324`

## Secret-handling rules

- Never expose `SUPABASE_SECRET_KEY`, the database URL, provider credentials, OAuth client/app secrets, developer tokens, encryption keys, or API-key peppers through `NEXT_PUBLIC_*`.
- Application identity (client/app id, secret, developer token, user agent) stays in server env; only the tenant grant is written to the encrypted vault, and the runtime injects the application identity when building provider clients.
- Never log request bodies for connection, OAuth, API-key creation, or MCP bearer authentication routes.
- OAuth-capable MCP clients connect directly to `/mcp`; Adport publishes protected-resource and authorization-server metadata, requires S256 PKCE and workspace consent, and rotates refresh tokens. Manual API keys are shown once for REST and legacy clients. Provider credentials are accepted server-side, encrypted, and never returned.
- Use the local stack only with test advertising credentials. Production credentials belong in the deployed secret/KMS and database environment.
