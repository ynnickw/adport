'use client';

import { useState } from 'react';
import { PiCaretDown } from 'react-icons/pi';
import { Button, Checkbox, Input } from '@/components/ui/controls';
import { IntegrationIdentity } from './identity';
import styles from './integrations.module.css';

type Installation = {
  id: string; teamName: string; channelName: string; currency: string | null;
  threshold: number | string | null; deliveryStatus: string | null;
};

export function SlackSetup({ project, status, installation }: {
  project: string; status: string; installation?: Installation;
}) {
  const error = status === 'limit' ? 'Enter a currency and a positive amount, or clear both fields.' :
    status === 'conflict' ? 'That channel or project is already connected. Disconnect first to change the destination.' :
    status === 'failed' ? 'Slack wasn’t connected. Check your project and try again.' : null;
  const [open, setOpen] = useState(Boolean(error) || status === 'setup');
  const delivery = installation?.deliveryStatus;
  return <div id="slack" className={'settings-row ' + styles.row}>
    <IntegrationIdentity id="slack" name="Slack">
      {installation ? <>
        {installation.teamName} · {installation.channelName} · {delivery === 'failed'
          ? <span className="field-error">Last delivery failed</span>
          : delivery === 'sent' ? 'Last report sent' : delivery === 'sending' ? 'Sending report' : 'Waiting for first report'}
      </> : 'Send daily spend, conversions and ROAS to a Slack channel.'}
    </IntegrationIdentity>
    <Button type="button" className={'button secondary small ' + styles.actions}
      aria-expanded={open} aria-controls="slack-setup" onClick={() => setOpen(!open)}>
      {installation ? 'Manage Slack' : 'Set up Slack'} <PiCaretDown aria-hidden="true" />
    </Button>
    <div id="slack-setup" hidden={!open} className={styles.setup}>
      <form method="post" action="/api/slack">
        <input type="hidden" name="project" value={project} />
        {installation && <input type="hidden" name="installation" value={installation.id} />}
        <p className="settings-note">Reports cover yesterday by currency and start at 08:00 UTC. Channel members can also use <code>/adport today</code> or <code>/adport yesterday</code>.</p>
        <div className={styles.alert}>
          <div className="settings-row-copy"><strong>Daily spend alert</strong>
            <p className="settings-note">Flag spend at or above this amount. Leave both fields blank to turn alerts off.</p>
          </div>
          <label className="field">Currency<Input name="currency" placeholder="USD" maxLength={3} pattern="[A-Za-z]{3}" defaultValue={installation?.currency ?? ''} /></label>
          <label className="field">Amount<Input name="threshold" type="number" inputMode="decimal" min="0.01" max="1000000000000" step="0.01" placeholder="500" defaultValue={installation?.threshold ?? ''} /></label>
        </div>
        {error && <p role="alert" className="field-error">{error}</p>}
        <div className={styles.footer}>
          {installation ? <Button className="button secondary danger" type="submit" formNoValidate name="action" value="disconnect">Disconnect Slack</Button>
            : <label><Checkbox name="consent" required />Share totals for all accounts in this project with everyone in the selected channel, including guests. Choose a private channel.</label>}
          <Button type="submit" className="button" name="action" value={installation ? 'save' : 'connect'}>{installation ? 'Save alert' : 'Add to Slack'}</Button>
        </div>
      </form>
    </div>
  </div>;
}
