'use client';

import { PiCheckCircleFill, PiCircle, PiX } from 'react-icons/pi';
import Link from 'next/link';
import { Button } from '../ui/controls';
import { InfoTooltip } from '../ui/info-tooltip';
import { useDismissed } from '../ui/use-dismissed';

export function SetupChecklist({ userId, projectId, projectName }: {
  userId: string; projectId: string; projectName: string;
}) {
  const [dismissed, dismiss] = useDismissed(`adport:setup-dismissed:${userId}:${projectId}`);
  if (dismissed) return null;
  return <section className="setup-checklist" aria-label="Project setup">
    <div className="setup-checklist-heading"><div><h2>Get your first answer <InfoTooltip label="About this setup checklist">Setup is verified after your assistant reads an account list or report. Manage connections under AI assistants.</InfoTooltip></h2><p>{projectName}</p></div><Button type="button" className="icon-button" aria-label="Dismiss setup checklist" onClick={dismiss}><PiX aria-hidden="true" /></Button></div>
    <div className="setup-checklist-content"><ol>{[['Platform connected', true], ['Accounts enabled', true], ['Assistant read verified', false]].map(([label, done]) => <li key={String(label)} data-complete={done}>{done ? <PiCheckCircleFill aria-hidden="true" /> : <PiCircle aria-hidden="true" />}{label}</li>)}</ol><Link href={'/onboarding?' + new URLSearchParams({ resume: '1', step: 'agent' })} className="button secondary small">Connect assistant</Link></div>
  </section>;
}
