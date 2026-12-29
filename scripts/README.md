# Repository tooling

Run commands from the repository root. Prefer the stable pnpm entry points; internal file paths are grouped by responsibility.

| Directory | Responsibility | Entry points |
| --- | --- | --- |
| `analytics/` | Retention analysis of a consented JSON export | `node scripts/analytics/retention.mjs < export.json` |
| `cloud/` | Disposable integration tests and service operations | `pnpm test:cloud-integration` |
| `email/` | Authentication email templates | `pnpm check:email` |
| `repository/` | Public-tree hygiene, Markdown links, DCO checks | `pnpm check:public-tree`, `pnpm check:docs` |
| `release/` | Version preparation, manifest checks, packing, publishing, registry verification | `pnpm check:release`, `pnpm check:packages`, `pnpm release:prepare <version>` |
| `connectors/` | Production/review tool-catalog comparison and its tests | `node --experimental-strip-types scripts/connectors/check-connector-catalog.mjs <production.json> <review.json> <provider-ids>` |

`pnpm check` runs repository checks, manifest checks, email template drift checks, and all script tests. `pnpm test:tooling` runs the colocated `test-*.mjs` suites across these directories.

Application-specific commands stay with their application: Cloud standalone preparation, icon rendering, and the rollback-only waitlist SQL check are in `apps/cloud/scripts/`; the MCP iframe preview generator is in `packages/mcp/scripts/`.

One-off screenshots and portal icon exports go under ignored `artifacts/`, rather than into source directories.
