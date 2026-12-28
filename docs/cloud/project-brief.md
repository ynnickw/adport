# Project brief and monthly budgets

Record goals, monthly budgets, rules and decisions for a client once. Every assistant connected to the project reads them before it works on the ads.

Open **Project brief** in the dashboard, or ask a connected assistant.

> Read our project brief. Which campaigns miss their goals this month, and what would you change without going over budget?

Each project has one brief. If you manage several clients, keep one [project per client](../projects-and-roles.md).

## Fill it in

Select **Set up with your agent**, copy the prompt and paste it into an assistant connected to Adport through MCP with write access. Add the documents you have, such as the client's briefing or media plan. The assistant asks for what is missing and shows every value before it is saved.

You can also fill in each part yourself:

| Part | What it is for | Who can edit |
| --- | --- | --- |
| Background | What the business sells, to whom, and how you like to work | Editors |
| Goals | Targets such as a CPA of at most €40, for the project, a platform or an account | Editors |
| Notes | Decisions and results with their date | Editors |
| Monthly budgets | What may be spent per calendar month | Owners and admins |
| Rules for ad changes | Words, campaign names and dates that Adport enforces | Owners and admins |

Goals guide your assistants. They do not block changes. Budgets and rules do, so an assistant can only propose them: an owner or admin approves the proposal in the dashboard.

> [!IMPORTANT]
> Everyone in the project and every connected assistant can read the brief. Do not enter passwords or personal data of your client's customers.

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
| `brief_save` | Change the background, working instructions or goals |
| `brief_rules_save` | Propose budgets, rules and the time zone they use. An owner or admin approves them in the dashboard |
| `brief_note_add`, `brief_note_delete` | Keep or remove a decision |

Each change shows a [preview](../write-safety.md) first. If someone else changed the brief in the meantime, the assistant has to read it again, so nobody's edit is overwritten.

A connection that is limited to some platforms only sees goals and budgets for those platforms and for the whole project. It cannot change the ones for the whole project. It learns when a change would exceed the budget for all platforms, but not how much the others spend.

The brief is available on every plan. The local command line has no project brief.
