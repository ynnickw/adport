# Shared Adport widgets

Widgets use content headings, provider marks and a single outer surface. Host
icons identify Adport. The compact review retains orange pill controls. Hold to
apply takes 900 ms; releasing, leaving, cancelling, changing the review, or pressing
Escape cancels the hold. Keyboard and assistive-technology activation are supported.

## When a card appears

MCP Apps hosts mount a card for every call to a tool that declares one. A result
cannot opt out, so the decision is made per tool in `showsCard`
(`packages/mcp/src/ui/index.ts`):

- **Card:** every write (review and approval), `report`, creative galleries,
  recommendations and audits, planning estimates, keyword research, the
  acquisition report and the media distribution plan.
- **No card:** every other read. Projects, accounts, campaign and audience lists,
  single-record lookups, status checks, GAQL and native insight reads return the
  same text and structured data for the assistant to use while it researches.

The server instructions tell assistants to research with the lookup tools and to
call `report` for the performance view the user should see. The record, receipt and
account views below stay in the widget for earlier conversations and for hosts that
cached older tool metadata.

A card shrinks to one line when there is nothing to review: a change applied from
chat, an empty read, a dismissed finding, or an error. Details stay one click
away. These always keep the full card: warnings, policy adjustments, individual
outcomes, partial results, pending processing, unconfirmed writes, and a change
applied from its own review card.

A preview card watches its approval through the `ui://adport/approvals/{id}` resource,
first at once, then with pauses growing from 3 to 30 seconds until it expires. It shrinks
to one line when the assistant applied the change from chat, someone approved it in the
dashboard, or a newer preview replaced it. This is a resource and not a tool, so hosts
answer without a confirmation, the model does not see it, and the published tool
catalogs do not change. It uses the `ui://` scheme because Claude
Code refuses to read any other for a card. T3 Code cannot answer while a thread is idle,
so the card keeps asking until the preview expires. Hosts without `serverResources` keep
the button until expiry; the server still rejects a second use.

The card waits up to 5 minutes for a change it applied, which is as long as Adport Cloud can
work on one request. When a host gives up earlier, the card reads the same resource with the same
pauses and replaces Unconfirmed with the recorded outcome.

## Tool coverage

The 2026-11-04 connected catalog is captured in
`packages/mcp/test/fixtures/connected-tool-catalog.json`. The registry coverage test
checks every name and declared view against the actual definitions. It also
exercises preview and apply on every guarded handler with an inert policy-engine
fixture. No production accounts or provider writes are used.

| View | Content |
| --- | --- |
| Operation | Structured review and guarded approval |
| Data | Semantic fallback for native records, arrays and values |
| Records | Compact keywords, audiences, boards and entity collections |
| Receipt | Processing status, reported counts and individual outcomes |
| Creatives | Media previews, ad copy, central-library upload and paging |
| Insights | Findings, reasons and suggested actions |
| Planning | Native estimates and existing paging |
| Accounts | Connected accounts and provider errors |
| Report | Currency-separated summaries, rankings or daily trends |

The fixture records current tool counts; the registry coverage test rejects drift.
Local generic API dispatchers remain excluded from the hosted surface. Newly
registered reads get the semantic data fallback, without a card, unless they declare
a specialized presentation.

## Creative previews

Creative galleries show smaller media, ad copy, one status label, and destination
hostnames. Gallery height is bounded; all returned items remain available through
native scrolling. Single previews stay small. Images open at full size; video and
audio retain native playback controls. Failed media displays an unavailable state.
Provider previews never turn provider actions or upload configuration into controls.
The central `media_list` view has a compact Upload files control, multi-file drop,
per-file progress and Load more. Upload/finalize mutations use the same host bridge
and guarded preview/apply tools as agents. Upload destination, project, SHA-256,
size and MIME are checked; unknown outcomes never replay bytes or an uncertain
apply. Queue updates and appended pages preserve existing media nodes. Read-only
grants retain paging but have no upload control. Organization and distribution
remain agent-managed; the dashboard remains an alternative upload/browsing view.

## Records, receipts, and trends

Project directories show saved project logos (or an initial), organization/role and
all connected provider marks. Project UUIDs stay in Details; repeated organization
names are omitted. Logo grants last fifteen minutes and are issued only for the
project paths selected by existing membership and OAuth boundaries. Missing or
failed logos fall back without breaking the directory. Other mixed-provider
records reuse the same provider marks and display-name handling.

Record views use the native keyword/audience/board object or record collection,
retain match type, scope and provider notes, and expose returned rows in a bounded,
keyboard-scrollable list. Generic collections prefer named record arrays over
warnings/errors. Monetary fields with explicit micros/cents units are converted;
unknown currencies remain account units. Full source responses remain in Details.

`apple_report` reads Apple's native `metadata`, `totalMetrics`, `granularMetrics`
and `summary.grandTotal` explicitly. Campaign/ad-group/ad names, keyword text and
search terms accompany spend, taps, total installs and total CPI. Provider totals
remain separate from paginated rows; currencies are retained per amount. Missing
metrics stay unavailable and zero installs show no CPI. Returned time buckets and
breakdown dimensions are retained without inventing days or summing repeated totals.

Metric-bearing Google GAQL, LinkedIn demographics, native Meta, TikTok, Reddit,
Spotify, Microsoft keyword/search-term and Apple insight reads also use explicit
report presentation. Native row identities and
breakdowns precede reported metrics; configuration IDs do not take metric slots.
Reddit micros and value cents are shifted exactly, including large decimal strings.
Unreported currencies stay account units and Spotify's privacy sentinel remains
suppressed. Microsoft offline reports remain upload diagnostics with exact counts,
ratios, missing summaries and per-goal errors. Native reports never invent totals,
combine attribution actions, or add edit controls. All source metrics remain in
Details. GAQL shows large, multi-metric or ambiguous comparisons as a table in
query order. Returned keywords, search terms, IDs and segments identify rows. Spend
uses the reported currency when available, with raw precision in Details. Small
comparisons, identifiable daily trends and conversion delays can use charts. Other
native reports lead with comparison bars or dated series. Non-metric GAQL queries
use the records view.
Apple shows one provider-reported total and campaign comparisons. Different
currencies remain separate; absent days break trend lines and suppressed values
never turn into zero bars. Impression-share bounds remain intervals, not midpoint
estimates. Charts cap rows and series with explicit notices and preserve all source
data in Details. These views have no forms, metric configuration, or tool calls.
The normalized performance report continues to cover all eleven providers;
LinkedIn demographics retain their exact source records and privacy context;
the chart flags approximate coverage and never sums segments into an account total.

Recommendations show the native reason and suggested action directly. Processing
and bulk receipts show only reported counts, statuses and individual outcomes.
Resource IDs do not imply processed counts. Google diagnostic counts can overlap;
no successful count is inferred by subtraction. Acceptance remains distinct from
processing completion, and receipt views never add retry or apply controls.

`report` accepts `granularity=day` for at most 31 days. Each observation comes from
an ordinary provider report read scoped to one exact date, preserving the existing
account authorization. Aggregate mode remains the default and uses one read per
provider. Daily mode can require more provider calls. Missing dates/metrics remain
gaps; currency-separated series retain the normal report summary semantics.

Project PDF covers are read-only first-page PNGs made from the existing signed
Storage grant, without service credentials or database mutations. Rendering is
isolated in a worker with byte, pixel, concurrency and time limits. Native video
posters are preserved; videos without one load their first frame without autoplay.

## Review contract

`guardedWriteTool` adds `preview.review` for every provider and project-media
mutation. The contract is shared with the CLI. Provider `fieldChanges` and budget
deltas are authoritative; input fields supply proposed values for other cases.
Legacy arrow text is only a compatibility fallback. Missing previous values are
never invented. Policy adjustments remain visible and requested statuses are
suppressed when the provider will coerce them. Nested batches are retained, and
binary payloads are represented by metadata.
Customer-record batches and nested personal matching identifiers in fallback
reviews are replaced with counts and SHA-256 digests, including inside Details.

The main review shows up to six fields and three array entries, with complete
values in Details. Provider notes, shared-budget scope, coercions, and result
warnings remain visible. Currency and integer-micro precision are preserved.

## Response states

| State | Approval behavior |
| --- | --- |
| Complete, bound, unexpired preview | Hold to apply with the original arguments and token |
| Applying | Disabled; one host request and no alternate-transport replay |
| Applied | Receipt, resource IDs in Details, and confirmed facts shared with the host |
| Applied with warnings | Warnings visible and included in the host receipt |
| Accepted for processing | Processing pending; never labelled processed |
| Explicit partial result | Partial state and per-result details; no replay button |
| Approval used from chat or the dashboard, or replaced by a newer preview | One line; no active approval |
| Expired, policy blocked, incomplete, or read-only capability | No active approval |
| Platform clearly refused the change, or it was never sent | Not applied, with the reason; no active approval |
| Provider/transport failure or timeout | Read the approval state for up to 5 minutes; Unconfirmed until it shows the outcome |
| Cancelled or result not delivered | Honest interrupted/missing-result state |

Attempts are keyed to the pending token. A host echo cannot offer a second apply,
and a late response cannot replace a newer preview. Host facts include resource
receipts and project/account scope, but never a reusable pending token.

The current resources are `ui://adport/insight-card-v55.html` and
`ui://adport/summary-card-v55.html`. Previously published URIs remain available
for cached conversations. Existing creative resource domains keep their configured CSP; provider logos
and scripts are embedded.

Claude uses its default isolated conversation sandbox. The widget does not run
its own OAuth flow or require an origin allowlist, so it does not opt into an
optional stable `ui.domain`. CSP restrictions remain in the resource metadata.
Other hosts retain their existing origin metadata. See the [MCP Apps sandbox
origin contract](https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiResourceMeta.html).

## Validation

Run `pnpm build`, `pnpm test`, and `pnpm typecheck`. The provider suites cover native
request/response shapes; widget tests execute the shipped iframe script and cover
the full registry, native and standard host bridges, scopes, errors, holds,
processing receipts, view-only provider galleries, and central-library uploads and pagination.

## Specialized read views

Tool availability leads with matching tools, their blockers and the link to the
connection's Tool access settings. Measurement health keeps provider-native
status, observation windows, per-source counters and explicitly missing values.
Catalog processing separates status at the batch or feed level from individual
outcomes. Temporary report URLs are available only before their reported expiry.

Distribution shows the destination's eligibility and missing choices. Its review
button requests the existing provider preview for the selected project, account
and asset checksum. Approval stays in the ordinary guarded change view. Receipt
history distinguishes an accepted upload from verified processing readiness.

Apple change history displays native UTC audit summaries. Google experiment
comparison uses the returned arm and campaign configuration. Keyword research,
forecasts and Apple recommendations use the planning and recommendation views.

The MCP server provides a continuation only for a declared read-only cursor
whose original arguments can be shared with the widget. The widget verifies
scope and filters before requesting the next page and checks the reply against
that request before updating its results.
