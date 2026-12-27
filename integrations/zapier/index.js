const request = async (z, bundle, path, body) => {
  const response = await z.request({
    url: "https://app.adport.dev/api/v1/" + path,
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + bundle.authData.apiKey,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  response.throwForStatus();
  return response.json;
};
const perform = async (z, bundle) => {
  const date_range = bundle.inputData.period;
  if (!["today", "yesterday", "last_7_days"].includes(date_range))
    throw new Error("Choose a reporting period.");
  const {
    summary,
    warnings,
    resolved_date_range: range,
  } = await request(z, bundle, "tools/report", {
    ...require("./report.json"),
    date_range,
  });
  return {
    start: range.start,
    end: range.end,
    complete: summary.complete && !warnings.length,
    warning_count: warnings.length,
    totals: summary.groups.map(({ currency, metrics }) => ({
      currency,
      spend: metrics.spend,
      conversions: metrics.conversions,
      conversion_value: metrics.conversion_value,
      roas: metrics.roas,
    })),
  };
};
module.exports = {
  flags: { cleanInputData: false },
  version: require("./package.json").version,
  platformVersion: require("zapier-platform-core").version,
  authentication: {
    type: "custom",
    fields: [
      {
        key: "projectLabel",
        label: "Project Label",
        type: "string",
        required: true,
        helpText:
          "Use the project name shown in [Adport](https://app.adport.dev/dashboard). The API key determines project access.",
      },
      {
        key: "apiKey",
        label: "API Key",
        type: "password",
        required: true,
        helpText:
          "Create a read-only project key with tools:read in [Adport Developer settings](https://app.adport.dev/dashboard/developer).",
      },
    ],
    test: async (z, bundle) => {
      await request(z, bundle, "accounts");
      return { connected: true };
    },
    connectionLabel: "Adport – {{bundle.authData.projectLabel}}",
  },
  creates: {
    get_report: {
      key: "get_report",
      noun: "Advertising Report",
      display: {
        label: "Get Advertising Report",
        description:
          "Retrieves advertising spend, conversions and return on ad spend grouped by currency.",
      },
      operation: {
        perform,
        inputFields: [
          {
            key: "period",
            label: "Period",
            required: true,
            default: "yesterday",
            choices: {
              today: "Today",
              yesterday: "Yesterday",
              last_7_days: "Last 7 Days",
            },
          },
        ],
        sample: {
          start: "2026-01-01",
          end: "2026-01-01",
          complete: true,
          warning_count: 0,
          totals: [
            {
              currency: "USD",
              spend: 25,
              conversions: 2,
              conversion_value: 50,
              roas: 2,
            },
          ],
        },
      },
    },
  },
};
