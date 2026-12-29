const test = require("node:test");
const assert = require("node:assert/strict");
const app = require("./index");
const run = app.creates.get_report.operation.perform;
const bundle = {
  authData: { apiKey: "test" },
  inputData: { period: "last_7_days" },
};
const client = (check, json) => ({
  request: async (req) => {
    assert.equal(req.headers.Authorization, "Bearer test");
    assert.equal(req.redirect, "error");
    check(req);
    return { throwForStatus() {}, json };
  },
});
test("credential check never returns account details", async () => {
  const z = client(
    (r) => {
      assert.equal(r.method, "GET");
      assert.equal(r.url, "https://app.adport.dev/api/v1/accounts");
    },
    { accounts: [{ id: "private" }] },
  );
  assert.deepEqual(await app.authentication.test(z, bundle), {
    connected: true,
  });
});
test("preserves currency boundaries, missing values and warnings", async () => {
  const z = client(
    (r) => {
      assert.equal(r.method, "POST");
      assert.equal(r.url, "https://app.adport.dev/api/v1/tools/report");
      assert.deepEqual(JSON.parse(r.body), {
        date_range: "last_7_days",
        level: "account",
        metrics: ["spend", "conversions", "conversion_value", "roas"],
        limit: 1000,
      });
    },
    {
      summary: {
        complete: true,
        groups: [
          { currency: "EUR", metrics: { spend: 0, roas: null } },
          { currency: "USD", metrics: { spend: 5, roas: 2 } },
        ],
      },
      warnings: ["partial"],
      resolved_date_range: { start: "2026-01-01", end: "2026-01-07" },
    },
  );
  const v = await run(z, bundle);
  assert.equal(v.complete, false);
  assert.equal(v.warning_count, 1);
  assert.deepEqual(
    v.totals.map((x) => [x.currency, x.spend, x.roas]),
    [
      ["EUR", 0, null],
      ["USD", 5, 2],
    ],
  );
});
test("rejects unknown periods before requesting data", () =>
  assert.rejects(
    run({}, { ...bundle, inputData: { period: "unknown" } }),
    /period/,
  ));
test("fails closed on access error", () =>
  assert.rejects(
    run(
      {
        request: async () => ({
          throwForStatus() {
            throw Error("403");
          },
        }),
      },
      bundle,
    ),
    /403/,
  ));
