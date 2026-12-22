# Alerts and scheduled reports

Adport Cloud can email you when a metric passes your limit, and send performance reports on a schedule. Open **Alerts & reports** in the dashboard, or ask your connected assistant, for example: "Email me when Google Ads CPA goes above €40."

Alerts and reports only read data. An alert never changes a campaign.

## Alerts

Select **New alert** and choose an account or campaign, a metric, a threshold and a time window. For your first alert you can also start with **Daily spend limit**, **High CPA** or **Low ROAS**. Check the dates in the preview and expand **Send to** to choose project members.

Select an alert or report name to edit it. The **…** menu lets you pause, resume or delete it. At your plan limit, pause an active item to free up a slot or select **Compare plans**.

| Setting | What it does |
| --- | --- |
| Metric | Spend, conversions, conversion value, clicks, impressions, CPA, ROAS, CPC, CPM or CTR. Your platform must report it. |
| Condition | Above or below your limit. A value equal to the limit does not trigger. |
| Time window | The last 1, 3, 7, 14 or 30 complete days, or today so far. |
| Time zone | Use the time zone of the ad account, so days match the platform. |
| Conversion delay (days) | Conversion metrics skip the latest complete day by default, because conversions can arrive late. Choose 0 to 14 days. |
| Minimum spend | For ratios such as CPA, wait until this much was spent. |

A day counts as complete three hours after it ends in the chosen time zone. **Today so far** only works for totals going above a limit, because an unfinished day would make any "below" alert trigger every morning.

A CPA alert also triggers when more than your limit was spent without any conversion. CPA itself is then shown as N/A.

### Emails you get

- One email when the alert triggers, with the value, your limit and the exact dates checked.
- One email when it recovers. Nothing in between, even if the problem lasts for weeks.
- If a value moves back and forth around your limit, at most one trigger email in 24 hours. A **Today so far** alert can trigger once per day.
- Editing or pausing an alert closes its open incident without an email.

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

Reports use the same comparison as the [weekly briefing](weekly-review.md): spend, conversions, CPA and clicks per account, plus campaigns with spend and no tracked conversions. Accounts and currencies are never added together. Values a platform does not report are shown as N/A.

If a platform is temporarily unavailable, Adport tries again for up to two hours. Then it sends the report marked **incomplete** and names the missing accounts. An account that needs a new sign-in is reported as missing right away. Choose a day from 1 to 28 for monthly reports.

## Who gets the emails

Only members of the project can receive them. Adport checks membership and access again right before it sends. People who leave the project stop receiving emails, and disabled accounts are no longer read.

Owners, admins and editors can create, change, pause and delete alerts and reports. Viewers can see them and stop their own emails. Every alert and report email has a link to manage it and a link to stop it. If the last recipient stops, it is paused.

## Use an assistant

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

After a downgrade the oldest ones keep running. The others show **Over plan limit** and continue when there is room.

## Operate it

Set these server variables:

- `CRON_SECRET`: at least 32 random characters.
- `SES_REGION`, `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY`: the Amazon SES region and an IAM key that is only allowed to use `ses:SendEmail`. The SES account needs production access in that region, or it can only send to verified addresses.
- `EMAIL_FROM`: the sender, for example `Adport <notifications@example.org>`. Verify its domain in the same SES region.

If one of the email values is missing, alerts are checked but no email is sent. The dashboard then shows a notice.

Apply `20261222120000_alerts_and_scheduled_reports.sql` before deploying the code.

Vercel calls `/api/monitoring/run` hourly at minute 5. Elsewhere, call it every hour yourself:

```sh
curl --fail --silent --show-error --max-time 300 \
  --header "Authorization: Bearer ${CRON_SECRET:?}" \
  https://ads.example.org/api/monitoring/run
```

One run takes at most about five minutes. Work that does not fit stays due for the next run. Overlapping or repeated calls do not send an email twice, because due items and emails are claimed in the database. There is one exception: if the connection to SES breaks after SES accepted an email, Adport cannot know and sends it again. The response counts checks, reports and emails. It returns HTTP 500 if Adport itself failed; an unavailable ad platform is only counted. Logs contain the platform and the kind of failure, never account data.
