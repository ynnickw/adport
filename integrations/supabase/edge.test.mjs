import assert from "node:assert/strict";
import test from "node:test";
import { handleSync } from "./functions/adport-sync/handler.mjs";

const settings = {
  ADPORT_CRON_SECRET: "a".repeat(48),
  ADPORT_SOURCE: "example",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_example" }),
  ADPORT_API_KEY: "read-only",
};
const env = { get: (name) => settings[name] };
const run = (token = settings.ADPORT_CRON_SECRET, method = "POST") =>
  handleSync(
    new Request("https://example.test", {
      method,
      headers: { "x-adport-cron": token },
    }),
    env,
  );

test("only scheduled POSTs may start a sync", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail());
  assert.equal((await run("", "GET")).status, 405);
  assert.equal((await run("")).status, 403);
  assert.equal((await run("b".repeat(48))).status, 403);
  assert.equal(fetch.mock.callCount(), 0);
});

test("sync three days in one upsert, never return account data", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, req) => {
    if (String(url).startsWith("https://app.adport.dev/")) {
      assert.equal(req.headers.Authorization, "Bearer read-only");
      return Response.json({
        summary: { complete: true },
        warnings: [],
        rows: [{ account: "private" }],
      });
    }
    assert.equal(
      String(url),
      "https://example.supabase.co/rest/v1/adport_daily",
    );
    assert.equal(req.headers.apikey, "sb_secret_example");
    assert.equal(req.headers.Authorization, undefined);
    assert.equal(JSON.parse(req.body).length, 3);
    return new Response(null, { status: 201 });
  });
  assert.deepEqual(await (await run()).json(), { days: 3 });
  assert.equal(fetch.mock.callCount(), 4);
});

test("abort partial reports before any database writes", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ summary: { complete: false }, warnings: ["private"] }),
  );
  const result = await run();
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error: "Daily sync failed" });
  assert.equal(fetch.mock.callCount(), 1);
});
