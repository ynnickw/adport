# Ads Autopilot

A skill for Claude and other AI assistants that manages paid ads like a careful operator. It checks the data, finds the cause, proposes the smallest useful change and looks at what it did.

It works with [Adport](https://adport.dev), another ads connector, or plain CSV exports.

## What it does

| Ask for | You get |
| --- | --- |
| "Audit my Google Ads account" | Findings ordered by money, with the numbers behind them |
| "Why did our CPA go up?" | The link in the chain that moved: tracking, price, click rate, page or order value |
| "Find wasted search terms" | Words that cost money across many searches, checked against your keywords |
| "Plan a Meta campaign for this offer" | A brief, structure, tracking links and a launch checklist |
| "Review my accounts every Monday" | A recurring check that ends in one decision |

## Three modes

| Mode | What it may do |
| --- | --- |
| Watch | Read and report |
| Propose (default) | Prepare exact changes. You approve each one |
| Bounded | Apply small cuts, pauses or budget steps that you approved in advance, inside your limits |

In bounded mode, a script checks every change before it is applied: account, currency, protected campaigns, step size, evidence, changes per day, cooldown and an end date. Creating, starting or deleting campaigns and changing bidding, targeting or tracking always need you.

> [!IMPORTANT]
> The script is a check that the assistant runs. It cannot stop an assistant that skips it. Also set limits in your ad account or in Adport's policy settings.

## Install

**Claude Code**

```sh
claude plugin marketplace add ynnickw/adport
claude plugin install ads-autopilot@adport
```

Or copy `skills/ads-autopilot` to `~/.claude/skills/ads-autopilot`.

**Claude on the web or desktop**

Download [ads-autopilot.zip](https://www.adport.dev/downloads/ads-autopilot.zip) and upload it under **Plugins**. Code execution must be turned on.

**Other assistants**

The skill follows the open [Agent Skills](https://agentskills.io/specification) format. Copy the `skills/ads-autopilot` folder to the place where your assistant looks for skills.

## First run

> Use Ads Autopilot to audit my Google Ads account for the last 30 days. Show the three findings that cost the most. Do not change anything.

Then: "Set up Ads Autopilot for this account." It asks for your goal, margin, budget and limits, and saves them in `ads-autopilot.json`.

## What is inside

| File | Content |
| --- | --- |
| [SKILL.md](skills/ads-autopilot/SKILL.md) | Which job needs what, and the rules |
| [diagnose.md](skills/ads-autopilot/references/diagnose.md) | Find the cause and decide |
| [autopilot.md](skills/ads-autopilot/references/autopilot.md) | Recurring runs, approvals and the ledger |
| [setup.md](skills/ads-autopilot/references/setup.md) | Goals, limits and the kill switch |
| [launch.md](skills/ads-autopilot/references/launch.md) | Campaign setup, tracking links and tests |
| [google-ads.md](skills/ads-autopilot/references/google-ads.md), [meta-ads.md](skills/ads-autopilot/references/meta-ads.md), [other-platforms.md](skills/ads-autopilot/references/other-platforms.md) | Platform checks |
| [scripts](skills/ads-autopilot/scripts) | Limits, ad math and search term analysis. Python, no dependencies, no network |

## Your data

The skill sends nothing anywhere. Your goals, limits and change log stay in the folder where you run it. Reading ad accounts goes through the connector you chose.

## Tests

```sh
python3 -m unittest discover -s plugins/ads-autopilot/tests
```

The Google Ads queries were run against the live Google Ads API on 22 December 2026.

## Credits

Written from scratch. These open-source skills shaped our thinking and are worth reading: [claude-ads](https://github.com/AgriciDaniel/claude-ads) by Daniel Agrici, [marketingskills](https://github.com/coreyhaines31/marketingskills) by Corey Haines and [NotFair](https://github.com/nowork-studio/notfair-plugin).

Apache-2.0.
