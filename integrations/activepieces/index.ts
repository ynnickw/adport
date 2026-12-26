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
  description: "Return account metrics and currency totals.",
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
      }),
    });
    if (!response.ok) throw Error("Adport HTTP " + response.status);
    return response.json();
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
