exports.Adport = class Adport {
  description = {
    displayName: "Adport",
    name: "adport",
    group: ["transform"],
    version: 1,
    description: "Get advertising performance by currency",
    defaults: { name: "Adport" },
    inputs: ["main"],
    outputs: ["main"],
    credentials: [{ name: "adportApi", required: true }],
    properties: [
      {
        displayName: "Period",
        name: "period",
        type: "options",
        options: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
          { name: "Last 7 Days", value: "last_7_days" },
        ],
        default: "yesterday",
      },
    ],
  };
  async execute() {
    const rows = [];
    for (let i = 0; i < this.getInputData().length; i++) {
      const json = await this.helpers.httpRequestWithAuthentication.call(
        this,
        "adportApi",
        {
          url: "https://app.adport.dev/api/v1/tools/report",
          method: "POST",
          body: {
            date_range: this.getNodeParameter("period", i),
            level: "account",
            metrics: ["spend", "conversions", "conversion_value", "roas"],
            limit: 1000,
          },
          json: true,
          disableFollowRedirect: true,
        },
      );
      rows.push({ json, pairedItem: { item: i } });
    }
    return [rows];
  }
};
