import { Button, Checkbox, Input } from '@/components/ui/controls';
import { db } from '@/lib/db';
import { configured } from '@/lib/slack/service';

export async function SlackReports({ project, status }: { project: string; status: unknown }) {
  if (!configured()) return null;
  const [row] = await db()`select id, team_name, channel_name, currency, threshold, last_daily, delivery_status
    from private.slack_reports where organization_id = ${project}`;
  const error = status === 'limit' ? 'Enter both a positive amount and a three-letter currency, or clear both.' :
    status === 'conflict' ? 'That channel or project is already connected. Disconnect first to change the destination.' :
    status === 'failed' ? 'Slack wasn’t connected. Check your project and try again.' : null;
  return <section className="settings-section" id="slack">
    <div className="settings-section-head"><h2>Slack reports</h2></div>
    {error && <p role="alert" className="field-error">{error}</p>}
    <form method="post" action="/api/slack" className="settings-list">
      {row && <input type="hidden" name="installation" value={row.id} />}
      <input type="hidden" name="project" value={project} />
      <div className="settings-row"><div className="settings-row-copy">
        <strong>{row ? row.teamName + ' · ' + row.channelName : 'Daily advertising summary'}</strong>
        <p className="settings-note">Yesterday’s spend, conversions and ROAS by currency, starting at 08:00 UTC. Anyone in the channel can use /adport today or /adport yesterday.</p>
        {row && <p className="settings-note">Daily delivery: {row.deliveryStatus ?? 'Waiting for first report'}</p>}
      </div></div>
      <div className="settings-row">
        <div className="settings-row-copy"><strong>Daily spend alert</strong>
          <p className="settings-note">Flag spending at or above this amount in the report. Leave both fields blank to disable.</p></div>
        <label className="field">Currency<Input name="currency" placeholder="USD" maxLength={3} pattern="[A-Za-z]{3}" defaultValue={row?.currency ?? ''} /></label>
        <label className="field">Amount<Input type="number" name="threshold" min="0.01" step="0.01" placeholder="500" defaultValue={row?.threshold ?? ''} /></label>
      </div>
      <div className="settings-row">
        {!row && <label><Checkbox name="consent" required /> Share totals for all accounts in this project with everyone in the selected channel, including guests. Choose a private channel.</label>}
        <Button type="submit" className="button" name="action" value={row ? 'save' : 'connect'}>{row ? 'Save alert' : 'Add to Slack'}</Button>
        {row && <Button type="submit" className="button danger" formNoValidate name="action" value="disconnect">Disconnect Slack</Button>}
      </div>
    </form>
  </section>;
}
