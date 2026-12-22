import copy
import io
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1] / "skills" / "ads-autopilot"
sys.path.insert(0, str(SKILL / "scripts"))
sys.dont_write_bytecode = True

import ads_math  # noqa: E402
import guard  # noqa: E402
import search_terms  # noqa: E402

NOW = datetime(2026, 12, 28, 9, tzinfo=timezone.utc)


def config(**changes):
    data = json.loads((SKILL / "assets" / "ads-autopilot.example.json").read_text())
    data["mode"] = "bounded"
    data.update(changes)
    return data


def action(**changes):
    data = {
        "change_id": "c1", "action": "pause_keyword", "provider": "google", "account_id": "123-456-7890", "entity_id": "991", "currency": "EUR",
        "evidence": {"start": "2026-11-25", "end": "2026-12-24", "spend": 184.2, "conversions": 0, "tracking_ok": True},
        "reason": "no leads", "counter": "may assist brand", "rollback": "enable again",
    }
    data.update(changes)
    return data


def entry(status, hours=1, **changes):
    return {**action(change_id="old", entity_id="other"), "status": status, "at": (NOW - timedelta(hours=hours)).isoformat(), **changes}


class Guard(unittest.TestCase):
    def verdict(self, act=None, conf=None, ledger=()):
        conf = conf or config()
        self.assertEqual(guard.validate(conf), [])
        return guard.check(conf, list(ledger), act or action(), NOW)

    def test_example_config_is_valid_and_defaults_to_propose(self):
        example = json.loads((SKILL / "assets" / "ads-autopilot.example.json").read_text())
        self.assertEqual(example["mode"], "propose")
        self.assertEqual(guard.validate(example), [])
        self.assertEqual(self.verdict(conf=example)[0], "ASK")

    def test_allows_a_change_inside_the_standing_approval(self):
        self.assertEqual(self.verdict()[0], "ALLOW")
        cut = action(action="decrease_budget", before=50, after=40, shared_budget=False)
        self.assertEqual(self.verdict(cut)[0], "ALLOW")

    def test_blocks_what_no_quick_yes_may_override(self):
        cases = [
            (action(), config(paused=True)), (action(), config(mode="watch")), (action(account_id="999"), None),
            (action(provider="meta"), None), (action(currency="USD"), None),
            (action(entity_id="brand-campaign-id"), None), (action(campaign_id="brand-campaign-id"), None),
        ]
        for act, conf in cases:
            self.assertEqual(self.verdict(act, conf)[0], "BLOCK", act)

    def test_asks_for_everything_outside_the_limits(self):
        good = action()["evidence"]
        cases = [
            action(action="activate_campaign"), action(action="delete_campaign"), action(action="pause_campaign", last_active=False),
            action(action="pause_ad"), action(action="increase_budget", before=50, after=55, shared_budget=False),
            action(action="decrease_budget", before=50, after=39, shared_budget=False), action(action="decrease_budget", before=50, after=45),
            action(counter=""), action(rollback=None), action(evidence=None), action(evidence={**good, "spend": 119}),
            action(evidence={**good, "end": "2026-12-27"}), action(evidence={**good, "start": "2026-12-20"}),
            action(evidence={**good, "start": "2026-09-01", "end": "2026-10-01"}), action(evidence={**good, "tracking_ok": False}),
            action(evidence={**good, "conversions": None}), action(evidence={**good, "conversions": 4}),
        ]
        for act in cases:
            self.assertEqual(self.verdict(act)[0], "ASK", act)

    def test_the_approval_expires(self):
        conf = config()
        conf["bounded"]["expires_on"] = "2026-12-27"
        self.assertEqual(self.verdict(conf=conf)[0], "ASK")

    def test_daily_limit_cooldown_and_unconfirmed_results(self):
        self.assertEqual(self.verdict(ledger=[entry("applied", change_id=str(i), entity_id=str(i)) for i in range(3)])[0], "ASK")
        self.assertEqual(self.verdict(ledger=[entry("applied", 25, change_id=str(i), entity_id=str(i)) for i in range(3)])[0], "ALLOW")
        self.assertEqual(self.verdict(ledger=[entry("applied", 48, entity_id="991")])[0], "ASK")
        self.assertEqual(self.verdict(ledger=[entry("applied", 24 * 8, entity_id="991")])[0], "ALLOW")
        for status in ("applying", "unknown"):
            self.assertEqual(self.verdict(ledger=[entry(status, 900, entity_id="991")])[0], "BLOCK")
        settled = [entry("applying", 900, entity_id="991"), entry("failed", 899, entity_id="991")]
        self.assertEqual(self.verdict(ledger=settled)[0], "ALLOW")
        self.assertEqual(self.verdict(ledger=[entry("applied", 900, change_id="c1")])[0], "BLOCK")

    def test_confirming_or_reviewing_is_not_another_change(self):
        old = {"change_id": "x", "entity_id": "x"}
        for later in (entry("applied", 1, **old), entry("applied", 1, reviewed=True, **old)):
            ledger = [entry("applying", 34, **old), later] + [entry("applied", 2, change_id=str(i), entity_id=str(i)) for i in range(2)]
            self.assertEqual(self.verdict(ledger=ledger)[0], "ALLOW")
        undone = [entry("applied", 24 * 9, change_id="y", entity_id="991"), entry("rolled_back", 24, change_id="y", entity_id="991")]
        self.assertEqual(self.verdict(ledger=undone)[0], "ASK")
        proposed = [entry("proposed", 24 * 9, change_id="y", entity_id="991"), entry("applied", 24, change_id="y", entity_id="991")]
        self.assertEqual(self.verdict(ledger=proposed)[0], "ASK")

    def test_increases_need_results_on_target_and_a_weekly_limit(self):
        conf = config()
        conf["bounded"].update(allow=["increase_budget"], max_increase_pct=20, max_weekly_increase=12)
        good = {**action()["evidence"], "conversions": 6}
        up = action(action="increase_budget", before=50, after=58, shared_budget=False, evidence=good)
        self.assertEqual(self.verdict(up, conf)[0], "ALLOW")
        self.assertEqual(self.verdict({**up, "evidence": {**good, "conversions": 4}}, conf)[0], "ASK")
        earlier = entry("applied", 72, action="increase_budget", before=30, after=35)
        self.assertEqual(self.verdict(up, conf, [earlier])[0], "ASK")

    def test_roas_goals_use_value(self):
        conf = config(goal={"metric": "roas", "target": 4, "break_even": 2.5})
        weak = {**action()["evidence"], "conversions": 3, "conversion_value": 300}
        self.assertEqual(self.verdict(action(evidence=weak), conf)[0], "ALLOW")
        self.assertEqual(self.verdict(action(evidence={**weak, "conversion_value": 600}), conf)[0], "ASK")
        self.assertEqual(self.verdict(conf=conf)[0], "ASK")

    def test_rejects_unsafe_configs(self):
        for field, value in (("allow", ["delete_campaign"]), ("max_decrease_pct", 60), ("approved_by", ""), ("expires_on", "2027-12-22"),
                             ("cooldown_days", 0), ("max_actions_per_day", True), ("allow", ["increase_budget"])):
            conf = config()
            conf["bounded"][field] = value
            self.assertTrue(guard.validate(conf), field)
        self.assertTrue(guard.validate(config(goal=None)))
        self.assertTrue(guard.validate(config(goal={"metric": "cpa", "target": 60, "break_even": 55})))
        mixed = config()
        mixed["accounts"].append({**copy.deepcopy(mixed["accounts"][0]), "account_id": "2", "currency": "USD"})
        self.assertTrue(guard.validate(mixed))
        for broken in (None, [], {}, {"version": 1, "mode": "bounded", "accounts": [None]}):
            self.assertTrue(guard.validate(broken))

    def test_command_line_exit_codes_and_ledger(self):
        with tempfile.TemporaryDirectory() as folder:
            conf, ledger = Path(folder, "c.json"), Path(folder, "l.jsonl")
            data = config()
            today = datetime.now(timezone.utc).date()
            data["bounded"].update(approved_on=str(today), expires_on=str(today + timedelta(days=30)))
            conf.write_text(json.dumps(data))
            fresh = action(evidence={**action()["evidence"], "start": str(today - timedelta(days=33)), "end": str(today - timedelta(days=4))})

            def run(*args, body=fresh):
                return subprocess.run([sys.executable, str(SKILL / "scripts" / "guard.py"), *args], input=json.dumps(body), capture_output=True, text=True)

            both = ("--config", str(conf), "--ledger", str(ledger))
            self.assertEqual(run("check", *both).returncode, 0)
            self.assertEqual(run("record", "--ledger", str(ledger), "--status", "applying").returncode, 0)
            self.assertEqual(run("check", *both).returncode, 4)
            self.assertEqual(len(json.loads(run("due", "--ledger", str(ledger)).stdout)), 1)
            run("record", "--ledger", str(ledger), "--status", "applied", "--ref", "op-1")
            self.assertEqual(json.loads(run("due", "--ledger", str(ledger)).stdout), [])
            self.assertEqual(run("check", *both, body={**fresh, "change_id": "c2"}).returncode, 3)
            self.assertEqual(json.loads(run("due", "--ledger", str(ledger), "--days", "0").stdout)[0]["ref"], "op-1")
            self.assertEqual(json.loads(run("due", *both, "--days", "0").stdout), [])
            self.assertEqual(run("record", "--ledger", str(ledger), "--status", "applied", "--change-id", "c1", "--result", "kept").returncode, 0)
            self.assertEqual(json.loads(run("due", "--ledger", str(ledger), "--days", "0").stdout), [])
            self.assertEqual(run("record", "--ledger", str(ledger), "--status", "applied", "--change-id", "nope").returncode, 2)
            self.assertEqual(run("check", *both, body={"action": "pause_ad"}).returncode, 2)
            self.assertEqual(run("check", *both, body={**fresh, "action": "decrease_budget", "before": 10, "after": 12}).returncode, 2)
            ledger.write_text("broken\n")
            self.assertEqual(run("check", *both).returncode, 2)


class AdsMath(unittest.TestCase):
    def test_break_even(self):
        self.assertEqual(ads_math.breakeven(80, 40, 10), {"break_even_cpa": 32.0, "break_even_roas": 2.5, "target_cpa": 24.0, "target_roas": 3.33})

    def test_zero_conversions(self):
        self.assertEqual(ads_math.zero(99, 3)["clicks_for_95pct"], 99)
        self.assertIn("real signal", ads_math.zero(99, 3)["reading"])
        self.assertIn("chance", ads_math.zero(98, 3)["reading"])

    def test_cost_against_break_even(self):
        bad = ads_math.cost(1240, 3, 80)
        self.assertEqual((bad["cpa"], bad["needed_to_break_even"], bad["reading"]), (413.33, 16, "costs more than break-even"))
        self.assertAlmostEqual(ads_math.cost(110, 0, 55)["chance_if_at_break_even_pct"], 13.5)
        self.assertIn("not proven", ads_math.cost(110, 0, 55)["reading"])
        self.assertIn("not proven", ads_math.cost(50000, 1000, 55)["reading"])

    def test_pacing_compare_and_sample(self):
        self.assertEqual(ads_math.pacing(3000, 1200, 30, 10), {"planned_to_date": 1000.0, "forecast": 3600.0, "daily_from_now": 90.0})
        self.assertAlmostEqual(ads_math.compare(900, 27, 880, 44)["p_value"], 0.0312, places=3)
        self.assertIn("too few", ads_math.compare(100, 1, 100, 6)["reading"])
        self.assertEqual(ads_math.sample(3, 20)["clicks_per_variant"], 13911)

    def test_invalid_input(self):
        for call in (lambda: ads_math.breakeven(80, 40, 40), lambda: ads_math.zero(10, 0), lambda: ads_math.pacing(1, 1, 30, 0), lambda: ads_math.compare(5, 6, 5, 1)):
            self.assertRaises(ValueError, call)


class SearchTerms(unittest.TestCase):
    CSV = ('Search terms report\n"1 Nov 2026 - 30 Nov 2026"\nSearch term,Match type,Clicks,Cost,Conv.\n'
           'free crm,Broad,20,"1,020.50",0\nfree crm template,Broad,10,30,0\nfree brandco login,Broad,5,20,0\nbest crm,Exact,9,40,2\n'
           '"Total: Search terms",,44,"1,110.50",2\n')

    def test_reads_exports_and_flags_phrases_to_review(self):
        rows = search_terms.read_rows(io.StringIO(self.CSV))
        result = search_terms.analyze(rows, ["free crm trial"], ["brandco"])
        self.assertEqual((result["searches"], result["cost"], result["conversions"]), (4, 1110.5, 2))
        found = {item["phrase"]: item for item in result["review"]}
        self.assertEqual(found["free"]["cost"], 1070.5)
        self.assertEqual(found["free"]["blocks_keywords"], ["free crm trial"])
        self.assertNotIn("crm", found)
        self.assertEqual(result["converting_not_a_keyword"][0]["term"], "best crm")
        guarded = search_terms.analyze(rows, (), ["brandco"], min_terms=1)["review"]
        self.assertTrue(next(i for i in guarded if "brandco" in i["examples"][0])["protected"])

    def test_campaigns_and_hidden_searches(self):
        rows = search_terms.read_rows(io.StringIO("Search term,Campaign,Clicks,Cost,Conversions\nfree crm,A,10,20,0\nfree crm app,B,5,9,0\n"))
        result = search_terms.analyze(rows, totals=(40, 100, 3))
        self.assertEqual(result["not_in_this_report"], {"clicks": 25, "cost": 71, "conversions": 3})
        self.assertEqual([(i["phrase"], i["campaigns"]) for i in result["review"]], [("free crm", ["A", "B"])])
        self.assertEqual(result["largest_without_conversions"][0]["term"], "free crm")

    def test_number_formats(self):
        for text, value in (("1,234.50", 1234.5), ("1.234,50", 1234.5), ("€ 12,5", 12.5), ("1,234", 1234), ("--", 0), ("", 0)):
            self.assertEqual(search_terms.amount(text), value, text)

    def test_needs_the_right_columns(self):
        self.assertRaises(ValueError, search_terms.read_rows, io.StringIO("a,b\n1,2\n"))


if __name__ == "__main__":
    unittest.main()
