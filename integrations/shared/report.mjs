// The user's own date. The API's "today" is the UTC date.
function today() {
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
  return { start: date, end: date };
}
async function failure(response) {
  if ([401, 403].includes(response.status))
    return "Check the project key and its read access.";
  const { error } =
    response.status < 500 ? await response.json().catch(() => ({})) : {};
  return (
    error ?? "Adport or a connected platform is unavailable. Try again later."
  );
}
export async function report(key, period = today()) {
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
      continue_on_error: true,
      metrics: ["spend", "conversions", "conversion_value", "roas"],
    }),
  });
  if (!response.ok) throw Error(await failure(response));
  return response.json();
}
