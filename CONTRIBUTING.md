# Contributing to Adport

Contributions are welcome: documentation fixes, reproducible bug reports, provider contract tests and focused improvements.

| You want to | Start here |
| --- | --- |
| Fix something small | Open a pull request |
| Find a first task | [Good first issues](https://github.com/ynnickw/adport/labels/good%20first%20issue) |
| Add an ad platform | [Discuss it](https://github.com/ynnickw/adport/discussions) first, then follow the [provider guide](docs/adding-a-provider.md) |
| Change the design | [Discuss it](https://github.com/ynnickw/adport/discussions) or open an issue first, so we can agree on the scope |
| Improve the docs | [Write documentation pages](docs/maintainers/writing-docs.md) |

## Get started

1. **[Fork Adport](https://github.com/ynnickw/adport/fork)** on GitHub if you do not have write access.
2. **Install Node.js** 22.13 or newer. CI runs Node.js 22 and 24. Corepack picks the right pnpm version.
3. **Clone and build.** Replace `YOUR_GITHUB_USERNAME`:

   ```sh
   git clone https://github.com/YOUR_GITHUB_USERNAME/adport.git
   cd adport
   corepack enable
   git remote add upstream https://github.com/ynnickw/adport.git
   git switch -c fix/describe-the-change
   pnpm setup:oss
   pnpm demo  # choose a synthetic account, no credentials or network required
   ```

Open pull requests against `ynnickw/adport:main`.

The public packages build without advertising credentials, Docker or Supabase. `pnpm setup:oss` installs root tooling and public packages with the frozen lockfile and builds the CLI and MCP server. Run `pnpm test:oss` and `pnpm typecheck:oss` to check those packages.

For documentation changes, run `pnpm check`. To preview the documentation build, run `pnpm --filter @adport/docs install --frozen-lockfile`, then `pnpm --filter @adport/docs build` and `pnpm --filter @adport/docs test`. Pull requests limited to Markdown in `docs/` and selected top-level guides run repository checks, contributor checks and documentation builds on both supported Node versions.

For all workspaces, run `pnpm install --frozen-lockfile` before the full checks below. Keep local `.env` files, account data, provider credentials, and generated output out of commits. Follow the [Cloud setup guide](docs/cloud/local-development.md) for changes that need a Cloud runtime.

## Make a focused change

- **Keep one tool-definition layer.** Register typed tools once; CLI, MCP, and Cloud consume the shared registry. New website analytics providers implement the [shared two-tool adapter](docs/providers/website-analytics.md#implementing-an-adapter).
- **Route every provider mutation through `guardedWriteTool` and the policy engine.** Preserve preview/apply binding, expiry, protected accounts, budget caps in micros, paused creation, reported coercions, and the audit trail.
- **Test the wire contract.** Provider tests mock `fetch` and assert request methods, headers, bodies, pagination, update masks, currency conversions, and error envelopes against the official API documentation. Record the source and verification date when changing a contract.
- **Distinguish fixtures from live evidence.** A mocked response does not prove provider approval or successful live execution. Default tests must not contact advertising APIs. Use explicit operator authorization for real-account writes.
- **Keep tool descriptions lean.** Put detailed reference material in on-demand schemas, resources, or documentation.
- **Preserve privacy.** The local CLI and MCP server contain no telemetry. Never add logging of tokens, request credentials, or private account data.

Match the surrounding TypeScript and ESM style. Avoid unrelated formatting or dependency changes. Update user documentation when behavior changes; explain any migration or compatibility impact in the PR.

### Dashboard UI

Check the shared primitives in `apps/cloud/components/ui` before adding a new control:

- Use `Select` to choose a value, `ActionPopover` for row actions or a short anchored form, `Dialog` for modal tasks, and `Disclosure` for inline details. Keep the feature's permissions and write logic outside these primitives.
- Use `SearchField`, `ListToolbar`, and the shared filters and tables for lists. Use `Notice`, `LoadingStatus`, and `Empty` for feedback; keep the copy and recovery action specific to the page.

## Validate

```sh
pnpm check       # repository hygiene, docs, manifests, website, tooling tests
pnpm build
pnpm test
pnpm typecheck
pnpm check:packages  # pack every public package and smoke-test an isolated install
```

For a targeted iteration, use `pnpm --filter @adport/provider-google test` (or the relevant workspace). The full checks above run in CI; package installation smoke tests run once on Node.js 24. Database and live-server suites are opt-in and may be skipped by the default test run. State those limits in your PR.

For workflow changes, also run `actionlint` if installed. See [docs/maintainers/releasing.md](docs/maintainers/releasing.md) for release changes.

## Licensing

Contributions follow the license of the destination path: Apache-2.0 for shared packages and repository tooling, AGPL-3.0-only for `apps/cloud/` and `supabase/`. If moving code between those boundaries or incorporating third-party material, preserve existing grants and notices and discuss the change with maintainers first. See [licensing and attribution](docs/licensing.md).

## Sign the contributor agreement

Before your first pull request can be merged, sign the [Contributor License Agreement](CLA.md) by adding yourself to [.github/cla-signatures.json](.github/cla-signatures.json) in that pull request. You sign once.

You keep your copyright. The agreement lets the maintainer also offer your contribution under other licenses, including commercial ones. Your contribution stays available under the open-source license of its path. CI checks the pull request author and every commit author.

## Sign off your commits

All human-authored commits require a [Developer Certificate of Origin](https://developercertificate.org/) sign-off. Use your own name and email:

```sh
git commit -s -m "Fix Meta budget rounding in previews"
```

This adds `Signed-off-by: Your Name <you@example.com>`. It is a contribution certification, not a cryptographic signature. CI checks that each human commit in a pull request contains its author's sign-off; dependency automation commits are exempt.

If you missed a sign-off on your latest unpublished commit, run `git commit --amend --no-edit -s`. Coordinate before rewriting a branch that someone else is using.

## Open a pull request

Pull requests are squash-merged, so the PR title becomes the commit message on `main`. Write it as a short imperative sentence without a trailing period, for example "Fix Meta budget rounding in previews". Keep one topic per PR, and batch small related changes instead of opening one PR each.

Describe the problem, resulting behavior, and checks you ran. Link the relevant issue, include screenshots for visual changes, and call out skipped integration tests or remaining provider verification. Keep credentials and account identifiers out of examples and screenshots.

Maintainers review changes through pull requests. Releases use reviewed version changes and tags, with npm packages published only after validation. See the [release guide](docs/maintainers/releasing.md).
