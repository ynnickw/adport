import { report } from "../browser/report.mjs";
const { ADPORT_API_KEY, DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !/^\d{16,20}$/.test(DISCORD_CHANNEL_ID))
  throw Error("Configure a Discord bot token and channel ID.");
const {
  summary,
  resolved_date_range: range,
  errors,
  warnings,
} = await report(ADPORT_API_KEY, "yesterday");
const failed = [...new Set(errors.map((e) => e.provider))].join(", ");
if (failed && !summary.groups.length)
  throw Error(
    "No spend data. Could not read " +
      failed +
      ". Check the connections in Adport.",
  );
const partial = Boolean(failed || warnings.length || !summary.complete);
const format = (n) => (Number.isFinite(n) ? n.toFixed(2) : "N/A");
const fields = summary.groups.map(({ currency, metrics }, index) => ({
  name: currency || "Unknown currency · group " + (index + 1),
  value: [
    "**" + format(metrics.spend) + "** spent",
    "ROAS **" + format(metrics.roas) + "**",
    "Conversions **" + format(metrics.conversions) + "**",
    "Value **" + format(metrics.conversion_value) + "**",
  ].join("   ·   "),
}));
const embed = {
  title: "Adport · Yesterday",
  color: partial ? 0xe59521 : 0xff6b00,
  description: [
    range.start === range.end ? range.start : range.start + " – " + range.end,
    failed
      ? "Partial report. Could not read " + failed + ". Check Adport."
      : partial
        ? "Partial report or provider warning. Check Adport before acting."
        : "",
    fields.length ? "" : "No reported spend data.",
  ]
    .filter(Boolean)
    .join("\n"),
  fields,
};
if (
  fields.length > 25 ||
  embed.description.length > 4096 ||
  embed.title.length +
    embed.description.length +
    fields.reduce((n, f) => n + f.name.length + f.value.length, 0) >
    6000
)
  throw Error("Digest exceeds one Discord embed.");
const response = await fetch(
  "https://discord.com/api/v10/channels/" + DISCORD_CHANNEL_ID + "/messages",
  {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bot " + DISCORD_BOT_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      embeds: [embed],
      allowed_mentions: { parse: [] },
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 5,
              label: "Review and approve or decline",
              url: "https://app.adport.dev/dashboard/approvals",
            },
          ],
        },
      ],
    }),
  },
);
if (!response.ok) throw Error("Discord HTTP " + response.status);
