# Preview and approve changes

An assistant cannot change an ad through Adport in a single step. The first request returns a preview, and a second, identical request applies it.

This is the same in ChatGPT, Claude, the command line and the API.

## What happens

1. **You ask for a change.** For example: "Lower the daily budget of Brand Search by 10%."
2. **Adport checks your limits** and returns a preview. It shows the old value, the new value and any adjustment.
3. **You review it.** Check the account, the campaign and the currency.
4. **You approve.** The assistant repeats the request with the approval ID from the preview. Adport checks the limits again, applies the change once and records it.

If anything in the request differs from the preview, Adport rejects it and you need a new preview.

> [!IMPORTANT]
> Adport requires the second request, but it cannot see who asked for it. Tell your assistant to wait for your approval, and keep your client's own tool confirmations switched on.

## The default limits

| Rule | Default |
| --- | --- |
| Preview before every change | Always on |
| New campaigns start paused | On |
| Largest change to an existing budget | 25% |
| Fixed cap on a daily budget | Off |
| Protected accounts that reject all changes | None |
| Time to approve a preview | 15 minutes |

### Change the limits

<!-- tabs -->

### Adport Cloud

Open **Settings → Policies**. The limits apply to the selected project.

### Command line

Edit `policy.yaml`. This prints the active values and the file they come from:

```sh
adport policy
```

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

## If the result is unclear

A platform can time out after it has accepted a change. Adport then does not try again, and the approval stays used up.

1. **Check the campaign** in the ad platform.
2. **Check the history** in Adport.
3. **Ask for a new preview** only if the change is missing in both.

For developers and security reviews, [Write safety](write-safety.md) documents the exact behavior.
