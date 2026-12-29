# Adport reporting API for Zapier

The production base URL is `https://app.adport.dev/api/v1`. The integration uses two endpoints. Requests use HTTPS and the header `Authorization: Bearer <project-key>`. The key is a secret. Never include it in a URL, action input or support request.

## Authentication and scope

In [Developer settings](https://app.adport.dev/dashboard/developer), select a project and create an API key with `tools:read`. Enable reporting and the desired providers. Leave write access off. Enter the key only in Zapier's authentication form. The connection label is descriptive and cannot change the project's scope. Revoking a key in Developer settings invalidates the connection.

## GET /accounts

No parameters or request body. Zapier calls this endpoint to test a credential. A successful response is a JSON object with an `accounts` array and an `errors` array. The action does not retain or output these account records. An empty workspace can authenticate before connecting an advertising account.

## POST /tools/report

Send `Content-Type: application/json`. Example request body for **Get Advertising Report**:

```json
{
  "date_range": "yesterday",
  "level": "account",
  "limit": 1000,
  "metrics": ["spend", "conversions", "conversion_value", "roas"]
}
```

The Period field accepts `today`, `yesterday` (default), or `last_7_days`. The remaining fields are fixed by the action. Connect and enable an ad account to retrieve performance metrics. No campaign changes are made.

Example response excerpt with fictional data:

```json
{
  "resolved_date_range": {"start": "2026-01-01", "end": "2026-01-01"},
  "summary": {
    "complete": true,
    "groups": [
      {"currency": "USD", "metrics": {"spend": 25, "conversions": 2, "conversion_value": 50, "roas": 2}}
    ]
  },
  "warnings": [],
  "errors": []
}
```

The action returns start and end dates, a warning count, a completeness flag and totals grouped by currency. It omits raw account rows. Spend and conversion value are currency amounts. ROAS is a ratio. A null value is unavailable. Keep currencies separate. The action marks the result incomplete if the summary is incomplete or warnings are present. Filter on `complete` before sending totals downstream.

## Errors

Non-success HTTP responses stop the Zapier action. The JSON error response contains an `error` message. For authentication or permission errors, check the key, project scope and reporting access. For missing provider connections, connect an account in the project dashboard. For rate limits, wait before retrying. See [reporting semantics](https://docs.adport.dev/reporting-semantics) and [support](https://adport.dev/support).
