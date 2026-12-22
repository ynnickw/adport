# Run the autopilot

One run is one pass through these steps. Do all of them unless the user or the schedule asks for a safety check only. A run that ends with "nothing to do" is a success.

## A run

1. **Load.** Validate the config. Stop if it is invalid. If `paused` is true, only read and report.
2. **Settle old changes.** Run `guard.py due --config ads-autopilot.json --ledger ledger.jsonl`. For each entry, read the item on the platform:
   - `applying` or `unknown`: find out whether it happened and record `applied` or `failed`. This does not use up today's limit. Do not send the change again.
   - Due for review: compare the metric before and after, leaving out the conversion lag. To keep it, record `applied` with `--result`. To undo it, treat the undo as a new change. If it is too early, record nothing, and it comes back next time.
3. **Check safety.** Overspend against the monthly plan (`ads_math.py pacing`, needs this month's spend), campaigns that stopped, disapproved ads, broken landing pages, tracking that went quiet. These are worth reporting straight away.
4. **Diagnose.** Follow [diagnose.md](diagnose.md) for the accounts in the config. Skip items that changed inside the cooldown.
5. **Choose.** At most three changes for each run, ordered by money at stake. Fewer is better.
6. **Check one change** with the guard, act on the verdict and record it. Then check the next one. A verdict counts only for the moment it was given.
7. **Report** in the format from SKILL.md. Send one message, even if several accounts were checked.

## Describe a change

```json
{
  "change_id": "2026-12-22-google-kw-991",
  "action": "pause_keyword",
  "provider": "google",
  "account_id": "1234567890",
  "campaign_id": "555",
  "parent_id": "777",
  "entity_id": "991",
  "entity_name": "free crm template",
  "currency": "EUR",
  "evidence": { "start": "2026-11-19", "end": "2026-12-18", "spend": 184.2, "clicks": 131, "conversions": 0, "tracking_ok": true },
  "reason": "131 clicks and no lead. If this keyword were at break-even, that has a 3.5% chance.",
  "counter": "Some visitors may return through brand search.",
  "rollback": "Enable the keyword again."
}
```

- **Budgets** also need `before`, `after` (whole currency units for each day) and `shared_budget: false` once you have checked it.
- **Pausing an ad or ad group** needs `last_active: false` once you have checked that something else keeps serving.
- **ROAS goals** need `evidence.conversion_value`.
- Set `tracking_ok` to true only if you checked it in this run.
- List `campaign_id` and `parent_id` (the ad group or ad set) so that protected parents are recognized.

## Act on the verdict

```sh
python3 scripts/guard.py check --config ads-autopilot.json --ledger ledger.jsonl < action.json
```

| Verdict | Do this |
| --- | --- |
| `ALLOW` | Apply it, using the order below |
| `ASK` | Record `proposed` and put it in the report with the guard's reasons |
| `BLOCK` | Do not apply it. Report the reason |
| Error | Treat it as `BLOCK`. No Python or no config also means propose only |

**Order for an allowed change**

1. Get the connector's preview. Compare account, item, old value and new value with the action. If anything differs, stop and propose it instead.
2. `guard.py record --status applying`, **before** the call that changes something.
3. Apply it once.
4. Read the item again on the platform.
5. `guard.py record --status applied --ref <id>`. With `--change-id <id>`, you do not need to send the action again. Use `failed` only if the platform rejected it, and `unknown` for a timeout or an unclear answer.

Never run two sessions with the same ledger at the same time.

## Approvals that arrive later

Previews expire, in Adport after 15 minutes by default. For a scheduled run:

- Keep the proposal, not the preview ID.
- When the person approves, read the current value again. If it changed since the proposal, say so and ask again.
- Create a new preview, check it against the approved values, then apply it.
- An approval covers the listed changes only.

## Schedule it

| Rhythm | Good for |
| --- | --- |
| Daily, in the morning | Step 3 only: safety and pacing. Large budgets or new launches |
| Weekly | The full run. Best default for most accounts |
| Monthly | Goals, structure, tests, and whether the limits still fit |

Run it by hand twice before you schedule it. Use the scheduler of the user's assistant, and tell the user where it runs and how to stop it. A computer that is off does not run a schedule.

For Claude Code from cron, let it use only the tools the run needs. This reads and reports:

```sh
claude -p "/ads-autopilot Run the weekly review in watch mode and save the report." \
  --allowedTools "Read" "Write" "mcp__adport__accounts_list" "mcp__adport__report" "mcp__adport__google_gaql" \
  --permission-prompts none
```

The part after `mcp__` is the name of your connection. Installed as a plugin, the command is `/ads-autopilot:ads-autopilot`.

For urgent signals between runs, use alerts from the platform or connector instead of a frequent schedule. In Adport: "Email me when cost per conversion goes above €55 over seven complete days."

## Stop and ask

End the run without changes if tracking looks broken, if spend is far outside the plan, if two sources disagree about an account, or if the same change has already been undone once. Report it first.
