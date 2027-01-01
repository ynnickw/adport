# Releasing Adport

The CLI and all public packages use one version. GitHub releases are the public changelog. Cloud deployments and marketplace submissions have separate lifecycles; a package release does not deploy Cloud, approve a provider application, or publish a connector listing.

## Versioning

Use semantic versions: patches for compatible fixes, minor versions for features, and an explicitly documented minor release for breaking changes while below 1.0. From 1.0 onward, breaking changes require a major version. Preview versions use `X.Y.Z-alpha.N`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N`.

Public workspaces in `packages/` and the private root manifest stay in lockstep. Private applications keep their own versions and are never published. Internal runtime dependencies use `workspace:*`; pnpm replaces those ranges with exact versions when packing. Agent plugin manifests have their own version and review lifecycle.

Stable packages publish to npm's `latest` tag. If a package already has a newer version there, the older release gets the `previous` tag instead, so `latest` never moves back. Prereleases publish to `next` and are marked as GitHub prereleases.

## Prepare a release pull request

Start from an up-to-date, clean `main` checkout. Choose the next version after checking the [existing releases](https://github.com/ynnickw/adport/releases) and npm registry. Set `VERSION` to that version without the leading `v` and use the same value throughout.

```sh
git switch main
git pull --ff-only
git switch -c "release/${VERSION:?Set VERSION first}"
pnpm release:prepare "$VERSION"
```

The command updates the root and public workspace versions and `server.json`, adds the release to `CHANGELOG.md`, and creates `docs/releases/v<version>.md`. It does not commit, create a tag, or publish. Write release notes that describe user-visible changes, relevant PRs, upgrade steps, and known provider limits. Replace all template instructions before review.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm check:release "v${VERSION:?Set VERSION first}"
pnpm build
pnpm test
pnpm typecheck
pnpm check:packages
git add package.json server.json CHANGELOG.md packages "docs/releases/v$VERSION.md"
git commit -s -m "Prepare v$VERSION"
git push -u origin "release/$VERSION"
```

Open a PR against `main` and wait for the repository, DCO, Node.js 22 and 24, Cloud integration and container checks. `check:packages` packs every public workspace, checks included files and entry points, installs all tarballs in a temporary home, and exercises the CLI without advertising credentials. Database/HTTP integration tests and live-provider validation must be recorded separately when relevant.

## Tag the reviewed commit

After the release PR merges and its checks pass, set `RELEASE_COMMIT` to the merge commit SHA on `main`.

```sh
git switch main
git pull --ff-only
git tag -a "v${VERSION:?Set VERSION first}" -m "Adport v$VERSION" "${RELEASE_COMMIT:?Set the merged PR commit}"
git push origin "v$VERSION"
```

The Release workflow:

1. Validates the tag syntax, its ancestry on `main`, version equality across public packages, and the presence of reviewed release notes.
2. Runs repository checks, build, typecheck, tests, and an isolated tarball installation without publishing credentials.
3. Builds public packages and publishes missing versions in dependency order with npm provenance. The configured authentication mode must succeed; private workspaces are excluded. Only an explicit registry 404 is treated as an unpublished package. Transient lookup failures retry reads. If npm reports that a version is already staged or published, the job waits for that exact version to become publicly visible without sending another publish request. Publication shares a 15-minute registry-wait budget.
4. Installs the released CLI from public npm and checks its version, internal dependency versions, tool discovery, and credential-free read errors. Missing versions, missing dependency archives, and transient download failures retry for up to 15 minutes with increasing delays capped at 30 seconds. Each attempt uses a fresh credential-free home, npm cache, and installation. Authentication, integrity, and installed-CLI validation failures stop immediately.
5. Creates the GitHub release from `docs/releases/<tag>.md` after npm verification succeeds.

The release workflow publishes only via [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) using GitHub OIDC; there is no registry token in the repository. Every public package listed by `node --input-type=module -e "import { publicPackages } from './scripts/release/release-utils.mjs'; console.log(publicPackages().map(p=>p.manifest.name).join('\n'))"` must have a trusted publisher with GitHub owner `ynnickw`, repository `adport`, workflow filename `release.yml`, and the registry's publish permission rather than staged-only permission. Register a new public package before its first release, and update every mapping if the repository or workflow file moves.

The publish step uses a supported npm CLI, packs workspace dependencies into real version ranges, and refuses registry tokens. Newly registered mappings must be validated by their first publish within npm's validation window. Never expose tokens in issues, PRs or local files.

## Recover a failed run

Inspect the failed job before retrying. A failed release can leave some npm packages published: npm does not provide a multi-package transaction. Re-run the workflow for the **same immutable tag** using its manual `tag` input; it skips versions the public registry confirms already exist. A successful publish response can precede public metadata and archive availability by several minutes. An explicit existing-version conflict waits for visibility; unrelated publish failures are never retried automatically. Authentication and malformed lookup responses stop publication; exhausted transient read retries also stop it.

Never move a published tag or republish an existing npm version. For a code or packaging fix, prepare a new patch release. If publication succeeded but final verification or GitHub release creation failed, repair the external cause and retry the same tag. GitHub release creation is idempotent and preserves existing release notes.

The workflow rebuilds public packages from the validated tag in the publish job. It does not promote build artifacts from CI. No release workflow changes npm dist-tags for previously published versions automatically.

Release scripts come from the immutable tag. Retrying an older tag retains that tag's retry behavior; new release-tooling fixes apply to later tags. The separate Verify published release workflow uses its selected Git ref, so it can validate an older public version with current verification tooling.

## Verify after publishing

Check the [Release workflow](https://github.com/ynnickw/adport/actions/workflows/release.yml), the GitHub release, and npm's version/tag state. The manually dispatched [Verify published release](https://github.com/ynnickw/adport/actions/workflows/verify-release.yml) workflow can repeat the clean registry install later.

```sh
npm view adport version dist-tags --json
npm install -g "adport@${VERSION:?Set VERSION first}"
adport --version
adport tools list
```

For releases that ship Cloud changes, verify that `main`, the release tag, and the production deployment behind `app.adport.dev` resolve to the same commit. Use the live production alias to find the deployment and check its Git source. Confirm that any migrations required by that commit are applied and run read-only smoke checks against the alias. If production is serving a branch build with changes absent from `main`, integrate the intended changes through a PR before tagging the release or promoting the replacement build.

Verify live-provider workflows separately when they are in scope. Default smoke checks never mutate a real advertising account.

## Repository settings

CI checks are defined in Git, but branch and tag rules are GitHub settings. Maintainers should require pull requests and passing `Repository checks`, `DCO`, both `build-test` matrix checks, `Cloud integration (disposable Supabase)` and `Cloud container smoke` on `main`, and restrict release-tag creation to maintainers. Review the current settings before changing them; workflow files alone do not enforce a merge policy.
