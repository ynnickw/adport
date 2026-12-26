import { report, digest } from "../browser/report.mjs";
const { ADPORT_API_KEY, DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !/^\d{16,20}$/.test(DISCORD_CHANNEL_ID))
  throw Error("Configure a Discord bot token and channel ID.");
const content =
  "**Adport · Yesterday**\n" +
  digest(await report(ADPORT_API_KEY, "yesterday"));
if (content.length > 2000) throw Error("Digest exceeds one Discord message.");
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
      content,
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
