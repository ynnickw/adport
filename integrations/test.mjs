import assert from "node:assert/strict";
import test from "node:test";
import { report, digest } from "./browser/report.mjs";
import { Adport } from "./n8n/Adport.node.js";
import { adport } from "./activepieces/dist/index.js";
const data = {
  summary: {
    complete: true,
    groups: [
      { currency: "EUR", metrics: { spend: 0, roas: null } },
      { currency: "USD", metrics: { spend: 12, roas: 2 } },
    ],
  },
  warnings: [],
  resolved_date_range: { start: "2026-12-25", end: "2026-12-25" },
};
test("Separate currencies and preserve unavailable returns", () => {
  assert.match(
    digest(data),
    /EUR 0.00 spent +· +ROAS N\/A\nUSD 12.00 spent +· +ROAS 2.00/,
  );
  assert.match(digest({ ...data, warnings: ["warning"] }), /Partial/);
});
test("Read-only adapters and destinations", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    calls.push([String(url), request]);
    return Response.json(data);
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
  await adport
    .getAction("report")
    .run({ auth: { secret_text: "test" }, propsValue: { period: "today" } });
  await import("./discord/daily.mjs");
  await import("./supabase/sync.mjs");
  assert.equal(calls.length, 6);
  for (const i of [0, 1, 2, 4]) {
    const [url, req] = calls[i];
    assert.equal(url, "https://app.adport.dev/api/v1/tools/report");
    assert.equal(req.headers.Authorization, "Bearer test");
    assert.equal(
      JSON.parse(req.body).date_range,
      i < 2 ? "today" : "yesterday",
    );
  }
  assert.equal(
    JSON.parse(calls[3][1].body).components[0].components[0].style,
    5,
  );
  assert.equal(JSON.parse(calls[5][1].body).day, "2026-12-25");
  data.summary.complete = false;
  await assert.rejects(import("./supabase/sync.mjs?partial"), /incomplete/);
  assert.equal(calls.length, 7);
});
test("n8n pairs every input", async () => {
  const [rows] = await new Adport().execute.call({
    getInputData: () => [{}, {}],
    getNodeParameter: () => "today",
    helpers: {
      httpRequestWithAuthentication: async (name, options) => {
        assert.equal(name, "adportApi");
        assert.equal(options.body.date_range, "today");
        return data;
      },
    },
  });
  assert.equal(rows[1].pairedItem.item, 1);
});
