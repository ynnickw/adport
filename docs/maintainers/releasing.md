# Releasing Adport

The CLI and all public packages use one version. GitHub releases are the public changelog. Cloud deployments and marketplace submissions have separate lifecycles; a package release does not deploy Cloud, approve a provider application, or publish a connector listing.

## Versioning

Use semantic versions: patches for compatible fixes, minor versions for features, and an explicitly documented minor release for breaking changes while below 1.0. From 1.0 onward, breaking changes require a major version. Preview versions use `X.Y.Z-alpha.N`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N`.

Public workspaces in `packages/` and the private root manifest stay in lockstep. Private applications keep their own versions and are never published. Internal runtime dependencies use `workspace:*`; pnpm replaces those ranges with exact versions when packing. Agent plugin manifests have their own version and review lifecycle.

Stable packages publish to npm's `latest` tag. Prereleases publish to `next` and are marked as GitHub prereleases.

## Prepare a release pull request

Start from an up-to-date, clean `main` checkout. Choose the next version after checking the [existing releases](https://github.com/ynnickw/adport/releases) and npm registry.

```sh
git switch main
git pull --ff-only
git switch -c release/0.6.2
pnpm release:prepare 0.6.2
```

The command updates the root and public workspace versions and creates `docs/releases/v0.6.2.md`. It does not commit, create a tag, or publish. Write release notes that describe user-visible changes, relevant PRs, upgrade steps, and known provider limits. Replace all template instructions before review.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm check:release v0.6.2
pnpm build
pnpm test
pnpm typecheck
pnpm check:packages
git add package.json packages docs/releases/v0.6.2.md
git commit -s -m "chore: prepare v0.6.2"
git push -u origin release/0.6.2
```

Open a PR against `main` and wait for the repository, DCO, Node.js 22, and Node.js 24 checks. `check:packages` packs every public workspace, checks included files and entry points, installs all tarballs in a temporary home, and exercises the CLI without advertising credentials. Database/HTTP integration tests and live-provider validation must be recorded separately when relevant.

## Tag the reviewed commit

After the release PR is merged and its checks pass, tag its commit on `main`:

```sh
git switch main
git pull --ff-only
git tag -a v0.6.2 -m "Adport v0.6.2"
git push origin v0.6.2
```

The Release workflow:

1. Validates the tag syntax, its ancestry on `main`, version equality across public packages, and the presence of reviewed release notes.
2. Runs repository checks, build, typecheck, tests, and an isolated tarball installation without publishing credentials.
3. Builds public packages and publishes missing versions in dependency order with npm provenance. The configured authentication mode must succeed; private workspaces are excluded. Only an explicit registry 404 is treated as an unpublished package. Transient lookup failures retry reads. If npm reports that a version is already staged or published, the job waits for that exact version to become publicly visible without sending another publish request. Publication shares a 15-minute registry-wait budget.
4. Installs the released CLI from public npm and checks its version, internal dependency versions, tool discovery, and credential-free read errors. Missing versions, missing dependency archives, and transient download failures retry for up to 15 minutes with increasing delays capped at 30 seconds. Each attempt uses a fresh credential-free home, npm cache, and installation. Authentication, integrity, and installed-CLI validation failures stop immediately.
5. Creates the GitHub release from `docs/releases/<tag>.md` after npm verification succeeds.

The release workflow can publish via [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) using GitHub OIDC. To cut over, register **every** public package listed by `node --input-type=module -e "import { publicPackages } from './scripts/release/release-utils.mjs'; console.log(publicPackages().map(p=>p.manifest.name).join('\n'))"` with GitHub owner `ynnickw`, repository `adport`, workflow filename `release.yml`. Use the registry's publish permission, not staged-only permission.

Set the repository Actions variable `NPM_TRUSTED_PUBLISHING=true` only when all mappings are ready. The OIDC step uses a supported npm CLI, packs workspace dependencies into real version ranges, and refuses registry tokens. It never falls back automatically to token authentication. Newly registered mappings must be validated by their first publish within npm's validation window; coordinate the configuration with a reviewed new release. Verify the public install and provenance before restricting token-based publishing and retiring the old secret. Until cutover, the separate legacy step still requires the least-privilege `NPM_TOKEN` secret. Never expose tokens in issues, PRs or local files.

## Recover a failed run

Inspect the failed job before retrying. A failed release can leave some npm packages published: npm does not provide a multi-package transaction. Re-run the workflow for the **same immutable tag** using its manual `tag` input; it skips versions the public registry confirms already exist. A successful publish response can precede public metadata and archive availability by several minutes. An explicit existing-version conflict waits for visibility; unrelated publish failures are never retried automatically. Authentication and malformed lookup responses stop publication; exhausted transient read retries also stop it.

Never move a published tag or republish an existing npm version. For a code or packaging fix, prepare a new patch release. If publication succeeded but final verification or GitHub release creation failed, repair the external cause and retry the same tag. GitHub release creation is idempotent and preserves existing release notes.

The workflow rebuilds public packages from the validated tag in the publish job. It does not promote build artifacts from CI. No release workflow changes npm dist-tags for previously published versions automatically.

Release scripts come from the immutable tag. Retrying an older tag retains that tag's retry behavior; new release-tooling fixes apply to later tags. The separate Verify published release workflow uses its selected Git ref, so it can validate an older public version with current verification tooling.

## Verify after publishing

Check the [Release workflow](https://github.com/ynnickw/adport/actions/workflows/release.yml), the GitHub release, and npm's version/tag state. The manually dispatched [Verify published release](https://github.com/ynnickw/adport/actions/workflows/verify-release.yml) workflow can repeat the clean registry install later.

```sh
npm view adport version dist-tags --json
npm install -g adport@0.6.2
adport --version
adport tools list
```

For releases that ship Cloud changes, verify that `main`, the release tag, and the production deployment behind `app.adport.dev` resolve to the same commit. Use the live production alias to find the deployment and check its Git source. Confirm that any migrations required by that commit are applied and run read-only smoke checks against the alias. If production is serving a branch build with changes absent from `main`, integrate the intended changes through a PR before tagging the release or promoting the replacement build.

Verify live-provider workflows separately when they are in scope. Default smoke checks never mutate a real advertising account.

## Repository settings

CI checks are defined in Git, but branch and tag rules are GitHub settings. Maintainers should require pull requests and passing `Repository checks`, `DCO`, and both `build-test` matrix checks on `main`, and restrict release-tag creation to maintainers. Review the current settings before changing them; workflow files alone do not enforce a merge policy.
