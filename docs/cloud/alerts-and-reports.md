# Alerts and scheduled reports

Open **Alerts & reports** in the dashboard to monitor a metric or schedule an email summary. You can also ask a connected assistant.

> Email me when my Google Ads cost per conversion goes above €40 over the last seven complete days.

Alerts and reports only read data. An alert never changes a campaign.

## Alerts

Select **New alert** and choose an account or campaign, a metric, a threshold and a time window. For your first alert, try **Daily spend limit**, **High CPA** or **Low ROAS**. To follow spend over a whole month, set a [monthly budget](project-brief.md#follow-monthly-budgets).

Check the dates in the preview and expand **Send to** to choose project members.

An alert or report without a name is named after its settings, and that name changes with them. Select an alert or report name to edit it. The **…** menu lets you pause, resume or delete it. At your plan limit, pause an active item to free up a slot or select **Compare plans**.

| Setting | What it does |
| --- | --- |
| Metric | Spend, conversions, conversion value, clicks, impressions, CPA, ROAS, CPC, CPM or CTR. Your platform must report it. |
| Condition | Above or below your limit. A value equal to the limit does not trigger. |
| Time window | The last 1, 3, 7, 14 or 30 complete days, or today so far. |
| Time zone | Use the time zone of the ad account, so days match the platform. |
| Conversion delay (days) | Conversion metrics skip the latest complete day by default, because conversions can arrive late. Choose 0 to 14 days. |
| Minimum spend | For ratios such as CPA, wait until this much was spent. |

A day counts as complete three hours after it ends in the chosen time zone. **Today so far** only works for totals going above a limit, because an unfinished day would make any "below" alert trigger every morning.

An alert for cost per conversion (CPA) above a threshold also triggers if spend exceeds that threshold without a conversion. CPA itself is then shown as N/A.

### Emails you get

- One email when the alert triggers, with the value, your limit and the exact dates checked.
- One email when it recovers. Nothing in between, even if the problem lasts for weeks.
- If a value moves back and forth around your limit, at most one trigger email in 24 hours. A **Today so far** alert can trigger once per day.
- Changing the condition or pausing the alert closes an open incident without a recovery email.

### When data is missing

A failed read is never treated as zero. If the platform is unavailable, limits requests or needs a new sign-in, the alert shows **Check failed** and keeps its state: it does not trigger or recover. Adport tries again after an hour, then waits longer after each further failure. After 24 hours without data you get one email that says which alerts cannot be checked.

If the platform reports no activity, the alert shows **No data** and also keeps its state.

## Scheduled reports

Select **New report** and choose all enabled ad accounts or a single account. The preview shows the next scheduled time and the two periods the report will compare.

| Frequency | Period | Compared with |
| --- | --- | --- |
| Daily | Yesterday | The day before |
| Weekly | Last 7 complete days | The 7 days before |
| Monthly | Last calendar month | The month before |

Reports compare spend, conversions, cost per conversion and clicks for each account. Weekly emails start with totals for each known currency and [notable campaign changes](weekly-review.md). Incomplete reports identify the missing accounts. Adport keeps different currencies separate and shows N/A for unavailable metrics.

If a platform is temporarily unavailable, Adport tries again for up to two hours. Each try only reads the accounts that are still missing. Then it sends the report marked **incomplete** and names the missing accounts.

If an account could be read but some of its results are missing, the email names them under **Some results are missing**. An account that needs a new sign-in, denies access or has too many campaigns is reported as missing right away. Choose a day from 1 to 28 for monthly reports.

## Who gets the emails

Only members of the project can receive them. Adport checks membership and access again right before it sends. People who leave the project stop receiving emails, and disabled accounts are no longer read.

Owners, admins and editors can create, change, pause and delete alerts and reports. Viewers can see them and stop their own emails. Every alert and report email has a link to manage it and a link to stop it. If the last recipient stops, it is paused.

## Use an assistant

Choose **New alert** or **New report**, or open an existing item. Select **Set up with your agent**. You can leave an alert threshold blank and ask your assistant to help choose one.

**View setup prompt** shows the draft, including the project, account selection and recipient emails. For a scheduled report, check the frequency, delivery time and time zone. A report covering all enabled accounts requires a connection with access to all platforms in the project.

Choose **Copy setup prompt** and paste it into an assistant connected to Adport through MCP with write access. Copying leaves your draft unsaved. Review the preview before confirming. When editing, the prompt includes the alert or schedule ID so your assistant can update the same item.

| Tool | Use |
| --- | --- |
| `alerts_list`, `scheduled_reports_list` | See rules, status and plan limits |
| `alert_save`, `scheduled_report_save` | Create, change, pause or resume |
| `alert_delete`, `scheduled_report_delete` | Delete |

Saving and deleting need a connection with write access, and show a [preview](../write-safety.md) before they apply. They do not wait for approval in the dashboard, because no ad account changes. Assistants connected with an API key must name the recipients.

## Plan limits

Limits count active alerts and reports across all projects of an organization. Paused ones are free.

| Plan | Active alerts | Alerts checked | Scheduled reports |
| --- | ---: | --- | ---: |
| Free | 1 | Once a day | 1 |
| Pro | 5 | Every 6 hours | 5 |
| Growth | 25 | Every hour | 25 |
| Business | 100 | Every hour | 100 |
| Enterprise | Unlimited | Every hour | Unlimited |

After a downgrade the oldest ones keep running. The others show **Over plan limit** and continue when there is room.

For a self-hosted dashboard, [configure email delivery and hourly checks](self-managed.md#email-alerts-and-scheduled-reports).
