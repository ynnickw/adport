'use client';

import { PiCheckCircleFill, PiCircle, PiX } from 'react-icons/pi';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '../ui/controls';
import { InfoTooltip } from '../ui/info-tooltip';

export function SetupChecklist({ userId, projectId, projectName, connected, accountsEnabled, assistantAuthorized, assistantVerified }: {
  userId: string; projectId: string; projectName: string; connected: boolean; accountsEnabled: boolean; assistantAuthorized: boolean; assistantVerified: boolean;
}) {
  const key = `adport:setup-dismissed:${userId}:${projectId}`;
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    try { setDismissed(localStorage.getItem(key) === '1'); }
    catch { setDismissed(false); }
  }, [key]);
  if (dismissed) return null;
  const ready = connected && accountsEnabled && assistantVerified;
  if (ready) return null;
  const step = !connected ? 'connect' : !accountsEnabled ? 'accounts' : 'agent';
  const firstRead = step === 'agent' && assistantAuthorized;
  return <section className="setup-checklist" aria-label="Project setup">
    <div className="setup-checklist-heading"><div><h2>Get your first answer <InfoTooltip label="About this setup checklist">Setup is verified after your assistant reads an account list or report. Manage connections under AI assistants.</InfoTooltip></h2><p>{firstRead ? <>Ask your assistant “Which ad accounts can I access in {projectName}?”</> : projectName}</p></div><Button type="button" className="icon-button" aria-label="Dismiss setup checklist" onClick={() => { try { localStorage.setItem(key, '1'); } catch { /* Dismiss for this session if storage is unavailable. */ } setDismissed(true); }}><PiX aria-hidden="true" /></Button></div>
    <div className="setup-checklist-content"><ol>{[['Platform connected', connected], ['Accounts enabled', accountsEnabled], ['Assistant read verified', assistantVerified]].map(([label, done]) => <li key={String(label)} data-complete={done}>{done ? <PiCheckCircleFill aria-hidden="true" /> : <PiCircle aria-hidden="true" />}{label}</li>)}</ol><Link href={'/onboarding?' + new URLSearchParams({ resume: '1', step })} className="button secondary small">{step === 'connect' ? 'Connect a platform' : step === 'accounts' ? 'Choose accounts' : firstRead ? 'Verify assistant' : 'Connect assistant'}</Link></div>
  </section>;
}
