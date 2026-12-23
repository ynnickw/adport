'use client';

import { useState, type ReactNode } from 'react';
import { PiRobot } from 'react-icons/pi';
import { Button, Textarea } from '@/components/ui/controls';
import { CopyButton } from '@/components/ui/copy-button';
import { Dialog } from '@/components/ui/dialog';

export function SetupButton({ saving = false, primary = false, onClick }: { saving?: boolean; primary?: boolean; onClick: () => void }) {
  return <Button type="button" className={`button ${primary ? '' : 'secondary '}small monitoring-assistant`} disabled={saving}
    onClick={event => { event.currentTarget.focus({ preventScroll: true }); onClick(); }}>
    <PiRobot aria-hidden="true" />Set up with your agent
  </Button>;
}

export function AgentPromptDialog({ prompt, intro, help, icon, backLabel, onBack, children }: {
  prompt: string; intro: string; help: string; icon: ReactNode; backLabel: string; onBack: () => void; children: ReactNode;
}) {
  const [copyFailed, setCopyFailed] = useState(false);
  return <Dialog title="Set up with your agent" className="monitoring-dialog monitoring-prompt" onClose={onBack}>
    <div className="monitoring-fields">
      <p className="monitoring-prompt-intro">{intro}</p>
      <div className="monitoring-preview">{icon}<div>{children}</div></div>
      <div className="first-answer">
        <p className="first-answer-help">{help}</p>
        <details open={copyFailed}><summary>View setup prompt</summary>
          {copyFailed ? <p role="status">Couldn’t copy automatically. Select the prompt and copy it manually.</p> : null}
          <Textarea aria-label="Setup prompt" readOnly rows={7} value={prompt} onFocus={event => event.target.select()} />
        </details>
      </div>
    </div>
    <footer><div className="modal-actions">
      <Button type="button" className="button secondary" onClick={onBack}>{backLabel}</Button>
      <CopyButton primary inline label="Copy setup prompt" value={prompt} onCopyFailure={() => setCopyFailed(true)} />
    </div></footer>
  </Dialog>;
}
