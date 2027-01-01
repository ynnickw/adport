# Add an advertising provider

Add a new ad platform to Adport: a provider package, its registration in the command line and MCP server, tests and documentation. Maintainers add support for Adport Cloud afterwards.

> [!IMPORTANT]
> Open a [discussion](https://github.com/ynnickw/adport/discussions) or issue first. Many advertising APIs need an approved developer application, a test account or a partner agreement, and it is worth agreeing on scope before you write code.

## Look at an example

- [`packages/gravity`](../packages/gravity) is the smallest complete advertising provider: an API-key client, normalized reporting, campaign tools and guarded writes in five source files.
- The [eBay pull request (#262)](https://github.com/ynnickw/adport/pull/262) shows every file touched when a provider ships end to end, including Cloud.

## 1. Create the package

Copy the layout of `packages/gravity` into `packages/<id>`, where `<id>` is the short connection ID users type, such as `gravity` or `ebay`.

| File | Responsibility |
| --- | --- |
| `package.json` | Name `@adport/provider-<id>`, the current shared version, `Apache-2.0`, `"files": ["dist"]`, public `publishConfig`, `repository.directory`, `bugs`, `engines` and `keywords` including `adport`. `pnpm check:release` enforces these fields. |
| `tsconfig.json` | Extends `../../tsconfig.base.json` and includes `src` and `test`. |
| `README.md` | One paragraph on what the package does and a link to the provider guide. Published to npm. |
| `src/client.ts` | HTTP client: authentication, request signing, response validation, error mapping. |
| `src/schemas.ts` | zod schemas for API responses and tool inputs. |
| `src/provider.ts` | The `AdProvider` implementation. |
| `src/tools.ts` | Read tools and guarded write tools. |
| `src/index.ts` | Public exports and the `create<Id>Module` factory. |
| `test/` | Vitest wire-contract tests. |

Run `pnpm install` after adding the package so the workspace and lockfile pick it up.

## 2. Write the client

- Call the REST API with `fetch`. Avoid large vendor SDKs; the CLI is installed globally and should stay small.
- Validate every response with a zod schema. Treat an unexpected shape as a `PROVIDER_ERROR`, not as missing data.
- Map provider failures to `AdportError` codes. Never include tokens, request credentials or raw account data in error messages.
- Call `trackWriteRequest()` right before each request that can change something, and call the function it returns when the platform clearly refused the whole request. Add the platform's error format to `packages/mcp/test/refusals.test.ts`; `pnpm typecheck` fails if a platform is missing. See [write safety](write-safety.md#when-the-platform-refuses-a-change).
- Pagination must terminate. Detect repeated cursors and empty intermediate pages, and refuse incomplete results rather than returning a partial list.

## 3. Implement `AdProvider`

The interface lives in [`packages/core/src/provider.ts`](../packages/core/src/provider.ts).

- `id` is the connection ID.
- `capabilities()` states whether the API supports a server-side dry run (`serverDryRun`).
- `listAccounts()` returns the accounts the credentials can reach, with currency and time zone when the API provides them.
- `report(query)` returns normalized metrics. State the currency and reporting time zone explicitly; never mix currencies in one total. See [reporting semantics](reporting-semantics.md). Read several accounts with `reportAccounts()` from core, so a refused account does not hide the others, and add the provider to `packages/mcp/test/refused-accounts.test.ts`.
- `previewWrite()` and `applyWrite()` back the guarded write tools. Only the policy engine calls `applyWrite()`.
- `standardActions()` is optional. It maps cross-platform actions such as pausing a campaign to your native tools so recommendations can use them.

## 4. Define tools

Tool names start with the connection ID, for example `gravity_list_campaigns`.

- **Read tools** use `defineTool()` with an input schema, an output schema, `annotations: { readOnly: true }` and a handler.
- **Write tools** use `guardedWriteTool()` with a `kind` (`create`, `update` or `remove`) and a payload schema. Never call a mutating endpoint directly from a tool handler. The guarded tool provides the preview, the pending-operation ID, policy checks, budget caps and the audit record. New campaigns must be created paused. See [write safety](write-safety.md).
- **Previews are for people.** Name the item and the change in `summary`, for example with `operationSummary()`. Report changed values in `review` or as `~ item field old → new`, with names instead of IDs. The same preview appears in the assistant's card and under **Approvals**.
- Keep descriptions short and specific. Put reference material in the provider guide instead of the tool description.

## 5. Export a module factory

`src/index.ts` exports `create<Id>Module(store)`. It reads credentials from the `CredentialStore`, falls back to environment variables, and returns `undefined` when the provider is not connected so the runtime skips it:

```ts
export async function createGravityModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveGravityCredentials(store);
  if (!credentials) return undefined;
  const provider = new GravityProvider(new GravityClient(credentials));
  return { provider, tools: gravityTools(provider) };
}
```

## 6. Register the provider

| Where | What to add |
| --- | --- |
| `packages/core/src/tools/providers.ts` | One ID and label pair. The catalog derives the provider IDs, labels and TypeScript union. |
| `packages/core/src/policy/failure.ts` | A resource-ID pattern for the provider's entity IDs. |
| `packages/core/src/tools/campaign-mappings.ts` | How the shared campaign list, budget and status tools map to your native tools. |
| `packages/cli` | The package dependency, a `src/connect/<id>.ts` wizard, its entry in `connectors` in `src/connectors.ts`, and a connect test. |
| `packages/mcp` | The package dependency, the factory keyed by provider ID in `src/providers.ts`, a mark in `src/ui/provider-logos.ts`, and a fixture in `test/provider-fixtures.ts` so the shared surface tests cover the provider. |

Run `pnpm typecheck:oss` to find missing CLI connectors or MCP factories. Both maps use the core provider IDs. Local runtime assembly checks that each connected factory returns the expected provider. Cloud constructs its own modules with tenant credentials and account restrictions.

## 7. Test the wire contract

Default tests never contact a real advertising API.

- Mock `fetch` and assert the method, path, headers, body, pagination and error envelopes against the official API reference.
- Record the documentation source and review date in a comment next to the fixtures.
- Cover currency conversion, micros versus whole units, and paused creation for write tools.
- A mocked response is not evidence of live behavior. Note in the PR which operations, if any, were verified against a real test account.

## 8. Document it

- `docs/providers/<id>.md`: how to connect, what an assistant can read and change, and what was tested. Follow [Write documentation pages](maintainers/writing-docs.md).
- An entry in [`apps/docs/navigation.mjs`](../apps/docs/navigation.mjs), so the page is published.
- A row in the credentials table in [`docs/providers.md`](providers.md), in the provider table in the [README](../README.md) and in [`docs/README.md`](README.md).
- Brand mark sources in [provider brand assets](maintainers/provider-brand-assets.md).

## 9. Hosted Cloud (maintainers)

Cloud support needs a registered OAuth application or partner access on the provider's side, so maintainers usually add it after the package ships. It touches `apps/cloud/lib/connections/providers.ts`, `runtime.ts`, `provider-oauth.ts`, the connection UI and logos, environment variables in `.env.example`, and a Supabase migration when the database needs new provider values. Follow the eBay pull request as a template.

## Before you open the pull request

```sh
pnpm check
pnpm build
pnpm test
pnpm typecheck
pnpm check:packages
```

Then open a pull request following [CONTRIBUTING.md](../CONTRIBUTING.md).
