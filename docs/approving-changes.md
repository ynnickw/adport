# Preview and approve changes

An assistant cannot change an ad through Adport in a single step. The first call returns a preview. A second, identical call applies it. This is the same in ChatGPT, Claude, the CLI and the API.

## What happens

1. **You ask for a change.** For example: "Lower the daily budget of Brand Search by 10%."
2. **Adport checks your rules** and returns a preview with the old value, the new value and any adjustment. It also returns an approval ID that expires.
3. **You review it.** Check the account, the campaign and the currency.
4. **You approve.** The assistant repeats the request with the same values and the approval ID. Adport checks the rules again, applies the change once and records it.

If anything in the request differs from the preview, Adport rejects it and you need a new preview.

> Adport requires the second call, but it cannot see who asked for it. Tell your assistant to wait for your approval, and keep your client's own tool confirmations switched on.

## The default limits

| Rule | Default |
| --- | --- |
| Preview before every change | Always on |
| New campaigns start paused | On |
| Largest change to an existing budget | 25% |
| Fixed cap on a daily budget | Off |
| Protected accounts that reject all changes | None |
| Time to approve a preview | 15 minutes |

Change them under **Settings → Policies** in Adport Cloud, or in `policy.yaml` for the CLI. `adport policy` prints the active values.

A budget cap limits the amount you configure. Some platforms may spend more than the daily budget on a single day and average it out later.

## Approve from the terminal

The first command prints a preview with a `pending_operation_id`:

```sh
adport tools run <write_tool> --input '{ ... }'
```

To apply it, run the same command again with `pending_operation_id` added to the same input.

## Check what changed

Open **Approvals → History** in Adport Cloud. With the CLI, use:

```sh
adport audit show --limit 50
```

## If the result is unclear

A platform can time out after it has accepted a change. Adport then keeps the approval used up and does not try again. Check the campaign in the platform and the history before you ask for a new preview.

The [write safety contract](write-safety.md) documents the exact behavior for developers and security reviews.
