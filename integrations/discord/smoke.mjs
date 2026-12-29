import assert from "node:assert/strict";

Object.assign(process.env, {
  ADPORT_API_KEY: "fake-project-key",
  DISCORD_BOT_TOKEN: "fake-bot-token",
  DISCORD_CHANNEL_ID: "123456789012345678",
});

let calls = 0;
globalThis.fetch = async (url, options) => {
  calls++;
  assert.equal(options.redirect, "error");
  assert.equal(options.method, "POST");
  const body = JSON.parse(options.body);
  if (calls === 1) {
    assert.equal(url, "https://app.adport.dev/api/v1/tools/report");
    assert.equal(options.headers.Authorization, "Bearer fake-project-key");
    assert.equal(body.date_range, "yesterday");
    return Response.json({
      rows: [{ account_id: "private-identifier" }],
      resolved_date_range: { start: "2026-01-01", end: "2026-01-01" },
      warnings: ["private-warning"],
      errors: [{ provider: "meta", message: "private-error" }],
      summary: {
        complete: false,
        groups: [{ currency: "EUR", metrics: { spend: 10, roas: null } }],
      },
    });
  }
  assert.equal(
    url,
    "https://discord.com/api/v10/channels/123456789012345678/messages",
  );
  assert.equal(options.headers.Authorization, "Bot fake-bot-token");
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.content, undefined);
  const [embed] = body.embeds;
  assert.equal(embed.color, 0xe59521);
  assert.match(embed.description, /Partial report. Could not read meta/);
  assert.equal(embed.fields[0].name, "EUR");
  assert.ok(embed.fields[0].value.includes("**10.00** spent"));
  assert.ok(embed.fields[0].value.includes("ROAS **N/A**"));
  assert.doesNotMatch(options.body, /private-|fake-/);
  assert.equal(
    body.components[0].components[0].url,
    "https://app.adport.dev/dashboard/approvals",
  );
  return Response.json({});
};
await import("./daily.mjs");
assert.equal(calls, 2);
console.log("Discord digest smoke test passed");
