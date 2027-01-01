# Preview and approve changes

Adport previews each proposed ad change. An assistant with permission to apply changes can send the matching second request itself. To require a person to approve in Adport Cloud, turn on [Require approval in Adport](#approve-only-in-adport).

This is the same in ChatGPT, Claude, the command line and the API.

## What happens when you review a change

1. **You ask for a change.** For example: "Lower the daily budget of Brand Search by 10%."
2. **Adport checks your limits** and returns a preview. It shows the old value, the new value and any adjustment.
3. **You review it.** Check the account, the campaign and the currency.
4. **You approve.** The assistant repeats the request with the approval ID from the preview. Adport checks the limits again, applies the change once and records it.

If anything in the request differs from the preview, Adport rejects it and you need a new preview. The same happens if the current value was changed in the meantime.

### Where you can approve

ChatGPT, Claude and other apps that support cards show the preview as a card. Your permissions and project policy determine which options are available.

- **On the card:** hold **Hold to apply** for a second.
- **In the chat:** tell the assistant to go ahead. It applies the change itself.
- **In Adport Cloud:** open **Changes → Approvals** and hold **Hold to apply**. **Decline** closes the preview without changing anything. Projects can restrict approval to owners and admins.

All of them use the same approval, and it works only once. In apps that let cards read from Adport, the card shrinks to one line as soon as it is no longer needed.

**Approved** means the change was made from the chat or the dashboard. **Newer preview available** means the card no longer shows an apply button. The earlier approval ID may still work until it expires. To cancel an open preview in Cloud, choose **Decline** under **Changes → Approvals**. **Not applied** means that the platform refused the change, someone declined it, or it was never sent.

When the project allows in-chat approval, the assistant can apply immediately after preview if you already requested that change without further review.

A Cloud owner can also [limit assistant ad changes](cloud/project-brief.md#control-assistant-ad-changes) to recommendations, dashboard previews or a time-limited pause for one campaign. Delegation never bypasses a dashboard-only policy. A bulk request always falls outside the pause grant.

> [!IMPORTANT]
> Adport requires the second request, but it cannot see who asked for it. Tell your assistant to wait for your approval, and keep your client's own tool confirmations switched on.

### Approve only in Adport

In Adport Cloud, a project can require approval by a signed-in person. Assistants and API keys then only prepare changes.

1. **Turn it on.** An owner or admin opens **Settings → Policies → Approvals** and switches on **Require approval in Adport**.
2. **Choose who can approve.** Members, admins and owners, or only admins and owners.
3. **Approve the change** under **Approvals**, or through the link in the preview.

Viewers can never approve. Monthly budgets and rules from the project brief always need an owner or admin.

## Change many campaigns at once

You can pause, activate or set budgets for up to 100 campaigns, ad groups or ads in one request, across accounts and platforms.

> Lower the daily budget of every campaign with a CPA above €60 by 10%, in all client accounts.

- **One preview:** it lists every item with its account, old value and new value, and the budget total per currency.
- **All or nothing before approval:** if one item is invalid or breaks a limit, nothing can be applied. Adport returns every problem at once.
- **Separate results:** the platforms apply each item on their own. If one fails, the others still apply. The result and the history show which ones did not go through.

Items for one account run a few at a time. Adport stops that account after three failures in a row, for example when the platform limits requests, and reports the rest as not started.

### Where platforms differ

The same request works on every ad platform, apart from what a platform does not have:

| Change | Exception |
| --- | --- |
| Pause or activate an ad | Not on X, where you remove the post from its line item. On eBay only in Priority campaigns |
| Activate on LinkedIn | Needs its own confirmation that the ad is not political, so it is a separate request |
| Campaign budget | Spotify keeps budgets on ad sets |
| Ad group budget | Not on Apple, Google, Microsoft, OpenAI and Gravity, which keep budgets on campaigns |
| Ad groups | LinkedIn and eBay have none |

## Try a budget preview

Start with a Google campaign that has its own daily budget. Check the account currency and [policy](write-safety.md) first. This example assumes a $40 daily budget and a 25% change limit.

> Preview raising Brand Search from $40 to $48 a day. Show the campaign ID, currency and percentage change. Stop after the preview.

The change is $8 ÷ $40 = 20%. It passes this limit. Other rules and platform validation can still block it. Check the ID and decline the open preview in Cloud or let it expire. For comparison, $52 would be a 30% increase and exceed the limit. You can check both calculations on paper without connecting an account.

## The default limits

| Rule | Default |
| --- | --- |
| Preview before every change | Always on |
| New campaigns start paused | On |
| Largest change to an existing budget | 25% |
| Fixed cap on a daily budget | Off |
| Protected accounts that reject all changes | None |
| Time to approve a preview | 15 minutes |

### Add rules for a client

In Adport Cloud, the [project brief](cloud/project-brief.md) adds monthly budgets, words that ads must not contain, a pattern for campaign names, and dates without changes. A change that breaks one of these rules is rejected, just like one over your limits.

### Change the limits

<!-- tabs -->

### Adport Cloud

Open **Settings → Policies**. The limits apply to the selected project.

### Command line

Edit `policy.yaml`. This prints the active values and the file they come from:

```sh
adport policy
```

Adport stops with an error if it cannot read the file, or if a setting is misspelled or has a wrong value. It never falls back to the default limits.

<!-- /tabs -->

> [!NOTE]
> A budget cap limits the amount you configure. Some platforms may spend more than the daily budget on a single day and average it out later.

## Approve from the terminal

1. **Run the tool.** It prints a preview with a `pending_operation_id`.

   ```sh
   adport tools run <write_tool> --input '{ ... }'
   ```

2. **Run the same command again** with `pending_operation_id` added to the same input.

## Check what changed

In Adport Cloud, open **Approvals → History**. On the command line, use:

```sh
adport audit show --limit 50
```

## If a change was not applied

The platform can refuse a change after you approve it, for example because the campaign has already ended. Adport then shows **Not applied** with the reason, and nothing was changed. Ask for a new preview once the reason is fixed.

## If the result is unclear

A platform can time out after it has accepted a change. Adport then does not try again, and the approval stays used up.

1. **Check the campaign** in the ad platform.
2. **Check the history** in Adport.
3. **Ask for a new preview** only if the change is missing in both.

For developers and security reviews, [Write safety](write-safety.md) documents the exact behavior.
