#!/usr/bin/env python3
"""Small, exact calculations for ad decisions. No network, no dependencies.

  ads_math.py breakeven --order-value 80 --margin 40 [--profit 10]
  ads_math.py cost      --spend 1240 --conversions 3 --break-even 80
  ads_math.py zero      --clicks 60 --cvr 3
  ads_math.py pacing    --budget 3000 --spend 1200 --days 30 --elapsed 10
  ads_math.py compare   --clicks-a 900 --conv-a 27 --clicks-b 880 --conv-b 44
  ads_math.py sample    --cvr 3 --lift 20

Percentages are entered as numbers: 40 means 40%.
"""
import argparse
import json
import math
import sys


def breakeven(order_value, margin, profit=0):
    if order_value <= 0 or not 0 < margin <= 100 or not 0 <= profit < margin:
        raise ValueError("order value must be above 0, margin 0 to 100, and profit below the margin")
    keep = (margin - profit) / 100
    return {
        "break_even_cpa": round(order_value * margin / 100, 2), "break_even_roas": round(100 / margin, 2),
        "target_cpa": round(order_value * keep, 2), "target_roas": round(1 / keep, 2),
    }


def zero(clicks, cvr):
    """How surprising are zero conversions if the true conversion rate is cvr?"""
    if clicks < 0 or not 0 < cvr < 100:
        raise ValueError("clicks must be 0 or more and cvr between 0 and 100")
    chance = (1 - cvr / 100) ** clicks
    return {
        "chance_of_zero_pct": round(chance * 100, 1),
        "clicks_for_95pct": math.ceil(math.log(0.05) / math.log(1 - cvr / 100)),
        "reading": "zero conversions are a real signal" if chance <= 0.05 else "zero conversions can still be chance",
    }


def cost(spend, conversions, break_even):
    """How surprising are so few conversions if the true CPA is at break-even?"""
    if spend <= 0 or conversions < 0 or break_even <= 0:
        raise ValueError("spend and break-even must be above 0, conversions 0 or more")
    expected = spend / break_even
    chance = math.fsum(math.exp(k * math.log(expected) - expected - math.lgamma(k + 1)) for k in range(conversions + 1))
    return {
        "cpa": round(spend / conversions, 2) if conversions else None, "needed_to_break_even": math.ceil(expected - 1e-9),
        "chance_if_at_break_even_pct": round(min(chance, 1) * 100, 1),
        "reading": "costs more than break-even" if chance <= 0.05 else "not proven to cost more than break-even",
    }


def pacing(budget, spend, days, elapsed):
    if budget < 0 or spend < 0 or not 28 <= days <= 31 or not 0 < elapsed <= days:
        raise ValueError("check the budget, the spend and the number of complete days")
    left = days - elapsed
    return {
        "planned_to_date": round(budget * elapsed / days, 2), "forecast": round(spend / elapsed * days, 2),
        "daily_from_now": round(max(0, budget - spend) / left, 2) if left else None,
    }


def compare(clicks_a, conv_a, clicks_b, conv_b):
    """Two-sided z-test for two conversion rates."""
    if min(clicks_a, clicks_b) <= 0 or not 0 <= conv_a <= clicks_a or not 0 <= conv_b <= clicks_b:
        raise ValueError("conversions must be between 0 and the number of clicks")
    a, b = conv_a / clicks_a, conv_b / clicks_b
    pooled = (conv_a + conv_b) / (clicks_a + clicks_b)
    error = math.sqrt(pooled * (1 - pooled) * (1 / clicks_a + 1 / clicks_b))
    p = math.erfc(abs(a - b) / error / math.sqrt(2)) if error else 1.0
    enough = min(conv_a, conv_b, clicks_a - conv_a, clicks_b - conv_b) >= 5
    return {
        "cvr_a_pct": round(a * 100, 2), "cvr_b_pct": round(b * 100, 2), "p_value": round(p, 4),
        "reading": "too few conversions to compare" if not enough else "likely a real difference" if p < 0.05 else "no clear difference",
    }


def sample(cvr, lift):
    """Clicks for each variant: 95% confidence, 80% power."""
    base, target = cvr / 100, cvr / 100 * (1 + lift / 100)
    if not 0 < base < 1 or not 0 < target < 1 or lift == 0:
        raise ValueError("cvr and the lifted cvr must be between 0 and 100, and lift must not be 0")
    spread = base * (1 - base) + target * (1 - target)
    return {"clicks_per_variant": math.ceil((1.959964 + 0.841621) ** 2 * spread / (target - base) ** 2)}


COMMANDS = {
    "breakeven": (breakeven, {"order_value": float, "margin": float, "profit": (float, 0)}),
    "cost": (cost, {"spend": float, "conversions": int, "break_even": float}),
    "zero": (zero, {"clicks": int, "cvr": float}),
    "pacing": (pacing, {"budget": float, "spend": float, "days": int, "elapsed": int}),
    "compare": (compare, {"clicks_a": int, "conv_a": int, "clicks_b": int, "conv_b": int}),
    "sample": (sample, {"cvr": float, "lift": float}),
}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, (_, fields) in COMMANDS.items():
        command = commands.add_parser(name)
        for field, kind in fields.items():
            optional = isinstance(kind, tuple)
            command.add_argument("--" + field.replace("_", "-"), type=kind[0] if optional else kind, required=not optional, default=kind[1] if optional else None)
    args = vars(parser.parse_args(argv))
    try:
        print(json.dumps(COMMANDS[args.pop("command")][0](**args), indent=2))
        return 0
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
        return 2


if __name__ == "__main__":
    sys.exit(main())
