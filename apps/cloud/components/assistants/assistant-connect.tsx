'use client';

import { dashboardReadSignal } from '@/lib/dashboard/read-signal';
import { PiArrowUpRight } from 'react-icons/pi';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AGENT_SETUPS, AgentIdentityLogo, cursorInstallUrl } from '@/app/dashboard/agents/agent-setup-guide';
import { CopyButton } from '../ui/copy-button';
import type { AssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import { CLAUDE_PLUGIN_URL } from '@/lib/assistants/agent-setups.mjs';
import type { AssistantListings } from '@/lib/assistants/assistant-listings';
import { Button } from '../ui/controls';
import { Notice } from '../ui/feedback';
import { Dialog } from '../ui/dialog';
import { AssistantPrompt } from './assistant-prompt';

const EMPTY_STATUS: AssistantConnectionStatus = { authorized: false, verified: false, hasAccounts: false, clientName: null };

const featured = ['chatgpt', 'claude', 'muse', 'dots', 'grok-bot', 'grok-build'];
const ordered = [
  ...featured.map(id => AGENT_SETUPS.find(item => item.id === id)!),
  ...AGENT_SETUPS.filter(item => !featured.includes(item.id)),
];

export function AssistantConnect({ organizationId, briefQuestion, baseUrl, projectName, initialAgent = 'chatgpt', initialStatus, listings = {}, onSelectionChange, onStatusChange, accountAction, canManageAccounts = true }: {
  organizationId: string; briefQuestion?: string; baseUrl: string; projectName: string; initialAgent?: string; listings?: AssistantListings;
  initialStatus?: AssistantConnectionStatus;
  onSelectionChange?: (id: string) => void; onStatusChange?: (status: AssistantConnectionStatus) => void;
  accountAction?: React.ReactNode; canManageAccounts?: boolean;
}) {
  const id = useId();
  const [agent, setAgent] = useState(initialAgent);
  const [status, setStatus] = useState(initialStatus ?? EMPTY_STATUS);
  const [checked, setChecked] = useState(Boolean(initialStatus));
  const [error, setError] = useState<string>();
  const selected = AGENT_SETUPS.find(setup => setup.id === agent) ?? AGENT_SETUPS[0]!;
  const [expanded, setExpanded] = useState(false);
  const choices = ordered.filter(item => expanded || featured.includes(item.id) || item === selected);
  const command = selected.command(baseUrl);
  const terminal = selected.id === 'codex' || selected.id === 'claude-code';
  const listing = selected.id === 'chatgpt' || selected.id === 'claude' ? listings[selected.id] : undefined;
  const label = selected.id === 'mcp' ? 'your assistant' : selected.name;

  function selectAssistant(next: string) {
    if (next === selected.id) return;
    setError(undefined);
    setChecked(false);
    setStatus(EMPTY_STATUS);
    onStatusChange?.(EMPTY_STATUS);
    setAgent(next);
    onSelectionChange?.(next);
  }
  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    selectAssistant(choices[next]!.id);
    tabs[next]?.focus();
    tabs[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function check() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch('/api/onboarding?' + new URLSearchParams({ organization_id: organizationId, agent }), { signal: dashboardReadSignal(controller.signal), cache: 'no-store' });
        if (!response.ok) throw new Error();
        const next = await response.json() as AssistantConnectionStatus;
        if (!controller.signal.aborted) { setStatus(next); setChecked(true); onStatusChange?.(next); setError(undefined); }
      } catch { if (!controller.signal.aborted) setError('Could not check the connection. Try again.'); }
      finally { pending = false; }
    }
    void check();
    const interval = window.setInterval(() => void check(), 5000);
    const focus = () => void check();
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => { controller.abort(); window.clearInterval(interval); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); };
  }, [organizationId, agent, onStatusChange]);

  const manualInstruction = selected.id === 'chatgpt' ? 'In Plugins, add Adport as a custom MCP server using this URL and OAuth.'
    : selected.id === 'claude' ? 'In Customize → Connectors, add a custom connector named Adport and paste the URL.'
    : selected.id === 'mcp' ? 'Add a remote MCP server named Adport using Streamable HTTP and OAuth.'
    : selected.id === 'claude-code' ? 'Run the command, then open Claude Code and use /mcp to sign in.'
    : selected.id === 'codex' ? 'Run the command and follow the browser sign-in.'
    : selected.id === 'cursor' ? 'Open Cursor, confirm Add, then follow the browser sign-in.'
    : selected.instructions + ' ' + selected.nextStep;
  const statusLabel = status.verified ? 'Read verified'
    : status.authorized || status.existingConnection?.coversProject ? 'Connected' : error ? 'Status unavailable'
    : status.existingConnection ? 'Connected in another project' : checked ? 'Waiting for sign-in' : 'Checking connection…';

  const guide = <a className="setup-connect-help" href={listing === CLAUDE_PLUGIN_URL ? 'https://support.claude.com/en/articles/13837440-use-plugins-in-claude' : selected.docsUrl} target="_blank" rel="noreferrer">Connection guide <PiArrowUpRight className="inline-icon" aria-hidden="true" /></a>;

  return <section className="setup-connect" aria-label="Connect an AI assistant">
    <div className="setup-assistant-picker-block">
      <p className="sr-only" id={`${id}-choice`}>Choose your assistant</p>
      <div className="setup-assistant-tabs" id={`${id}-tabs`} role="tablist" aria-labelledby={`${id}-choice`} onKeyDown={navigateTabs}>
        {choices.map(setup => <Button key={setup.id} id={`${id}-tab-${setup.id}`} type="button" role="tab" aria-selected={selected.id === setup.id} aria-controls={`${id}-panel`} tabIndex={selected.id === setup.id ? 0 : -1} onClick={() => selectAssistant(setup.id)}><AgentIdentityLogo name={setup.name} /><span>{setup.id === 'mcp' ? 'Any MCP client' : setup.name}</span></Button>)}
      </div>
      <Button type="button" className="assistant-expand" aria-controls={`${id}-tabs`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer assistants' : 'All assistants and MCP clients'}
      </Button>
    </div>
    <div className="setup-connect-body" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${selected.id}`} tabIndex={0}>
      {!status.authorized ? <div className="setup-connect-instructions">
        {status.existingConnection ? <p className="assistant-existing-connection"><strong>{status.existingConnection.clientName} is already connected</strong>
          {status.existingConnection.coversProject ? ' for this project.' : ' in another project. Include this project when you authorize to use it here.'}</p> : null}
        <h3 className="sr-only">Connect {label}</h3>
        {!listing ? <p>{manualInstruction}</p> : null}
        {!listing && selected.id !== 'cursor' ? <div className={terminal ? 'assistant-code is-command' : 'assistant-code'}>
          <pre><code>{command}</code></pre>
          <CopyButton key={selected.id} value={command} label={terminal ? 'Copy command' : 'Copy URL'} />
        </div> : null}
        <div className="assistant-actions">
          {listing ? <a className="button" href={listing} target="_blank" rel="noreferrer">Connect to {selected.name} <PiArrowUpRight className="inline-icon" aria-hidden="true" /></a>
            : selected.id === 'cursor' ? <a className="button" href={cursorInstallUrl(baseUrl)}>Add to Cursor <PiArrowUpRight className="inline-icon" aria-hidden="true" /></a>
            : selected.open ? <a className="button" href={selected.open.href} target="_blank" rel="noreferrer">{selected.open.label} <PiArrowUpRight className="inline-icon" aria-hidden="true" /></a> : null}
          {guide}
        </div>
        {!listing && selected.id === 'codex' ? <div className="assistant-login-fallback"><p>Sign-in didn’t open? Run <code>codex mcp login adport</code>.</p><CopyButton value="codex mcp login adport" label="Copy sign-in command" /></div> : null}
        {selected.id === 'mcp' ? <p>Your admin can provide an API key if required.</p> : null}
      </div> : status.hasAccounts ? <AssistantPrompt projectId={organizationId} briefQuestion={briefQuestion} projectName={projectName} verified={status.verified} providers={status.providers} /> : <div className="setup-connect-instructions">
        <h3>Enable account access</h3>
        <p>{canManageAccounts ? 'Enable an account whenever you’re ready to give your assistant data to work with.' : 'Ask a project owner or admin to enable an account for this project.'}</p>
        {canManageAccounts ? accountAction ?? <Link className="button secondary" href="/dashboard/accounts">Add accounts</Link> : null}
      </div>}
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div className={status.authorized ? "setup-connect-footer" : "sr-only"}>
        <span className={`status ${status.verified ? 'success' : 'neutral'}`} role="status">{statusLabel}</span>
        {status.authorized ? guide : null}
      </div>
    </div>
  </section>;
}

export function ConnectAssistantButton({ organizationId, baseUrl, projectName, listings, canManageAccounts }: {
  organizationId: string; baseUrl: string; projectName: string; listings?: AssistantListings; canManageAccounts: boolean;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return <><Button type="button" className="button" onClick={() => setOpen(true)}>Connect assistant</Button>{open ? <Dialog title="Connect an assistant" className="connect-assistant-dialog" onClose={() => { setOpen(false); router.refresh(); }}><AssistantConnect organizationId={organizationId} baseUrl={baseUrl} projectName={projectName} listings={listings} canManageAccounts={canManageAccounts} /></Dialog> : null}</>;
}
