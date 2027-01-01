# Repository structure

The repository separates reusable packages from the hosted application. The adport.dev marketing site is maintained in a separate repository. Keep deployment roots and package boundaries stable unless a change actually needs to alter them.

```text
apps/cloud/                  hosted dashboard, REST, OAuth and remote MCP
  app/                       Next.js routes
  components/                React components, grouped by domain
    ui/                      shared primitives: dialogs, selects, tables, feedback
    billing/ organizations/ connections/ assistants/ dashboard/ ...
  lib/                       application logic, grouped by domain
    auth/ billing/ organizations/ connections/ assistants/ mcp/
    runtime/ media/ dashboard/ product-analytics/ support/
    supabase/ email/         Supabase clients and email layout
    db.ts env.ts http.ts ... cross-cutting infrastructure, repository and shared types
  scripts/                   application-specific maintenance commands
  test/                      unit and opt-in integration tests
apps/docs/                   generator for the public documentation site
packages/
  core/                      registry, policy, credentials, audit and reports
  {provider}/                one advertising-platform adapter per workspace
  cli/                       terminal adapter over the shared registry
  mcp/                       stdio adapter and embedded MCP views
integrations/assistants/     MCP discovery files and assistant packages
supabase/                    local database configuration and migration history
scripts/
  cloud/                     operational checks and disposable test environments
  email/                     authentication template generation
  providers/                 scaffold, registration generation and offline demo
  repository/                source-tree and contributor checks
  release/                   package release tooling and tests
  connectors/                review-catalog comparison and tests
docs/
  providers/                 per-provider connection, campaign and hosted-onboarding guides
  cloud/                     hosted application setup and operations
  maintainers/               releases, design, email templates and connector checks
  releases/                  reviewed package release notes
artifacts/                   ignored generated screenshots and icon exports
```

User-facing cross-provider guides remain at the top of `docs/`: provider connections, reporting semantics, write safety and creative media. Provider-specific guides, including campaign setup, live in `docs/providers/`. `docs/README.md` is the navigation entry point. Maintainer-only instructions belong under `docs/maintainers/`. Keep dated marketplace evidence in a separate maintainer workspace.

In `apps/cloud`, put new modules in the domain folder that owns them and new controls in the matching `components/` folder. Modules that read the database, secrets or provider credentials import `server-only`. When a domain needs both a client-safe module and a server-only one with the same name, the server half takes a `.server.ts` suffix, for example `lib/organizations/member-profiles.ts` and `member-profiles.server.ts`.

## Integration boundaries

Add platform API adapters to `packages/`. Put reporting clients and hosted adapters in [adport-integrations](https://github.com/ynnickw/adport-integrations) and assistant packages in [assistants](../../integrations/assistants/). The Claude Directory and Cursor depend on `plugins/adport/`, the only exception. Keep private business analysis, research, launch plans and marketing materials outside the published tree. The root `supabase/` directory owns the Cloud database. The [independent export](https://github.com/ynnickw/adport-integrations/tree/main/integrations/supabase) has its own schema and deployment instructions.

Only `apps/*` and `packages/*` are pnpm workspaces. Cloud pins the hosted adapters by commit and lockfile integrity. Run their checks in the integrations repository and verify the Cloud routes when updating the pin. Preserve discovery paths for `.cursor-plugin/`, `plugin.json`, `mcp.json`, `gemini-extension.json` and `server.json` at the repository root.

## Cloud repository decision

Keep Cloud in this workspace for now. Its deployment builds the public packages from this checkout. Cloud tests also use core test fixtures, and the disposable Supabase job exercises the dashboard, migrations and shared runtime together. Moving the directory alone would break that workflow.

Reconsider a separate repository when a clean Cloud build can consume released package versions, the shared fixtures are available independently, and the same database, recovery and container checks pass against those versions. Preserve self-hosting instructions, source links and the AGPL notices during any move. Until then, keep the dependency direction from Cloud to public package entry points. The public build must work without installing either app.

## What belongs in Git

Commit source code, tests, lockfiles, migrations, example configuration, and required public assets. Provider packages follow the same `src/`, `test/`, manifest, README, and TypeScript configuration layout. Add a subfolder when it expresses a real boundary; small provider adapters do not need identical internal file counts.

Do not commit local credentials, database state, `.env.local`, dependencies, compiler caches, tarballs, personal root-level agent configuration (`.agents/`, `.claude/`, `.codex/`, `AGENTS.md`, `skills-lock.json`), or generated submission screenshots. The repository ignores these and runs a public-tree guard.

## Files that can look redundant

- Database migrations are ordered history used by existing installations. Retain applied migrations.
- The support portrait, fonts and `apps/cloud/app/pricing.css` also exist in the website repository because each deployment serves its own public assets.
- `apps/cloud/AGENTS.md` and its `CLAUDE.md` include are generated framework guidance; deleting them causes development tooling to recreate them.
- Legacy reviewer URLs redirect to recordings pinned to a historical commit. Keep those redirects until the portals have migrated their links.
- Keep marketplace applications, recordings and reviewer communications outside the public source tree.

## Before moving or deleting files

Update imports, package scripts, workflows and documentation links together. Prefer pnpm commands in contributor instructions so internal script moves do not change the public development interface. Run `pnpm check` and `actionlint` after tooling moves, and `pnpm check:packages` after release-tooling changes. Re-run application checks if application code changes.

A file with no import may still be a public URL, framework convention, migration, or review artifact. Confirm its owner and purpose before removing it. Source deletion also does not erase earlier Git history.

## Hosted provider registration

Cloud support needs a registered OAuth application or partner access on the provider's side, so maintainers usually add it after the package ships. It touches `apps/cloud/lib/connections/providers.ts`, `runtime.ts`, `provider-oauth.ts`, the connection UI and logos, environment variables in `.env.example`, and a Supabase migration when the database needs new provider values. Follow [the eBay pull request](https://github.com/ynnickw/adport/pull/262) as a template.
