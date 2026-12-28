'use client';

import { useState } from 'react';
import { PiCopy, PiX } from 'react-icons/pi';
import { AgentIdentityLogo, assistantSetup } from '@/app/dashboard/agents/agent-setup-guide';
import { DashboardLink as Link } from '../dashboard/dashboard-navigation';
import { Button, Textarea } from '../ui/controls';
import { ScrollRow } from '../ui/scroll-row';
import { CopyButton } from '../ui/copy-button';
import { useToast } from '../ui/toast';
import { useDismissed } from '../ui/use-dismissed';
import { assistantQuestions } from './assistant-prompt';

/** One quiet line of prompts for people whose assistant is already connected. */
export function AskAssistant({ projectId, userId, projectName, clientName, providers, verified, lastRead }: {
  projectId?: string; userId: string; projectName: string; clientName: string | null; providers?: string[]; verified: boolean; lastRead?: string;
}) {
  const [dismissed, dismiss] = useDismissed(`adport:prompts-dismissed:${userId}`);
  const [failedPrompt, setFailedPrompt] = useState<string>();
  const toast = useToast();
  if (dismissed) return null;
  const assistant = assistantSetup(clientName ?? '')?.name ?? 'your assistant';
  return <section className="ask-assistant" aria-label="Suggested questions">
    <Link className="ask-assistant-name" href="/dashboard/agents" title={lastRead ? `Last read ${lastRead}` : undefined}>
      <AgentIdentityLogo name={clientName ?? ''} />{verified ? `Ask ${assistant}` : `Get your first answer from ${assistant}`}
    </Link>
    <ScrollRow className="ask-assistant-questions" current="" label="Copy a question">
      {assistantQuestions(projectName, providers, { projectId }).map(({ id, title, prompt }) => <CopyButton key={id} value={prompt} label={`Copy prompt: ${title}`}
        caption={<>{title}<PiCopy aria-hidden="true" /></>} copiedMessage={`Prompt copied. Paste it into ${assistant}.`} onCopyFailure={() => setFailedPrompt(prompt)} />)}
    </ScrollRow>
    <Button type="button" className="icon-button" aria-label="Hide suggested questions" onClick={() => {
      dismiss();
      toast('Hidden. You can still find these under Assistants → Connect assistant.', 'info');
    }}><PiX aria-hidden="true" /></Button>
    {failedPrompt ? <Textarea className="setup-prompt-fallback" aria-label="Prompt to copy manually" readOnly rows={4} value={failedPrompt} onFocus={event => event.currentTarget.select()} /> : null}
  </section>;
}
