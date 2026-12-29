import {
  createAction,
  createPiece,
  PieceAuth,
  Property,
} from "@activepieces/pieces-framework";
const auth = PieceAuth.SecretText({
  displayName: "Read-only project key",
  required: true,
});
const report = createAction({
  name: "report",
  displayName: "Get ad performance",
  description:
    "Return account metrics and currency totals. Check that summary.complete is true before you use them.",
  auth,
  props: {
    period: Property.StaticDropdown({
      displayName: "Period",
      required: true,
      options: {
        options: [
          { label: "Today", value: "today" },
          { label: "Yesterday", value: "yesterday" },
          { label: "Last 7 days", value: "last_7_days" },
        ],
      },
    }),
  },
  async run({ auth, propsValue }) {
    const response = await fetch("https://app.adport.dev/api/v1/tools/report", {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + auth.secret_text,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        date_range: propsValue.period,
        level: "account",
        metrics: ["spend", "conversions", "conversion_value", "roas"],
        limit: 1000,
        continue_on_error: true,
      }),
    });
    if (!response.ok) throw Error("Adport HTTP " + response.status);
    const data = (await response.json()) as {
      rows: unknown[];
      errors: { provider: string }[];
    };
    if (data.errors.length && !data.rows.length)
      throw Error(
        "No ad performance. Adport could not read " +
          [...new Set(data.errors.map(({ provider }) => provider))].join(", ") +
          ". Check the connections in Adport.",
      );
    return data;
  },
});
export const adport = createPiece({
  displayName: "Adport",
  logoUrl:
    "https://raw.githubusercontent.com/ynnickw/adport/main/apps/cloud/app/icon.svg",
  authors: ["ynnickw"],
  auth,
  actions: [report],
  triggers: [],
});
