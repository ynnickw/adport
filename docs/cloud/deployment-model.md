# Compare the options

You can use Adport from your own command line, run the dashboard yourself, or use Adport Cloud. All three have the same tools and the same approval rules.

| | Local command line | Self-hosted dashboard | Adport Cloud |
| --- | --- | --- | --- |
| Best for | One person on their own machine | Teams that run their own infrastructure | Teams that want no setup |
| You run | CLI and local MCP server | Docker app and your own Supabase | Nothing |
| Platform apps | Your own | Your own, with your own approvals | Adport's |
| Credentials | A file on your machine | Encrypted in your database | Encrypted in Adport's database |
| Approvals and history | Local files | Your database | Adport's database |
| MCP connection | stdio | HTTP | HTTP |
| Adport account | Not needed | Not needed | Needed |
| Billing | None | None. You set the capacity | By plan |
| License | Apache-2.0 | AGPL-3.0 | Managed service |
| Start here | [Install the CLI](../self-hosting.md) | [Deploy the dashboard](self-managed.md) | [Create a free account](https://app.adport.dev/login?mode=signup) |

Adport Cloud is in public early access.

## Local command line

- **Credentials** stay in `${ADPORT_HOME:-~/.config/adport}/credentials.json` with file mode `0600`.
- **Requests** go directly from your machine to the ad platform.
- **Pending changes and the audit log** (JSONL files) stay on your machine.
- **Not involved:** an Adport Cloud account, Supabase, a hosted sign-in callback or a remote MCP endpoint.

## Self-hosted dashboard

You build and run the AGPL application [with Docker](self-managed.md) and your own Supabase. Adport's billing and product telemetry are switched off.

You set the capacity of each organization. Permissions, limits and approvals work as in Adport Cloud. You need your own platform apps and approvals.

## Adport Cloud

You sign in to each platform in the browser, and most platforms need no app of your own. A few use a credential that the platform issues, such as an API key. [Platform sign-in](../providers/cloud-onboarding.md) lists the settings behind each connection.

## Access and security

This applies to the self-hosted dashboard and to Adport Cloud.

| Area | How it works |
| --- | --- |
| Sign-up | A confirmed new user gets an organization with a default project. Invited users join the organization that invited them |
| Roles | Owner, admin, member and viewer. Owners and admins invite members, but only owners can make someone an admin. The last owner cannot be removed or demoted |
| MCP access | OAuth 2.1 with dynamic client registration, S256 PKCE and explicit consent. Access tokens last one hour and refresh tokens rotate |
| API keys | Available for REST and older MCP clients. Only a keyed digest and a prefix are stored |
| Tools | An assistant sees only tools that match its read or write permission |
| Secrets | App secrets, encryption keys and Supabase administrative keys stay on the server |
| Rate limits | Counted by a keyed hash of the caller |

### Disconnecting and deleting

- **Google Ads:** Adport revokes the access at Google first, then deletes its copy. If that fails, the token stays so you can try again.
- **Other platforms with a revocation API,** such as Meta and Reddit: Adport revokes the access before it deletes its copy.
- **Logins used more than once:** a platform can end the access of all projects that use the same login. If another connection to the same platform belongs to your organization, or you made it in another organization, Adport deletes only its own copy and tells you that the access at the platform stays. Google Ads, Tag Manager, Analytics and Search Console count as one platform. The access ends when you disconnect the last connection.
- **Connections with a pasted credential:** Adport deletes its copy and tells you to revoke the credential at the platform.
- **Deleting a project** also revokes its Google Ads access under the same rule. Remove Adport's access to other platforms in their own settings.
- **Deleting an organization** ends its subscription first, then deletes its data. The subscription ends immediately, without a refund for the remaining time. If Stripe does not confirm this, nothing is deleted and you can try again. A user without any other membership is deleted too.
- **Old records** (audit events, pending changes, sign-in attempts and rate limits) are removed by a scheduled database job.

## Production deployment checklist

Check these points for every hosted environment before you give more people access. This is a list of requirements, not a record of what is done.

### Infrastructure

- A hosted Supabase project and a separate database login for the application
- Managed secrets or KMS, backups, monitoring, alerting and incident response
- Exact production domains, OAuth redirect addresses, CSP and rate limits at the edge
- TLS for browser, API, database and platform traffic

### Platform approval

- Reviewed and approved platform apps with production developer access
- Evidence for Google's OAuth verification: exact scopes, a public or unlisted video of the whole flow, reviewer credentials, clear navigation steps, and proof from the source account for changes and removals shown
- A staging project for OAuth changes that are not verified yet, so production users never see unverified scopes

### Legal and recovery

- Published privacy policy, terms, deletion path and subprocessor records
- Tested runbooks for restore, revocation, retention, tenant isolation and operation

## Encryption key in production

Local development reads a 256-bit master key from `ADPORT_CLOUD_ENCRYPTION_KEY`. A plain variable is not meant for production.

1. **Deliver the key** through a managed secret store or KMS.
2. **Restrict decryption** to the identity that runs the application.
3. **Define** how you rotate and recover the key.
4. **Record the key version** that is stored with each encrypted value.
5. **Use a database login** that inherits only `adport_backend`. Do not run the application as a database owner.

## Technical details

<!-- accordion -->

### Architecture

The application is a Next.js 16 service with Supabase Auth and Postgres.

1. **Sign-in:** Supabase Auth creates the user session.
2. **Membership:** the server looks up the organization membership and role for every request.
3. **Browser reads** use RLS policies and minimal PostgREST grants.
4. **Server work** uses the restricted database role `adport_backend`. It cannot read the Auth schema directly. Narrow security-definer functions look up members.
5. **Runtime:** Adport decrypts only the connected platforms of that organization.
6. **Tools:** REST and remote MCP use the same `ToolRegistry` and `PolicyEngine` as the CLI. There is no separate path for changes.
7. **Approvals:** pending changes and audit events are stored in Postgres. Before a change is applied, the exact operation hash, tenant, platform, expiry and policy are checked again.

Safety settings and member changes are saved together with their audit event.

### Encryption and sign-in to platforms

Platform credentials are encrypted with AES-256-GCM and bound to the tenant and platform. The OAuth state is hashed, works once, is bound with PKCE and expires after 10 minutes.

Platform app secrets stay on the server. Google Ads requests only `https://www.googleapis.com/auth/adwords`. Google Tag Manager is a separate connection with its own editing and publishing scopes. New refresh tokens from Microsoft and Reddit are saved immediately. MCP access tokens are bound to their audience.

### Apple Ads

Adport Cloud uses Apple's authorization-code sign-in through Adport's approved service-provider registration. The server signs its client secret with an ES256 private key and exchanges the code for a refresh token. It then creates bearer tokens that last one hour. The key is never shown to customers.

Apple keeps one grant per Apple Ads user and app, so a new sign-in ends the previous one. Adport stores a SHA-256 digest of the Apple Ads user ID beside the encrypted grant.

Right after a new sign-in, before it reads the accounts, it writes the new grant to the other projects and open account choices with the same digest, but only where the person signing in is an owner or admin. Each of those projects gets an activity log entry.

The local CLI uses Apple's client-credentials flow with your own API user.

<!-- /accordion -->
