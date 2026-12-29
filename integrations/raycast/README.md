# Adport

Run **Check Ad Spend** to see today's ad spend and return on ad spend for the accounts connected to your [Adport](https://adport.dev) project. Totals are grouped by currency.

> **An Adport account is required.** The Free plan covers up to 2 active ad accounts, with no credit card required. Paid plans support more accounts. [Compare Adport plans and pricing](https://www.adport.dev/pricing).

## Setup

1. Connect an advertising account in Adport.
2. Open [Developer settings](https://app.adport.dev/dashboard/developer) and create a project key with read access only. Leave write access off.
3. Paste the key into the extension's password preference.

The command sends the key to app.adport.dev to request the report. Today is the date on your computer, and the view shows it. The command displays N/A when a metric is unavailable and names platforms that could not be read. The **Review Changes** action opens the Adport dashboard, where you can inspect pending changes before deciding whether to apply them.

## Development

Run `npm ci` and `npm run dev` in this directory. Before store submission, verify that `npx ray profile` matches the author in `package.json`, then run `npx ray lint` and `npx ray publish`.

See [privacy](https://adport.dev/privacy) and [support](https://adport.dev/support).
