#!/usr/bin/env python3
"""Find words and phrases that waste money across many searches.

  search_terms.py terms.csv [--keywords keywords.txt] [--protect "brand,product"] [--min-cost 50]
                  [--campaign "Name"] [--totals CLICKS,COST,CONVERSIONS]

The CSV needs a search term, cost, clicks and conversions column. Common Google Ads
and Microsoft Advertising column names are recognized. Costs must be in currency
units, not micros. keywords.txt holds one active keyword on each line. Negatives work
for one campaign or ad group, so use --campaign for each one. --totals takes the campaign's
own totals and shows how much of it this report explains.

The output is a list to review, not a list to exclude. Read the example searches first.
"""
import argparse
import csv
import json
import re
import sys
from collections import defaultdict

COLUMNS = {
    "term": ("search term", "search_term", "search query", "searchquery", "term"),
    "cost": ("cost", "spend"),
    "clicks": ("clicks",),
    "conversions": ("conversions", "conv.", "conv"),
}


def amount(text):
    """Read 1,234.50 and 1.234,50. A lone separator before three digits counts as thousands."""
    text = re.sub(r"[^\d.,-]", "", str(text or ""))
    if not re.search(r"\d", text):
        return 0.0
    if "," in text and "." in text:
        decimal = max(text.rfind(","), text.rfind("."))
        text = re.sub(r"[.,]", "", text[:decimal]) + "." + text[decimal + 1:]
    elif re.fullmatch(r"-?\d{1,3}(,\d{3})+", text):
        text = text.replace(",", "")
    else:
        text = text.replace(",", ".")
    return float(text)


def tokens(text):
    return re.findall(r"[^\W_]+(?:['’-][^\W_]+)*", text.lower())


def read_rows(handle):
    lines = list(csv.reader(handle))
    for index, line in enumerate(lines):  # Google exports start with title lines
        names = [cell.strip().lower().lstrip("﻿") for cell in line]
        found = {key: next((names.index(n) for n in options if n in names), None) for key, options in COLUMNS.items()}
        if None not in found.values():
            break
    else:
        raise ValueError("no header row with search term, cost, clicks and conversions")
    where = names.index("campaign") if "campaign" in names else None
    rows = []
    for line in lines[index + 1:]:
        if len(line) <= max(found.values()):
            continue
        term = line[found["term"]].strip()
        if not term or term.lower().startswith("total"):
            continue
        name = line[where].strip() if where is not None and where < len(line) else ""
        rows.append((term, *(amount(line[found[key]]) for key in ("cost", "clicks", "conversions")), name))
    return rows


def analyze(rows, keywords=(), protect=(), min_cost=0.0, min_terms=2, totals=None):
    grams = defaultdict(lambda: {"cost": 0.0, "clicks": 0.0, "conversions": 0.0, "terms": {}, "campaigns": set()})
    for term, cost, clicks, conversions, campaign in rows:
        words = tokens(term)
        for gram in {" ".join(words[i:i + size]) for size in (1, 2, 3) for i in range(len(words) - size + 1)}:
            entry = grams[gram]
            entry["cost"] += cost
            entry["clicks"] += clicks
            entry["conversions"] += conversions
            entry["terms"][term] = entry["terms"].get(term, 0) + cost
            entry["campaigns"].add(campaign)
    contains = lambda text, gram: f" {gram} " in f" {' '.join(tokens(text))} "
    review, seen = [], set()
    for gram, entry in sorted(grams.items(), key=lambda item: -len(item[0])):
        if entry["conversions"] > 0 or entry["cost"] < min_cost or len(entry["terms"]) < min_terms:
            continue
        if frozenset(entry["terms"]) in seen:  # a longer, safer phrase covers exactly these searches
            continue
        seen.add(frozenset(entry["terms"]))
        guarded = [word for word in protect if contains(word, gram) or any(contains(term, " ".join(tokens(word))) for term in entry["terms"])]
        review.append({
            "phrase": gram, "cost": round(entry["cost"], 2), "clicks": round(entry["clicks"]), "searches": len(entry["terms"]),
            "campaigns": sorted(entry["campaigns"] - {""}), "examples": sorted(entry["terms"], key=entry["terms"].get, reverse=True)[:3],
            "blocks_keywords": [word for word in keywords if contains(word, gram)][:5], "protected": guarded,
        })
    review.sort(key=lambda item: (-item["cost"], len(item["phrase"])))
    converting = sorted((r for r in rows if r[3] > 0), key=lambda r: -r[3])
    known = {" ".join(tokens(word)) for word in keywords}
    wasted = sorted((r for r in rows if r[3] == 0 and r[1] >= max(min_cost, 0.01)), key=lambda r: -r[1])
    summary = {"clicks": sum(r[2] for r in rows), "cost": sum(r[1] for r in rows), "conversions": sum(r[3] for r in rows)}
    return {
        "searches": len(rows), "cost": round(summary["cost"], 2), "clicks": round(summary["clicks"]), "conversions": round(summary["conversions"], 2),
        "not_in_this_report": {key: round(total - summary[key], 2) for key, total in zip(("clicks", "cost", "conversions"), totals)} if totals else None,
        "review": review, "largest_without_conversions": [{"term": r[0], "cost": r[1], "clicks": round(r[2]), "campaign": r[4]} for r in wasted[:10]],
        "converting_not_a_keyword": [{"term": t, "cost": c, "conversions": v} for t, c, _, v, _ in converting if " ".join(tokens(t)) not in known][:20] if keywords else None,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("csv")
    parser.add_argument("--keywords")
    parser.add_argument("--protect", default="")
    parser.add_argument("--min-cost", type=float, default=0.0)
    parser.add_argument("--min-terms", type=int, default=2)
    parser.add_argument("--campaign")
    parser.add_argument("--totals", help="campaign clicks, cost and conversions, for example 1410,3120.50,22")
    parser.add_argument("--limit", type=int, default=30)
    args = parser.parse_args(argv)
    try:
        with open(args.csv, encoding="utf-8-sig", newline="") as handle:
            rows = read_rows(handle)
        if args.campaign:
            rows = [row for row in rows if row[4] == args.campaign]
            if not rows:
                raise ValueError(f"no rows for campaign {args.campaign}")
        totals = [float(part) for part in args.totals.split(",")] if args.totals else None
        if totals and len(totals) != 3:
            raise ValueError("--totals needs clicks,cost,conversions with a dot for decimals")
        keywords = []
        if args.keywords:
            with open(args.keywords, encoding="utf-8-sig") as handle:
                keywords = [line.strip().strip('[]"+') for line in handle if line.strip()]
        result = analyze(rows, keywords, [w.strip() for w in args.protect.split(",") if w.strip()], args.min_cost, args.min_terms, totals)
        result["review"] = result["review"][:args.limit]
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0
    except (OSError, ValueError) as error:
        print(json.dumps({"error": str(error)}))
        return 2


if __name__ == "__main__":
    sys.exit(main())
