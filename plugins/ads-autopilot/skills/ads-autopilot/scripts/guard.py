#!/usr/bin/env python3
"""Check a proposed ad change against the owner's written limits, and keep a ledger.

Usage:
  guard.py validate --config ads-autopilot.json
  guard.py check    --config ads-autopilot.json --ledger ledger.jsonl < action.json
  guard.py record   --ledger ledger.jsonl --status applying < action.json
  guard.py record   --ledger ledger.jsonl --status applied --change-id ID [--ref ID] [--result "kept: ..."]
  guard.py due      --ledger ledger.jsonl [--config ads-autopilot.json] [--days 7]

record needs the action on stdin the first time. After that, --change-id is enough.
--result closes the review of a change. Leave it out if the change needs more time.

check prints a verdict and sets the exit code:
  0 ALLOW  covered by the standing approval
  3 ASK    needs a person's approval of this exact change
  4 BLOCK  must not be applied, not even with a quick yes in chat
  2        the input is invalid

The guard never talks to an ad platform. It cannot stop an agent that skips it,
so set hard limits in the connector or ad account as well.
"""
import argparse
import json
import math
import sys
from datetime import date, datetime, timedelta, timezone

MODES = ("watch", "propose", "bounded")
PAUSES = ("pause_ad", "pause_ad_group", "pause_keyword", "pause_campaign")
BUDGETS = ("decrease_budget", "increase_budget")
# Only these can ever be pre-approved. Everything else always needs a person.
DELEGABLE = ("pause_ad", "pause_ad_group", "pause_keyword", "decrease_budget", "increase_budget")
STATUSES = ("proposed", "applying", "applied", "rejected", "failed", "unknown", "rolled_back")
REASONING = ("reason", "counter", "rollback")


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def day(value):
    if not isinstance(value, str):
        raise ValueError("expected a date like 2026-12-31")
    return date.fromisoformat(value)


def account_key(item):
    return (str(item.get("provider", "")).lower(), str(item.get("account_id", "")).replace("-", "").removeprefix("act_"))


def entity_key(item):
    return account_key(item) + (str(item.get("entity_id", "")),)


def validate(config):
    problems = []
    if not isinstance(config, dict):
        return ["the config must be a JSON object"]
    if config.get("version") != 1:
        problems.append("version must be 1")
    if config.get("mode") not in MODES:
        problems.append("mode must be watch, propose or bounded")
    if not isinstance(config.get("paused", False), bool):
        problems.append("paused must be true or false")
    if not isinstance(config.get("protected", []), list):
        problems.append("protected must be a list of IDs")
    accounts = config.get("accounts")
    if not isinstance(accounts, list) or not accounts or not all(isinstance(a, dict) for a in accounts):
        return problems + ["accounts must list at least one account"]
    seen = set()
    for index, account in enumerate(accounts):
        name = f"accounts[{index}]"
        for field in ("provider", "account_id", "currency", "timezone"):
            if not isinstance(account.get(field), str) or not account[field].strip():
                problems.append(f"{name}.{field} is missing")
        if account_key(account) in seen:
            problems.append(f"{name} is listed twice")
        seen.add(account_key(account))
        if config.get("mode") == "bounded" and not (number(account.get("min_evidence_spend")) and account["min_evidence_spend"] > 0):
            problems.append(f"{name}.min_evidence_spend must be above 0 in bounded mode")
    lag = config.get("conversion_lag_days")
    if not isinstance(lag, int) or isinstance(lag, bool) or not 0 <= lag <= 90:
        problems.append("conversion_lag_days must be a whole number from 0 to 90")
    if config.get("mode") == "bounded":
        problems += validate_bounded(config.get("bounded")) + goal_problems(config, accounts)
    return problems


def goal_of(config, account):
    return account.get("goal") or config.get("goal")


def goal_problems(config, accounts):
    problems = []
    for index, account in enumerate(accounts):
        goal = goal_of(config, account)
        if not isinstance(goal, dict) or goal.get("metric") not in ("cpa", "roas") or not all(number(goal.get(k)) and goal[k] > 0 for k in ("target", "break_even")):
            problems.append(f"accounts[{index}] needs a goal with metric cpa or roas, target and break_even")
        elif (goal["target"] > goal["break_even"]) if goal["metric"] == "cpa" else (goal["target"] < goal["break_even"]):
            problems.append(f"accounts[{index}] has a target that is worse than break-even")
    shared = [a for a in accounts if not a.get("goal")]
    if len({str(a.get("currency")).upper() for a in shared}) > 1 and (config.get("goal") or {}).get("metric") == "cpa":
        problems.append("accounts in different currencies need their own CPA goal")
    return problems


def validate_bounded(limits):
    if not isinstance(limits, dict):
        return ["bounded mode needs a bounded section"]
    problems = []
    if not isinstance(limits.get("approved_by"), str) or not limits["approved_by"].strip():
        problems.append("bounded.approved_by must name the person who approved it")
    try:
        start, end = day(limits.get("approved_on")), day(limits.get("expires_on"))
        if not timedelta(0) < end - start <= timedelta(days=90):
            problems.append("bounded.expires_on must be 1 to 90 days after approved_on")
    except ValueError:
        problems.append("bounded.approved_on and bounded.expires_on must be dates")
    allow = limits.get("allow")
    if not isinstance(allow, list) or not allow or any(item not in DELEGABLE for item in allow):
        problems.append("bounded.allow may only contain: " + ", ".join(DELEGABLE))
        allow = []
    for field, low, high in (("max_actions_per_day", 1, 20), ("cooldown_days", 1, 60)):
        value = limits.get(field)
        if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
            problems.append(f"bounded.{field} must be a whole number from {low} to {high}")
    for action, field in (("decrease_budget", "max_decrease_pct"), ("increase_budget", "max_increase_pct")):
        if action in allow and not (number(limits.get(field)) and 0 < limits[field] <= 25):
            problems.append(f"bounded.{field} must be above 0 and at most 25")
    if "increase_budget" in allow and not (number(limits.get("max_weekly_increase")) and limits["max_weekly_increase"] > 0):
        problems.append("bounded.max_weekly_increase must be above 0 to allow increases")
    return problems


def read_ledger(path):
    entries = []
    try:
        with open(path, encoding="utf-8") as handle:
            for line_number, line in enumerate(handle, 1):
                if not line.strip():
                    continue
                entry = json.loads(line)
                if not isinstance(entry, dict) or entry.get("status") not in STATUSES or "at" not in entry:
                    raise ValueError(f"ledger line {line_number} is not a valid entry")
                datetime.fromisoformat(entry["at"])
                entries.append(entry)
    except FileNotFoundError:
        pass
    return entries


def latest(entries):
    """Collapse the append-only ledger to the last entry for each change.

    changed_at is when the change was sent, so confirming or reviewing it later
    does not count as another change. Undoing it does.
    """
    state = {}
    for index, entry in enumerate(entries):
        key = entry.get("change_id") or f"line-{index}"
        before, changed_at = state.get(key, {}), entry["at"]
        if entry["status"] == before.get("status") or (before.get("status") in ("applying", "applied", "unknown") and entry["status"] != "rolled_back"):
            changed_at = before["changed_at"]
        state[key] = {**entry, "changed_at": changed_at}
    return list(state.values())


def shape_problems(action):
    if not isinstance(action, dict):
        return ["the action must be a JSON object"]
    problems = [f"{field} is missing" for field in ("change_id", "action", "provider", "account_id", "entity_id", "currency") if not isinstance(action.get(field), str) or not action[field].strip()]
    if action.get("action") in BUDGETS:
        before, after = action.get("before"), action.get("after")
        if not (number(before) and number(after) and before > 0 and after > 0):
            problems.append("before and after must be budgets above 0, in whole currency units")
        elif (after > before) != (action["action"] == "increase_budget") or after == before:
            problems.append("before and after do not match the action")
    return problems


def check(config, entries, action, now):
    today = now.date()
    account = next((a for a in config["accounts"] if account_key(a) == account_key(action)), None)
    changes = latest(entries)
    mine = [c for c in changes if entity_key(c) == entity_key(action) and c.get("change_id") != action["change_id"]]

    block = []
    if config.get("paused"):
        block.append("the kill switch is on (paused: true)")
    if config["mode"] == "watch":
        block.append("watch mode only reads")
    if account is None:
        block.append("this account is not in the config")
    elif account["currency"].upper() != action["currency"].upper():
        block.append(f"the account uses {account['currency']}, the action says {action['currency']}")
    protected = {str(item) for item in config.get("protected", [])}
    for field in ("entity_id", "parent_id", "campaign_id"):
        if str(action.get(field, "")) in protected - {""}:
            block.append(f"{field} {action[field]} is protected")
    if any(c["status"] in ("applying", "unknown") for c in mine):
        block.append("an earlier change to this item has no confirmed result. Read the platform and record it first")
    if any(c.get("change_id") == action["change_id"] and c["status"] in ("applying", "applied", "unknown", "rolled_back") for c in changes):
        block.append("this change_id was already used")
    if block:
        return "BLOCK", block

    if config["mode"] != "bounded":
        return "ASK", ["propose mode: a person approves every change"]

    limits, kind = config["bounded"], action["action"]
    ask = [f"{field} is missing" for field in REASONING if not str(action.get(field) or "").strip()]
    if not day(limits["approved_on"]) <= today <= day(limits["expires_on"]):
        ask.append("the standing approval is not valid today")
    if kind not in limits["allow"]:
        ask.append(f"{kind} is not covered by the standing approval")
    if kind in PAUSES and kind != "pause_keyword" and action.get("last_active") is not False:
        ask.append("confirm with last_active: false that something else keeps serving")
    if kind in BUDGETS:
        if action.get("shared_budget") is not False:
            ask.append("confirm with shared_budget: false that no other campaign uses this budget")
        change = abs(action["after"] - action["before"]) / action["before"] * 100
        cap = limits.get("max_increase_pct" if kind == "increase_budget" else "max_decrease_pct")
        if cap is None:
            ask.append(f"the config sets no limit for {kind}")
        elif change > cap + 1e-9:
            ask.append(f"the budget changes by {change:.1f}%, the limit is {cap}%")
    gaps = evidence_gaps(action.get("evidence"), account, config["conversion_lag_days"], today)
    ask += gaps or performance_gaps(action["evidence"], goal_of(config, account), kind)

    applied = [c for c in changes if c["status"] in ("applying", "applied", "unknown", "rolled_back") and c.get("change_id") != action["change_id"]]
    recent = lambda c, days: now - datetime.fromisoformat(c["changed_at"]) < timedelta(days=days)
    if sum(recent(c, 1) for c in applied) >= limits["max_actions_per_day"]:
        ask.append("the limit for changes in 24 hours is reached")
    if any(recent(c, limits["cooldown_days"]) for c in mine if c["status"] in ("applied", "rolled_back")):
        ask.append(f"this item was changed in the last {limits['cooldown_days']} days")
    if kind == "increase_budget" and "max_weekly_increase" in limits:
        added = sum(c["after"] - c["before"] for c in applied if c.get("action") == kind and c["status"] != "rolled_back" and account_key(c) == account_key(action) and recent(c, 7))
        total = added + action["after"] - action["before"]
        if total > limits["max_weekly_increase"] + 1e-9:
            ask.append(f"daily budgets would grow by {total:.2f} in 7 days, the limit is {limits['max_weekly_increase']}")
    return ("ASK", ask) if ask else ("ALLOW", ["inside the standing approval"])


def evidence_gaps(evidence, account, lag, today):
    if not isinstance(evidence, dict):
        return ["evidence is missing"]
    gaps = []
    try:
        start, end = day(evidence.get("start")), day(evidence.get("end"))
        if (end - start).days < 6:
            gaps.append("the evidence covers fewer than 7 days")
        if end > today - timedelta(days=max(lag, 1)):
            gaps.append(f"the evidence includes days that are still collecting conversions (lag {lag})")
        if end < today - timedelta(days=lag + 14):
            gaps.append("the evidence is out of date")
    except ValueError:
        gaps.append("evidence.start and evidence.end must be dates")
    spend = evidence.get("spend")
    if not number(spend) or spend < account["min_evidence_spend"]:
        gaps.append(f"evidence.spend is below min_evidence_spend ({account['min_evidence_spend']})")
    if not number(evidence.get("conversions")):
        gaps.append("evidence.conversions is missing")
    if evidence.get("tracking_ok") is not True:
        gaps.append("conversion tracking was not confirmed (evidence.tracking_ok)")
    return gaps


def performance_gaps(evidence, goal, kind):
    """Cuts need results worse than break-even. Increases need results on target."""
    spend, conversions, value = evidence["spend"], evidence["conversions"], evidence.get("conversion_value")
    if goal["metric"] == "roas":
        if not number(value):
            return ["evidence.conversion_value is missing"]
        result, below = value / spend, value / spend < goal["break_even"]
        on_target = result >= goal["target"]
    else:
        result = spend / conversions if conversions > 0 else math.inf
        below, on_target = result > goal["break_even"], result <= goal["target"]
    if kind == "increase_budget" and not on_target:
        return ["results are not on target, so an increase needs a person"]
    if kind != "increase_budget" and not below:
        return ["results are not worse than break-even, so a cut needs a person"]
    return []


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("validate", "check", "record", "due"))
    parser.add_argument("--config")
    parser.add_argument("--ledger")
    parser.add_argument("--status", choices=STATUSES)
    parser.add_argument("--ref", help="approval or resource ID from the connector")
    parser.add_argument("--change-id", help="record: reuse the action already in the ledger")
    parser.add_argument("--result", help="record: what the change did. Closes its review")
    parser.add_argument("--days", type=int, default=7, help="due: days to wait before a review")
    args = parser.parse_args(argv)
    needed = {"validate": ("config",), "check": ("config", "ledger"), "record": ("ledger", "status"), "due": ("ledger",)}[args.command]
    missing = [name for name in needed if not getattr(args, name)]
    if missing:
        parser.error("missing --" + " --".join(missing))
    now = datetime.now(timezone.utc)
    try:
        if args.config:
            with open(args.config, encoding="utf-8") as handle:
                config = json.load(handle)
            problems = validate(config)
            if args.command == "validate" or problems:
                print(json.dumps({"valid": not problems, "problems": problems}, indent=2))
                return 2 if problems else 0
        entries = read_ledger(args.ledger)
        if args.command == "due":
            wait = timedelta(days=args.days + (config["conversion_lag_days"] if args.config else 0))
            due = [c for c in latest(entries) if c["status"] in ("applying", "unknown") or (c["status"] == "applied" and not c.get("reviewed") and now - datetime.fromisoformat(c["changed_at"]) >= wait)]
            print(json.dumps(due, indent=2))
            return 0
        if args.command == "record" and args.change_id:
            action = next((c for c in latest(entries) if c.get("change_id") == args.change_id), None)
            if action is None:
                raise ValueError(f"{args.change_id} is not in the ledger")
            action.pop("changed_at")
        else:
            action = json.load(sys.stdin)
        problems = shape_problems(action)
        if problems:
            print(json.dumps({"valid": False, "problems": problems}, indent=2))
            return 2
        if args.command == "record":
            entry = {**action, "at": now.isoformat(timespec="seconds"), "status": args.status}
            if args.ref:
                entry["ref"] = args.ref
            if args.result:
                entry.update(reviewed=True, result=args.result)
            with open(args.ledger, "a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
            print(json.dumps({"recorded": args.status, "change_id": action["change_id"]}))
            return 0
        verdict, reasons = check(config, entries, action, now)
        print(json.dumps({"verdict": verdict, "reasons": reasons}, indent=2))
        return {"ALLOW": 0, "ASK": 3, "BLOCK": 4}[verdict]
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({"valid": False, "problems": [str(error) or type(error).__name__]}, indent=2))
        return 2


if __name__ == "__main__":
    sys.exit(main())
