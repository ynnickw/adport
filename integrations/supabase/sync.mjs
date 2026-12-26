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
const data = await report(ADPORT_API_KEY, "yesterday");
const { start, end } = data.resolved_date_range;
if (!data.summary.complete || data.warnings.length || !start || start !== end)
  throw Error("Review incomplete report before syncing.");
const response = await fetch(new URL("/rest/v1/adport_daily", url), {
  method: "POST",
  redirect: "error",
  headers: {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
    "Content-Type": "application/json",
    Prefer: "resolution=merge-duplicates,return=minimal",
  },
  body: JSON.stringify({
    source: ADPORT_SOURCE,
    day: start,
    report: data,
    synced_at: new Date().toISOString(),
  }),
});
if (!response.ok) throw Error("Supabase HTTP " + response.status);
