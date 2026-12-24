'use client';

import { dashboardReadSignal } from '@/lib/dashboard/read-signal';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { ToolProvider, ToolSelection } from '@adport/core/tool-catalog';
import { Button } from '@/components/ui/controls';
import { formatDate, formatRelative } from '@/components/ui/ui';
import { useConfirm } from '@/components/ui/use-confirm';
import { useToast } from '@/components/ui/toast';
import { ToolCatalogEditor, toolAccessSummary } from '@/components/assistants/tool-catalog-editor';
import { LEGACY_TOOL_SELECTION, type ToolCatalogCountGroup } from '@/lib/mcp/tool-selection';
import { AgentIdentityLogo } from './agent-setup-guide';

export interface OAuthGrantSummary {
  toolSelection?: ToolSelection;
  organizationGroupId?: string | null;
  organizationGrantId?: string | null;
  catalogCounts?: readonly ToolCatalogCountGroup[];
  suggestedProviders?: readonly ToolProvider[];
  clientId: string;
  userId: string;
  userName?: string | null;
  clientName: string;
  clientUri: string | null;
  scopes: string[];
  resource: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'rotated' | 'revoked' | 'expired';
}

const WAITING_STATUS_INTERVAL_MS = 10_000;

const connectionKey = (grant: OAuthGrantSummary) =>
  `${grant.clientId}:${grant.userId}:${grant.resource}:${grant.organizationGrantId ?? grant.organizationGroupId ?? 'project'}:${grant.createdAt}`;

export function AssistantConnections({ organizationId, currentUserId, manages, initialGrants, initialCheckedAt, requestedConnection, emptyAction }: {
  organizationId: string; currentUserId: string;
  /** The widest scope this person manages. Without it, only their own connections can be disconnected. */
  manages?: 'organization' | 'project';
  initialGrants: OAuthGrantSummary[]; initialCheckedAt: number;
  requestedConnection?: { clientId: string; scope?: string }; emptyAction?: React.ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<{ grants: OAuthGrantSummary[]; checkedAt: number; source: number }>();
  const [retrying, startRetry] = useTransition();
  const [error, setError] = useState<string>();
  const [showHistory, setShowHistory] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string>();
  const [disconnectError, setDisconnectError] = useState<string>();
  const [confirm, confirmationDialog] = useConfirm();
  const toast = useToast();
  const request = useRef<AbortController | undefined>(undefined);
  const { grants, checkedAt } = snapshot?.source === initialCheckedAt ? snapshot : { grants: initialGrants, checkedAt: initialCheckedAt };
  const waiting = grants.some(grant => grant.status === 'active' && !grant.lastUsedAt);

  const load = useCallback(async (replace = false) => {
    if (request.current && !replace) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch(`/api/api-keys?organization_id=${organizationId}&view=connections`, { cache: 'no-store', signal: dashboardReadSignal(controller.signal) });
      const data = await response.json() as { oauthGrants?: OAuthGrantSummary[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? 'Unable to load assistant connections.');
      if (!controller.signal.aborted) {
        setSnapshot({ grants: data.oauthGrants ?? [], checkedAt: Date.now(), source: initialCheckedAt });
        setError(undefined);
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not load assistant connections.');
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }, [organizationId, initialCheckedAt]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.current?.abort();
      request.current = undefined;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!waiting || error) return;
    const interval = window.setInterval(() => { if (!document.hidden) void load(); }, WAITING_STATUS_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [waiting, error, load]);

  const active = grants.filter(grant => grant.status === 'active').sort((a, b) =>
    Number(Boolean(b.lastUsedAt)) - Number(Boolean(a.lastUsedAt)) || Date.parse(b.lastUsedAt ?? b.createdAt) - Date.parse(a.lastUsedAt ?? a.createdAt));
  const previous = grants.filter(grant => grant.status !== 'active').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const requested = requestedConnection ? active.find(grant => grant.clientId === requestedConnection.clientId
    && grant.userId === currentUserId && (grant.organizationGrantId ?? grant.organizationGroupId ?? 'project') === (requestedConnection.scope ?? 'project')) : undefined;

  function canDisconnect(grant: OAuthGrantSummary) {
    if (grant.userId === currentUserId) return true;
    return !grant.organizationGrantId && (grant.organizationGroupId ? manages === 'organization' : Boolean(manages));
  }

  async function disconnect(grant: OAuthGrantSummary) {
    const own = grant.userId === currentUserId;
    const reach = grant.organizationGrantId ? 'every organization it covers' : grant.organizationGroupId ? 'every project in this organization' : 'this project';
    if (disconnecting || !await confirm({
      title: `Disconnect ${grant.clientName}?`,
      description: `${own ? grant.clientName : `${grant.userName ?? 'Your teammate'}’s ${grant.clientName}`} loses access to ${reach} immediately. ${own ? 'You can connect it again later.' : 'They can connect it again while they have access.'}`,
      confirmLabel: 'Disconnect',
    })) return;
    setDisconnecting(connectionKey(grant));
    setDisconnectError(undefined);
    try {
      const response = await fetch('/api/assistant-connections', { method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organization_id: organizationId, connection: { client_id: grant.clientId, user_id: grant.userId, resource: grant.resource,
          organization_group_id: grant.organizationGroupId ?? null, organization_grant_id: grant.organizationGrantId ?? null } }) });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? 'Could not disconnect the assistant. Try again.');
      toast(`${grant.clientName} disconnected.`);
      await load(true);
    } catch (error) {
      setDisconnectError(error instanceof Error ? error.message : 'Could not disconnect the assistant. Try again.');
    } finally {
      setDisconnecting(undefined);
    }
  }

  function rows(items: OAuthGrantSummary[]) {
    return items.map(grant => {
      const selection = grant.toolSelection ?? LEGACY_TOOL_SELECTION;
      const own = grant.userId === currentUserId;
      const activeGrant = grant.status === 'active';
      return <li className="assistant-list-row" key={connectionKey(grant)}>
        <div className="assistant-list-identity">
          <AgentIdentityLogo name={grant.clientName} clientUri={grant.clientUri} />
          <div>
            <strong>{grant.clientName}</strong>
            <small>{grant.organizationGrantId ? 'Multiple organizations' : grant.organizationGroupId ? 'All accessible projects' : 'This project'}{!own ? ` · ${grant.userName ? `${grant.userName}’s` : 'Teammate’s'} connection` : ''}</small>
          </div>
        </div>
        <div className="assistant-list-status">
          <span className={`status ${activeGrant && grant.lastUsedAt ? '' : 'neutral'}`}>{activeGrant ? grant.lastUsedAt ? 'In use' : 'Waiting for first read' : grant.status === 'revoked' ? 'Disconnected' : 'Sign in again'}</span>
          {grant.lastUsedAt ? <small title={`Authorized ${formatDate(grant.createdAt)} · Expires ${formatDate(grant.expiresAt)}`}>Last used {formatRelative(grant.lastUsedAt, checkedAt)}</small> : null}
        </div>
        {activeGrant ? <div className="assistant-list-access">
          <span>{toolAccessSummary(selection)}</span>
          <small>{grant.scopes.includes('tools:write') && selection.profile !== 'reporting' && selection.providers?.length !== 0 ? 'Read and propose changes' : 'Read only'}</small>
        </div> : null}
        {activeGrant && canDisconnect(grant) ? <div className="assistant-list-action">{own ? <ToolCatalogEditor organizationId={organizationId} name={grant.clientName} openOnLoad={grant === requested}
          catalogCounts={grant.catalogCounts} scopes={grant.scopes} suggestedProviders={grant.suggestedProviders}
          connection={{ type: 'oauth', client_id: grant.clientId, user_id: grant.userId, resource: grant.resource,
            organization_group_id: grant.organizationGroupId ?? null, organization_grant_id: grant.organizationGrantId ?? null }}
          initialSelection={selection} onSaved={() => void load(true)} /> : null}
          <Button type="button" className="button danger small" aria-label={`Disconnect ${grant.clientName}${own ? '' : ` for ${grant.userName ?? 'teammate'}`}`} disabled={Boolean(disconnecting)}
            pending={disconnecting === connectionKey(grant)} pendingLabel="Disconnecting…" onClick={() => void disconnect(grant)}>Disconnect</Button></div> : null}
      </li>;
    });
  }

  return <section className="card assistant-connections" id="connected-assistants" aria-label="Connected assistants">
    <div className="card-head"><h2>Connected assistants{active.length ? <span className="assistant-list-count">{active.length}</span> : null}</h2></div>
    {error ? <div className="card-body"><div className="error-callout row-actions">
      <span role="alert">{error}</span>
      <Button type="button" className="button secondary small" pending={retrying} pendingLabel="Checking…" onClick={() => startRetry(() => load(true))}>Retry</Button>
    </div></div> : null}
    {confirmationDialog}
    {disconnectError ? <div className="card-body"><p className="error-callout" role="alert">{disconnectError}</p></div> : null}
    {active.length ? <ul className="assistant-list">{rows(active)}</ul>
      : <div className="assistant-connections-empty"><strong>{previous.length ? 'No active connections' : 'No assistant connected yet'}</strong><p>Connect ChatGPT, Claude, Codex, Cursor, or any MCP client to read this project’s accounts and preview changes for your approval.</p>{emptyAction}</div>}
    {previous.length ? <div className="assistant-history">
      <Button type="button" className="link-button" aria-expanded={showHistory} aria-controls="assistant-connection-history" onClick={() => setShowHistory(current => !current)}>
        {showHistory ? 'Hide previous connections' : `Previous connections (${previous.length})`}
      </Button>
      <div id="assistant-connection-history" hidden={!showHistory}>{showHistory ? <ul className="assistant-list">{rows(previous)}</ul> : null}</div>
    </div> : null}
  </section>;
}
