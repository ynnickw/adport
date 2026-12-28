# Adport for Zapier

Connect a project using a dedicated **tools:read** key from
[Developer settings](https://app.adport.dev/dashboard/developer).
Name the connection after the project so you can distinguish multiple keys.

Choose Schedule by Zapier as the trigger, then **Adport → Get Advertising
Report**. Pick Today, Yesterday or Last 7 Days. Add a filter that checks
`complete` is true before using the totals. Each line item represents a
currency group. Keep currencies separate and treat a missing ROAS as unavailable.
An empty list means there were no rows for that period.

The credential test reads the accessible accounts. The action requests an
account report, then returns the dates, completeness, warning count and grouped
metrics. Account names and IDs are omitted from the action output. Only share
the resulting totals with authorized recipients.

## Publisher workflow

In this directory run `npm ci`, `npm test`, `npm run validate` and
`npm run build`. The local validator checks the schema. For publication, use
the authenticated Zapier CLI to link the existing integration or register a
new one, run `npx zapier-platform validate --fail-for-publishing`, then upload
the build for private testing. Test authentication and a report with an
authorized project before requesting public review. Keep deployment keys
outside the repository.
