import { report } from "../browser/report.mjs";
export async function syncDaily({
  ADPORT_API_KEY,
  ADPORT_SOURCE,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_SECRET_KEYS,
}) {
  const secret = JSON.parse(SUPABASE_SECRET_KEYS || "{}").default;
  const apiKey = secret || SUPABASE_SERVICE_ROLE_KEY;
  const url = new URL(SUPABASE_URL);
  if (
    !/^https:\/\/[a-z0-9]+\.supabase\.co\/$/.test(url.href) ||
    !apiKey ||
    !ADPORT_SOURCE
  )
    throw Error(
      "Set a hosted Supabase project URL, server key and unique project source.",
    );
  // A date has ended in every time zone 12 hours after it ends in UTC. Three dates
  // per run also pick up late data and a missed run.
  const synced_at = new Date().toISOString();
  const rows = [];
  for (const daysAgo of [3, 2, 1]) {
    const day = new Date(
      Date.parse(synced_at) - (daysAgo * 24 + 12) * 3_600_000,
    )
      .toISOString()
      .slice(0, 10);
    const data = await report(ADPORT_API_KEY, { start: day, end: day });
    if (!data.summary.complete || data.warnings.length)
      throw Error("Review incomplete report for " + day + " before syncing.");
    rows.push({ source: ADPORT_SOURCE, day, report: data, synced_at });
  }
  const response = await fetch(new URL("/rest/v1/adport_daily", url), {
    method: "POST",
    redirect: "error",
    headers: {
      apikey: apiKey,
      ...(secret ? {} : { Authorization: "Bearer " + apiKey }),
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw Error("Supabase HTTP " + response.status);
  return rows.length;
}
