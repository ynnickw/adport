export async function report(key, period = "today") {
  if (!key) throw Error("Enter a read-only project key.");
  const response = await fetch("https://app.adport.dev/api/v1/tools/report", {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(45000),
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      level: "account",
      date_range: period,
      limit: 1000,
      metrics: ["spend", "conversions", "conversion_value", "roas"],
    }),
  });
  if (!response.ok)
    throw Error(
      "Report unavailable (HTTP " +
        response.status +
        "). Check the project key and read access.",
    );
  return response.json();
}
export function digest({ summary, warnings, resolved_date_range: range }) {
  const number = (x) => (Number.isFinite(x) ? x.toFixed(2) : "N/A");
  return [
    range.start + " – " + range.end,
    ...(!summary.complete || warnings.length
      ? ["Partial report or provider warning. Check Adport before acting."]
      : []),
    ...summary.groups.map(
      ({ currency, metrics: m }, i) =>
        (currency || "Unknown currency · group " + (i + 1)) +
        " " +
        number(m.spend) +
        " spent   ·   ROAS " +
        number(m.roas),
    ),
    ...(!summary.groups.length ? ["No reported spend data."] : []),
  ].join("\n");
}
