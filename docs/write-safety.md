# Write safety and audit contract

This page describes the exact behavior behind every change, for developers and security reviews. If you only want to use previews, read [Approve changes](approving-changes.md).

The command line, the local MCP server, the hosted MCP server and the REST API share the same tools and the same policy engine. No platform has a separate way to write.

## The two calls

1. **Preview.** Call a write tool without `pending_operation_id`. Adport checks the policy, lets the platform validate the change, applies adjustments such as paused creation and checks the budget difference. It records a `validated` event and returns the preview, an ID and an expiry time.
2. **Review.** Check the summary, the changed fields, the adjustments and the budget difference.
3. **Apply.** Call the same tool with the same arguments and the ID. Adport checks again, uses up the approval, records the start and calls the platform once.

### When the second call is rejected

- The ID has expired.
- The platform or an argument differs from the preview.
- The account has been protected in the meantime.
- The change breaks the policy, or the policy changed after the preview.
- A previous value shown in the preview is no longer the current one.
- A conversion file no longer gives the same events, for example because a row has become too old for the platform.

Two calls at the same time with the same approval lead to one attempt at most.

### Decide in Adport Cloud

A signed-in project member with write access can apply or decline any open preview under **Approvals**, whether or not the policy requires it. Applying repeats the stored call through the same policy engine and uses the same single approval. Declining uses up the approval, records a `rejected` event with the person who declined, and sends nothing to the platform. An assistant that then tries the change is told that a person declined it.

> [!NOTE]
> Some platforms can test a change on their side. Adport uses this where it exists, but it does not replace the approval.

### Delegated campaign pauses in Cloud

No project starts with delegated authority. Only the owner's signed-in, same-origin dashboard request can set it. Brief text, notes, restored versions, assistant outputs and client-supplied approval IDs cannot grant authority. [Assistant access](cloud/project-brief.md#control-assistant-ad-changes) applies across OAuth clients and API keys.

The hosted pending store binds each ad preview to the authority revision and records whether it qualified for delegation. The shared campaign status tool must specify one exact platform, enabled account and campaign with status `paused`. The supported mappings cover Apple, eBay, Google, Gravity, LinkedIn, Meta, Microsoft, OpenAI, Pinterest, Reddit, Snapchat, Spotify, TikTok and X where the native status tool is writable. The provider can still refuse. A recommendation calls the same underlying tool. Bulk and native operations never qualify.

At apply time Adport serializes claims on the organization lock. It checks the current policy and revision, credential, membership, plan, platform selection, account, expiry and project-wide 24-hour count. The attempt, audit entry and single-use consumption commit together before the provider call. A consumed preview cannot be replayed, even after an uncertain outcome. A fresh grant retains the window. A human approval still follows the signed-in dashboard path and the project's approver restrictions.

## Sets of changes

`campaigns_bulk_update` binds up to 100 status and budget changes to one approval.

- **Preview:** every change goes through the same platform check, account check and budget limits as a single change. One problem rejects the set, and `details.problems` lists all of them. Two changes that would set the same shared budget are rejected.
- **Apply:** all changes are read again before the first one is sent. A changed target or a new policy problem rejects the set, and nothing is sent.
- **Results:** there is no rollback across platforms. `result.details` gives every change the status `applied`, `refused`, `failed` or `not_attempted`. A `refused` change changed nothing. A `failed` change is not confirmed, so read its current state before you try again.
- **Audit:** each change gets its own entry with `details.change`, and one last entry closes the set with the counts.

## Policy

`adport policy` shows the active values and where they come from.

| Setting | What it does |
| --- | --- |
| `require_validation` | Always `true`. The preview cannot be turned off |
| `require_dashboard_approval` | Adport Cloud only. A signed-in person applies ad changes in the dashboard. Assistants and API keys cannot |
| `dashboard_approvers` | Adport Cloud only. `members` (default) or `admins`. With `admins`, ad changes always need dashboard approval, and only a project owner or admin can give it |
| `protected_accounts` | Rejects every change to these accounts |
| `paused_creation` | Creates new campaigns paused, where supported, and says so in the preview |
| `max_budget_delta_pct` | Limits how far a known budget can change, in percent |
| `max_daily_budget_micros` | Limits the configured daily budget |
| `pending_ttl_minutes` | How long an approval is valid. The default is 15 |

- **Adport Cloud:** the policy belongs to a project. New projects start with the defaults. Turning off a budget limit saves `null` and keeps the preview.
- **Local:** the policy file does not depend on Adport Cloud.
- **Spend on a single day:** a limit covers the configured amount, not what the platform delivers. Budgets that average over time are marked in the review, for example [Pinterest average daily budgets](providers/pinterest-budgets.md).

## Project rules

In Adport Cloud, the [project brief](cloud/project-brief.md) can add rules to the policy: blocked words, a campaign name pattern, dates without changes and monthly budgets. The policy engine loads them at the preview and again before the change is applied, for every surface and for each change in a set.

- A broken rule is a policy violation. Approval in the dashboard does not override it.
- A budget increase is measured against the last spend reading plus increases applied in the last seven days. Without a reading from the last 48 hours it is rejected if the project blocks increases, and noted in the preview if it does not.
- After a daily budget increase has recorded its `apply_started` entry, the engine checks the rules once more, this time counting increases that started earlier and have not finished. Of several that exceed a monthly budget together, the later ones stop before the platform is called. Their approval is used up, and the audit log shows `rejected`.
- `brief_rules_save` always needs approval by a project owner or admin in the dashboard, even if the policy lets assistants confirm changes themselves.

## When the platform refuses a change

A platform can refuse a change after its approval, for example because a campaign has ended. Adport reports this as **Not applied** and gives the reason. Nothing was changed. The approval is still used up, so a corrected change needs a new preview.

Adport says so only if the platform clearly refused every request that could have changed something:

- **Its own error:** the platform answered with an HTTP status from 400 to 499 and an error in its own format. Timeouts (408), conflicts (409), locks (423) and closed connections (499) do not count.
- **Errors in a successful answer:** TikTok, Microsoft, Snapchat, Pinterest and X can answer 200 and still refuse. This counts if TikTok sent a rejection code, or if every item of the request failed.
- **Conflicts that are refusals:** a 409 counts if Google lists the errors of the rejected request, or if eBay or Gravity names the rule that stopped the change.
- **Not temporary:** the platform did not mark the error as internal, unknown or partial. Rate limits do count, because the request was not carried out.
- **Nothing before it:** no earlier request of the same change went through.

Every other failure is unknown. This works the same on every platform that Adport can change. Google Analytics, Search Console, Matomo and PostHog are read-only.

The reason uses the platform's own code if it has a readable one. Otherwise it names the general cause, such as "Missing permission", or the number of the error.

> [!NOTE]
> If you connected Gravity in Adport Cloud by signing in, a failed change always counts as unknown. Gravity reports these failures as text without a status. A connection with an API key works like the other platforms.

## When a result is unknown

An approval stays used up after a timeout, a partial change, a failed check or a failed audit entry. Adport never opens it again and never repeats the call.

The REST API and the command line also say this in the error. `details.apply_state` is `REFUSED` or `NOT_STARTED` if nothing was changed, `UNCONFIRMED` if the result is unknown, and `APPLIED_AUDIT_UNCONFIRMED` if the change was made but could not be recorded. Do not repeat a change after the last two.

A missing approval does not prove success. Check the resource on the platform and the audit events before you ask for a new preview.

| Event | What it means |
| --- | --- |
| `applied` | The change is confirmed |
| `note` with `details.phase` `apply_started` | The call to the platform was about to start. If no result follows, the outcome is not confirmed |
| `rejected` with `details.outcome` `REFUSED` | The platform refused the change, and nothing was changed. `details.reason` has the reason if the platform gave a code |
| `note` with `details.phase` `apply_failed` | The outcome is not confirmed, or `NOT_STARTED` if nothing was sent. The entry says what is known |

If the start cannot be recorded, the platform is not called. If the platform confirmed the change and only the last entry failed, the error keeps the resource IDs and says so.

## Audit trail

| | Local | Adport Cloud |
| --- | --- | --- |
| Where | `audit/audit-YYYY-MM.jsonl` in the Adport folder | A Postgres table for each organization |
| Who | Not recorded | The user or API key |
| Deleted | Never by Adport | After the history period of your plan, or with the organization |

Each entry contains:

| Field | Content |
| --- | --- |
| `ts` | Time in ISO format |
| `event` | `validated`, `applied`, `rejected` or `note` |
| `provider`, `tool`, `accountId` | What was called and for which account |
| `pendingId` | The approval, if there is one |
| `summary` | A readable description |
| `details` | Further data, such as the IDs of created resources |

`adport audit note` records a change you made outside Adport. `adport audit export` prints the log as JSONL or JSON and does not alter it. If a crash or a full disk cut off a line, Adport leaves that line out and names it in a warning.

> [!IMPORTANT]
> Adport only adds to the local log, but the file is not protected against tampering. If you need signatures, fixed retention or central review, archive the exports in a controlled system.

## Technical details

<!-- accordion -->

### What an approval is bound to

The hash of an operation covers the tool, platform, account, kind of operation, normalized arguments, active policy and apply protocol. Changing the policy therefore requires a new preview. Approvals from before the policy or the single-attempt protocol were part of the hash also need a new preview.

### Where approvals are stored

Local approvals are files in `pending/` in the Adport folder. Cloud approvals are Postgres rows that belong to one tenant. Both expire after `pending_ttl_minutes`.

### Custom approval stores

A custom store can implement `state(id)`, so that cards notice when an approval is closed. It must implement `consume(id, expectedHash)` as one atomic step that checks and uses up the matching, unexpired approval. Reading and then deleting is not enough when several callers run at once.

The file store renames the pending file. Postgres locks and consumes the row in a short transaction. The platform is called after that transaction has been committed.

### Field changes in a preview

A provider can add `fieldChanges` when it has read the previous values. They hold the field and its value before and after, and the widget shows them. Optional `notes` describe shared effects. The full list of changes stays in **Details** and in the response. Budget comparisons use whole micros.

### Approve button in ChatGPT and Claude

Where the client supports MCP Apps, the preview can show **Hold to apply**. The button appears only when an operation can be approved. It calls the same tool with the original arguments and ID, so it has no extra rights.

The assistant can use the same approval from the chat. While a preview is on screen and the client supports `resources/read` for apps, the card reads `ui://adport/approvals/{id}` and removes the button once the approval is `applied`, `used`, `replaced` or `expired`. The resource returns this state to connections that can use the project.

For a used approval that changed nothing, it adds `outcome` (`REFUSED` or `NOT_STARTED`) and the `reason`. The card then shows **Not applied**, even in clients that hide the text of a failed request.

`replaced` means a newer preview of the same tool sets the same fields of the same object. It affects the card only: the older ID stays valid until it expires, unless a previous value has changed.

If the client cannot confirm the result, check the status before you try again. The client may also show its own confirmation, which Adport cannot turn off.

### What failure records leave out

Error messages from the platform, submitted values, signed addresses and recovery receipts are not stored. Only the error code, a limited number of recognized resource IDs and the reason for a refusal are kept. The reason is built from the platform's fixed error codes, such as `END_TIME_CANNOT_BE_MODIFIED`, and never from its messages.

### Changes that involve two accounts

Tools that work across accounts declare the other accounts in their definition. Their IDs are part of the approval hash. They are checked against protected accounts and against the selected Cloud project before anything is read or written. TikTok audience sharing works this way.

<!-- /accordion -->
