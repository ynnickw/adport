import { report } from "./shared/report.mjs";
import { digest } from "./browser/digest.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { adport } from "./automation/activepieces/dist/index.js";
import { spendToday } from "./raycast/src/report.ts";
const data = {
  summary: {
    complete: true,
    groups: [
      { currency: "EUR", metrics: { spend: 0, roas: null } },
      { currency: "USD", metrics: { spend: 12, roas: 2 } },
    ],
  },
  warnings: [],
  errors: [],
  resolved_date_range: { start: "2026-12-25", end: "2026-12-25" },
};
test("Separate currencies and preserve unavailable returns", () => {
  assert.match(
    digest(data),
    /EUR 0.00 spent +· +ROAS N\/A\nUSD 12.00 spent +· +ROAS 2.00/,
  );
  assert.match(digest({ ...data, warnings: ["warning"] }), /Partial/);
});
const failed = [{ provider: "meta", message: "private" }];
const partial = {
  ...data,
  rows: [{ provider: "google" }],
  summary: { ...data.summary, complete: false },
  errors: failed,
};
const nothing = {
  ...partial,
  rows: [],
  summary: { complete: false, groups: [] },
};
const pieceReport = () =>
  adport
    .getAction("report")
    .run({ auth: { secret_text: "test" }, propsValue: { period: "today" } });
test("Failed platforms are named beside the results of the others", async (t) => {
  const bodies = [];
  let answer = partial;
  t.mock.method(globalThis, "fetch", async (_, request) => {
    bodies.push(JSON.parse(request.body));
    return Response.json(answer);
  });
  const text = digest(await report("test"));
  assert.match(text, /Partial report. Could not read meta/);
  assert.match(text, /USD 12.00 spent/);
  assert.doesNotMatch(text, /private/);
  const markdown = await spendToday("test");
  assert.match(markdown, /Partial report. Adport could not read meta/);
  assert.match(markdown, /USD  ·  12.00 spent/);
  assert.doesNotMatch(markdown, /private/);
  assert.deepEqual(await pieceReport(), partial);
  assert.deepEqual(
    bodies.map((body) => body.continue_on_error),
    [true, true, true],
  );
  answer = nothing;
  await assert.rejects(report("test").then(digest), /Could not read meta/);
  await assert.rejects(spendToday("test"), /could not read meta/);
  await assert.rejects(pieceReport(), /could not read meta/);
});
test("Errors blame the project key only when it was refused", async (t) => {
  let status;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "From the API." }, { status }),
  );
  for (const run of [report, spendToday]) {
    for (status of [401, 403])
      await assert.rejects(run("test"), /Check the project key/);
    status = 402;
    await assert.rejects(run("test"), { message: "From the API." });
    status = 502;
    await assert.rejects(run("test"), /connected platform is unavailable/);
  }
  t.mock.method(globalThis, "fetch", async () => {
    throw TypeError("fetch failed");
  });
  await assert.rejects(spendToday("test"), /not reachable/);
});
test("Today is the user's own date and is shown", async (t) => {
  const { TZ } = process.env;
  t.after(() => {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  });
  process.env.TZ = "America/Los_Angeles";
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T01:30Z") });
  t.mock.method(globalThis, "fetch", async (_, request) =>
    Response.json({
      ...data,
      resolved_date_range: JSON.parse(request.body).date_range,
    }),
  );
  assert.match(digest(await report("test")), /^2026-12-10 – 2026-12-10/);
  assert.match(await spendToday("test"), /^# Today · 2026-12-10/);
});
test("Read-only adapters and destinations", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-13T00:15Z") });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    calls.push([String(url), request]);
    return Response.json({ ...data, rows: [] });
  });
  Object.assign(process.env, {
    ADPORT_API_KEY: "test",
    DISCORD_BOT_TOKEN: "fake",
    DISCORD_CHANNEL_ID: "123456789012345678",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "fake",
    ADPORT_SOURCE: "test",
  });
  await report("test");
  await pieceReport();
  await import("./discord/daily.mjs");
  await import("./supabase/sync.mjs");
  assert.equal(calls.length, 8);
  for (const i of [0, 1, 2, 4, 5, 6]) {
    const [url, req] = calls[i];
    assert.equal(url, "https://app.adport.dev/api/v1/tools/report");
    assert.equal(req.headers.Authorization, "Bearer test");
  }
  const range = (i) => JSON.parse(calls[i][1].body).date_range;
  assert.equal(range(1), "today");
  assert.equal(range(2), "yesterday");
  assert.equal(
    JSON.parse(calls[3][1].body).components[0].components[0].style,
    5,
  );
  const [embed] = JSON.parse(calls[3][1].body).embeds;
  assert.equal(embed.color, 0xff6b00);
  assert.deepEqual(
    embed.fields.map((field) => field.name),
    ["EUR", "USD"],
  );
  assert.ok(embed.fields[0].value.includes("**0.00** spent"));
  assert.ok(embed.fields[1].value.includes("ROAS **2.00**"));
  // 12 December has not ended yet west of UTC.
  const days = ["2026-12-09", "2026-12-10", "2026-12-11"];
  assert.deepEqual(
    [4, 5, 6].map(range),
    days.map((day) => ({ start: day, end: day })),
  );
  assert.deepEqual(
    JSON.parse(calls[7][1].body).map(({ source, day }) => [source, day]),
    days.map((day) => ["test", day]),
  );
  data.summary.complete = false;
  await assert.rejects(import("./supabase/sync.mjs?partial"), /incomplete/);
  assert.equal(calls.length, 9);
});
