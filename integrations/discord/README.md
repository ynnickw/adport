# Adport for Discord

The official Adport app's `/adport` command replies privately with setup help
and a link to the signed-in approvals dashboard. It never reads your reports.
Installing the public app does not schedule deliveries. For automated reports,
use a bot you control and configure your scheduler as follows.

## Daily Discord digest

Install your bot in a private server with View Channel, Send Messages and Embed Links in
one authorized channel. Set DISCORD_CHANNEL_ID, DISCORD_BOT_TOKEN and
ADPORT_API_KEY in a scheduler secret store. Schedule `node integrations/discord/daily.mjs`
once per day after provider reporting settles. Each invocation posts once,
including on reruns. The digest contains yesterday's spend, ROAS, conversions and conversion value by currency and a
link to review changes. It names platforms that could not be read. If no
platform returns data, the job fails without a post. No message content intent or incoming commands needed.

For a container scheduler, run these commands from the repository root. The smoke
test uses synthetic inputs with networking disabled and sends no messages.

```sh
cd integrations
docker build -f discord/Dockerfile -t adport-discord:local .
docker run --rm --network none --read-only \
  -v "$PWD/discord/smoke.mjs:/app/discord/smoke.mjs:ro" \
  adport-discord:local node discord/smoke.mjs
```

Schedule the image's default command only for an authorized destination.
Inject the three variables at runtime. The image runs as an unprivileged
user and exits after one digest. Disable automatic retries if duplicate
messages are unacceptable.
