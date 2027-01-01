# Adport Cloud local development

Run the dashboard, a local Supabase and the integration tests on your machine. The default setup needs no ad platform credentials.

## Before you start

- Node.js 22.19 or newer
- pnpm
- Docker Desktop or another Docker-compatible runtime
- Supabase CLI 2.114 or newer

## Set it up

1. **Install and start Supabase:**

   ```sh
   corepack enable
   pnpm install --frozen-lockfile
   pnpm build:oss
   supabase start
   ```

   On a new local database, this runs all migrations. The ports are in the `553xx` range, so they do not collide with Supabase's defaults.

2. **Create the environment file.** Copy `apps/cloud/.env.example` to `apps/cloud/.env.local`. Fill in the publishable and secret keys from `supabase status`. Never commit `.env.local`.

3. **Generate three random values.** Use one each for `ADPORT_CLOUD_ENCRYPTION_KEY`, `ADPORT_API_KEY_PEPPER` and `ADPORT_MCP_OAUTH_SIGNING_KEY`:

   ```sh
   openssl rand -base64 32
   openssl rand -base64 32
   openssl rand -base64 32
   ```

4. **Start the app** at `http://localhost:3000`:

   ```sh
   pnpm --filter @adport/cloud dev
   ```

The start page is the sign-in screen. After signing in, you see the dashboard. The marketing website is a separate project.

> [!CAUTION]
> `supabase db reset` deletes all local data and runs the migrations and seeds again. Only use it on a local database you want to throw away. A Git worktree can share its Supabase project with other checkouts, because the project ID and ports come from `supabase/config.toml`. For an existing database, check the migration state and apply only what is pending.

### Local addresses

| Service | Address |
| --- | --- |
| Dashboard | `http://localhost:3000` |
| Supabase API | `http://127.0.0.1:55321` |
| Postgres | `postgresql://postgres:postgres@127.0.0.1:55322/postgres` |
| Studio | `http://127.0.0.1:55323` |
| Mail viewer | `http://127.0.0.1:55324` |

## Connect ad platforms

Platform sign-in is configured separately from the command line. You can leave it empty for builds and for tests that do not need a platform.

- **Who owns the app:** the operator. The dashboard never asks a customer for application secrets.
- **Where it goes:** each platform has a block in `.env.example`, for example `GOOGLE_ADS_*`, `META_*`, `TIKTOK_*`, `MICROSOFT_ADS_*`, `REDDIT_*` or `APPLE_ADS_*`. Its card stays disabled ("Awaiting app approval") until the block is complete.
- **Apple Ads** needs an approved service-provider registration. Its ES256 private key stays on the server.
- **Callback:** `${ADPORT_CLOUD_BASE_URL}/api/oauth/<provider>/callback`. The sign-in starts at `/api/oauth/<provider>/start`.

If another process uses port 3000, set `ADPORT_CLOUD_BASE_URL` to the real port and register the same callback in each development app. See [Set up platform sign-in](../providers/cloud-onboarding.md) for every platform.

## Google, Microsoft and GitHub sign-in

The sign-in screen supports email and password, and Google, Microsoft and GitHub through Supabase Auth.

1. **Create an OAuth application** at Google, Microsoft or GitHub.
2. **Enter it** under **Supabase Dashboard → Authentication → Sign In / Providers**.
3. **Set the callback** at Google, Microsoft or GitHub to the address on that page: `https://<project-ref>.supabase.co/auth/v1/callback`.
4. **Allow the app's own callback** in Supabase's redirect list, for each environment: `http://localhost:3000/auth/callback` and `https://app.adport.dev/auth/callback`.

The client secrets belong in Supabase Auth, not in this repository or in Vercel. Google only needs the basic identity scopes. This is not the Google Ads application.

For Microsoft, register a Web app in Entra for organizational and personal Microsoft accounts. Follow the [Supabase Azure guide](https://supabase.com/docs/guides/auth/social-login/auth-azure) to include the optional `xms_edov` and `email` claims and configure the Azure provider with the common tenant. Adport requests the email scope alongside OpenID. Rotate the secret in Supabase before its Entra expiration. This sign-in option works independently of organization SAML setup.

After the email is confirmed, a new user gets an organization with a default project and is its owner. A user with an invitation can join that team.

## Test it

```sh
pnpm --filter @adport/cloud typecheck
pnpm --filter @adport/cloud test
pnpm test:cloud-integration
supabase db advisors --local --type security --level info
supabase db advisors --local --type performance --level warn
```

The normal test run skips database tests, even if you have a local environment file. `pnpm test:cloud-integration` runs them:

1. It starts its own Supabase project on free ports, with its own test databases and a production-mode server. If that fails, it cleans up and tries once more on other ports.
2. It runs the database and HTTP suites one after another.
3. It removes only that test project.

CI runs the same command.

> [!WARNING]
> Do not point the tests at a shared or deployed database.

### Exercise the project brief in a browser

Run `pnpm test:cloud-integration --brief-browser` with `ADPORT_PLAYWRIGHT_PATH` pointing to a local Playwright package with its browsers installed. Use `ADPORT_BROWSER=webkit` for WebKit, `ADPORT_BROWSER=both` for both engines or leave it unset for Chromium. An optional `ADPORT_BROWSER_PATH` selects the executable (Chromium only in the two-engine run). Set `ADPORT_AXE_PATH` to an installed axe-core package for WCAG checks and `ADPORT_QA_DIR` to a private output directory for screenshots.

The browser journey uses a fixture user and account without ad credentials on the runner's loopback stack. It covers keyboard navigation, onboarding, resuming and reviewing a draft, a real local MCP read, a scoped preview, owner grant and revocation, an experiment follow-up and restoring a revision. The database suite uses mock providers to test the write paths.

### What the database tests cover

- Auth-triggered personal tenants and RLS isolation;
- encrypted provider credentials with no plaintext in Postgres;
- hosted OAuth broker consent URLs, PKCE where supported, and application-identity injection for every OAuth provider;
- browser-safe provider error mapping (no echoed tokens or CLI instructions);
- API-key digest authentication and revocation;
- durable preview/apply pending operations and audit events;
- tenant member and safety-setting transactions;
- last-owner protection; and
- scheduled retention deletion.

### Run a production build

```sh
pnpm --filter @adport/cloud build:standalone
PORT=3100 HOSTNAME=127.0.0.1 node --env-file=apps/cloud/.env.local apps/cloud/.next/standalone/apps/cloud/server.js
```

## Handle secrets

- **Never expose secrets to the browser.** `SUPABASE_SECRET_KEY`, the database URL, platform credentials, app secrets, developer tokens, encryption keys and API key peppers must not be in a `NEXT_PUBLIC_*` variable.
- **Keep app credentials on the server.** Only the customer's grant goes into the encrypted vault. The runtime adds the app's identity when it calls a platform.
- **Do not log request bodies** of the connection, OAuth, API key and MCP sign-in routes.
- **Use test credentials** with the local stack. Production credentials belong in the deployed secret store.

MCP clients with OAuth connect to `/mcp`. Adport publishes the resource and authorization server metadata, requires S256 PKCE and consent, and rotates refresh tokens. API keys for REST and older clients are shown once.
