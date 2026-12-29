"""Read-only Hermes adapter for Adport's report tool."""
import json
from http.client import HTTPSConnection

PERIODS = ["today", "yesterday", "last_7_days", "last_30_days", "this_month"]


def report(args, **kwargs):
    from agent.secret_scope import get_secret

    key = get_secret("ADPORT_API_KEY")
    period = args.get("period", "today")
    if not key or period not in PERIODS:
        return json.dumps({"error": "Check ADPORT_API_KEY and the report period."})
    client = HTTPSConnection("app.adport.dev", timeout=45)
    try:
        body = json.dumps({"date_range": period, "level": "account", "limit": 1000,
                           "metrics": ["spend", "conversions", "conversion_value", "roas"]})
        client.request("POST", "/api/v1/tools/report", body,
                       {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        response = client.getresponse()
        if response.status != 200:
            return json.dumps({"error": f"Adport returned HTTP {response.status}"})
        result = json.load(response)
        return json.dumps({k: result[k] for k in ("summary", "resolved_date_range", "warnings")})
    except (OSError, ValueError, KeyError):
        return json.dumps({"error": "Could not read the Adport report."})
    finally:
        client.close()


def register(ctx):
    ctx.register_tool(name="adport_report", toolset="adport", handler=report, schema={
        "name": "adport_report",
        "description": "Read Adport spend and ROAS. Keep currencies separate and flag incomplete reports.",
        "parameters": {"type": "object", "properties": {"period": {"type": "string", "enum": PERIODS}},
                       "additionalProperties": False}})
