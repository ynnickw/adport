import { report } from "../browser/report.mjs";
const {
  ADPORT_API_KEY,
  ADPORT_SOURCE,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
} = process.env;
const url = new URL(SUPABASE_URL);
if (
  !/^https:\/\/[a-z0-9]+\.supabase\.co\/$/.test(url.href) ||
  !SUPABASE_SERVICE_ROLE_KEY ||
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
  const day = new Date(Date.now() - (daysAgo * 24 + 12) * 3_600_000)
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
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
    "Content-Type": "application/json",
    Prefer: "resolution=merge-duplicates,return=minimal",
  },
  body: JSON.stringify(rows),
});
if (!response.ok) throw Error("Supabase HTTP " + response.status);
