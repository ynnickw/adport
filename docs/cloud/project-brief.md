# Project brief and monthly budgets

Open **Assistants → Project brief** to tell the team and connected assistants what success means for this project. Keep a separate [project per client](../projects-and-roles.md).

## Start from your accounts

After enabling accounts, connect an assistant and choose **Copy prompt**. The performance question uses the project brief when available. If the brief is empty, the prompt asks the assistant to discuss your goal and offer a draft for review. It grants no permission to save anything. To draft in Adport yourself, choose **Generate my brief** below the connection instructions or open **Assistants → Project brief**. Use **Copy first question** on the brief to start a read-only conversation later.

1. Optionally enter the final public HTTPS address for your site and paste a short client description or load a text or Markdown file. Leave out passwords and customer data. Adport reads the page title and description without following redirects.
2. Select **Create draft**. Open **Observed evidence** to check sources and missing data. Adport samples up to four enabled accounts, up to five campaigns and two creatives per account, and campaign results for the last 28 complete days. Landing links come from ads. Their pages are never opened automatically. Some platforms need a campaign or ad group to read ads.
3. Edit the proposed objective, priorities and background. The draft keeps existing values and can leave questions open. **Resume later** keeps the generated draft in this browser tab for this project and user. Closing the tab may lose the draft.
4. Select **Review changes** to compare the saved and proposed text. **Save brief** updates only the reviewed fields. It leaves campaigns, numeric goals, budgets, rules and permissions alone. If another editor saved first, start again from their revision.

For a longer document, use **Set up with your agent**. Copy the prompt to a connected assistant and provide the document there. Ask it to identify sources and unknowns before proposing a change. An assistant needs write access to prepare a save. Owners and admins approve monthly budgets and rules separately in the dashboard.

## Describe success

Choose new paying customers, qualified leads, profitable revenue, market validation, acquisition payback or another outcome. Describe a successful result and where you measure it. Naming Stripe, PostHog or a CRM does not verify a connection. Platform conversions can include repeat purchases. Add platform metrics and numeric targets under **Goals** when you have agreed on them.

For example, a mobile app team could choose first purchases from new customers and leave the target open. Its screenshot and competitor campaigns showed average daily budgets of €6 and €3. Save those as a dated observation, review holiday spend on January 2, and review the pilot on January 17. Neither observation sets a monthly cap or authorizes a budget change.

| Part | Who can change it with write access |
| --- | --- |
| Objective, priorities, background, working preferences, goals and notes | Project editors |
| Monthly budgets, alert recipients and enforced rules | Owners and admins |
| Assistant authority for ad changes | Owner in the signed-in dashboard |

## Keep decisions useful

Under **Notes**, record a decision, experiment, learning, reminder or restriction. Add evidence, a reason, an account, an entity and a review date as needed. For matching previews, enter the exact campaign or entity ID. Project-wide text is shared with everyone who can read the brief. Select an account to limit a note to its platform. **Restrictions are advisory.** Use **Rules for ad changes** to enforce a block.

The overview shows upcoming and overdue reviews in the project time zone. Use **Review note** to reschedule, resolve, supersede or reopen a note. Active structured items and dated reminders stay in the assistant's `in_scope` even when 50 newer notes exist. Plain dated notes remain searchable.

**Worth saving?** proposes decisions from recent applied campaign status, budget and experiment activity and invites you to record a learning after resolving an experiment. Check the evidence, edit the text, rationale and review date, then save or dismiss. Suggestions never edit the brief automatically. A reviewed suggestion stays reviewed across sessions. Asking again for an identical note while its preview is open reuses the same approval and deadline. Check related guidance before saving and supersede obsolete notes.

Open **Revision history** to compare a saved version against the current section. It lists the latest 40 previous versions from edits, status changes and deletions. Restoring requires the ordinary section permissions and a current revision. It saves a new change. Recovering a deleted note adds an active copy. Restoring cannot grant permissions or undo a campaign change.

## Check what an assistant can see

Open **Assistant access and reads**. The latest successful MCP `brief_get` for each visible active connection shows its time, brief, rules and notes revisions, and whether anything changed. A read confirms what Adport returned. It cannot prove the model acted on that information. Failed calls, setup checks, demo responses and dashboard previews do not count.

**Preview what your assistant sees** loads the current response for that connection, respecting its platform selection and any narrower filter on its last read. Owners and admins can inspect project keys and member connections. Other members can inspect their own connections. Project-wide guidance remains shared. A limited connection cannot see another platform's notes, goals, budget rows or the combined spend across platforms.

## Control assistant ad changes

The owner can select **Manage access** under **Assistant access and reads**. The setting applies to current and future write-enabled assistants and API keys for this project. Existing read-only connections stay read-only. Stronger project policies and provider permissions still apply.

| Setting | What the assistant can do |
| --- | --- |
| Use project approvals (default) | Follow the existing [approval policy](../approving-changes.md) with no delegated actions |
| Read and recommend | Read results and suggest ad changes without issuing new ad previews |
| Preview only | Prepare changes for a signed-in person to approve in the dashboard |
| Delegate a campaign pause | Preview and apply a pause for one exact campaign within the grant. Other ad changes require dashboard approval |

To delegate, select an enabled account, enter the exact campaign ID, set a shared limit of 1–10 attempts per rolling 24 hours and choose an expiry within 30 days. Review the account, campaign, limit and expiry before confirming. For example, one attempt shared by two assistants lets only the first claim proceed that day. A timeout uses the attempt. Check the platform and History before requesting another preview.

**Revoke pause** immediately returns future assistant changes to preview only. Expiry has the same effect. Replacing a grant keeps the rolling count. Neither can withdraw an attempt already sent. To return to the project's ordinary approvals, explicitly choose that setting. A person can still review an open preview in the dashboard.

Only the shared `campaign_set_status` tool with `paused` qualifies, where the enabled platform connection supports it. Native tools, bulk changes, activations, budget edits, ad group changes, analytics and unsupported providers cannot use a pause grant. This control does not change approvals for project notes, media or monitoring.

## Follow monthly budgets

Set a budget for all platforms, one platform or one ad account. A budget counts the enabled accounts that report in its currency. Adport never converts currencies, and it says when accounts in another currency are left out.

Open a budget row to see the daily average, daily target and last check. The marker on the bar shows how much of the month has passed.

| Value | Meaning |
| --- | --- |
| Spent | Spend since the first day of the month, including today |
| Daily average | Average of the last seven complete days |
| Projected | Spent plus the daily average for the rest of the month |
| Daily target | What each remaining day may spend to land on the budget |

| Status | When |
| --- | --- |
| On track | The projection is between 90% and 105% of the budget |
| Heading over | The projection is above 105% |
| Behind | The projection is below 90%, from the seventh day of the month |
| Over budget | More than the budget is already spent |
| Check failed | An account could not be read. The last reading stays visible |

Adport reads spend every six hours, and once a day on the Free plan. **Check now** reads it right away. If one account of a budget cannot be read, you see no new total, because an incomplete one would look too low.

Projects with many accounts can need more than one run. Until the first check is complete, the budget shows **Checking**.

Months follow the time zone you set with the budgets. Use the time zone of your ad accounts. Only owners and admins can change it, because it also decides when a date without changes starts and ends.

### Emails about budgets

Choose project members under **Budget alerts**. They get one email when a budget is heading over, one when it is behind and one when it is used up. Each is sent at most once per month for the same amount, even if the pace moves back and forth. If spend cannot be read for 24 hours, they get one email about that.

For a daily limit or a CPA limit, use [alerts](alerts-and-reports.md).

### Stop increases that go over a budget

Every preview that raises a budget says when it would push the month over plan. With **Block increases that would exceed the monthly budget**, Adport rejects the change instead.

- A higher daily budget counts for every remaining day of the month, together with increases that already went live in the last seven days.
- Increases that are being applied at the same moment count too, so two of them cannot exceed the budget together.
- If there is no spend reading from the last 48 hours, or Adport does not know the currency of the account, a blocked project rejects increases until the budget can be checked.
- Lowering a budget and pausing are always possible.

Adport cannot predict everything. These changes only get a notice: a budget on a new campaign, a lifetime budget, and activating a campaign while the month is still within budget. Once the month is projected to go over, blocking also covers activation.

## Set rules for ad changes

Adport checks the rules when a change is previewed and again right before it is applied. A change that breaks a rule is rejected, whoever approves it.

- **Blocked words** match whole words or phrases regardless of case. Adport checks headlines, descriptions and other ad text in the request. It cannot read text inside images and videos, or in a post that already exists.
- **Campaign names** must match the pattern you set. In `DE_*_Search`, the `*` stands for any text. The rule also applies when you rename a campaign.
- **Change freezes** prevent edits during a sale or holiday. You can still pause ads and lower budgets.

> [!NOTE]
> The rules cover changes made through Adport. Someone who works directly in Google Ads or Meta Ads Manager is not affected, and Adport never pauses a campaign on its own.

The rules add to your [approval limits](../approving-changes.md#the-default-limits). They do not replace them.

## Use an assistant

| Tool | Use |
| --- | --- |
| `brief_get` | Read the brief with the current budget pace, or search the notes |
| `brief_save` | Change the objective, priorities, background, working instructions or goals |
| `brief_rules_save` | Propose budgets, rules and the time zone they use. An owner or admin approves them in the dashboard |
| `brief_note_add`, `brief_note_delete` | Keep or remove a decision |
| `brief_note_update` | Change the status or review date using the note ID and version |

Each change shows a [preview](../write-safety.md) first. If someone else changed the brief in the meantime, the assistant has to read it again, so nobody's edit is overwritten.

A connection that is limited to some platforms only sees goals and budgets for those platforms and for the whole project. It cannot change the ones for the whole project. It learns when a change would exceed the budget for all platforms, but not how much the others spend.

The brief is available on every plan. The local command line has no project brief.
