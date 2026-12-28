import 'server-only';
import { db } from '../db';
import { after } from 'next/server';
import { isCloudProvider } from '../types';
import { providerFailure } from '@adport/core';
import type { ConnectionHealth } from './health';

export interface ReadObservation {
  provider: string;
  account: string;
  status: Exclude<ConnectionHealth, 'empty' | 'partial'>;
}

/** SQL condition for a row of public.connections named `connection`: the platform refused its sign-in in the last day. */
export const readRejected = () => db()`
  exists (select 1 from public.organization_ad_accounts a
    where a.connection_id = connection.id and a.organization_id = connection.organization_id and a.enabled
      and a.read_checked_at >= connection.connected_at and a.read_checked_at > now() - interval '24 hours'
      and a.read_status = 'reconnect')`;

export async function recordReadHealth(project: string, started: Date, observations: ReadObservation[]) {
  if (!observations.length) return;
  const sql = db();
  await sql`
    update public.organization_ad_accounts a
    set read_checked_at = ${started}, read_status = probe.status,
        read_succeeded_at = case when probe.status = 'connected' then ${started} else a.read_succeeded_at end
    from public.connections c,
      jsonb_to_recordset(${JSON.stringify(observations)}::text::jsonb) as probe(provider text, account text, status text)
    where a.organization_id = ${project} and a.connection_id = c.id and a.enabled
      and c.organization_id = a.organization_id and c.status = 'connected' and c.connected_at <= ${started}
      and a.provider = probe.provider and a.account_id = probe.account
      and (a.read_checked_at is null or a.read_checked_at < ${started})
  `;
}

export function rememberReads(project: string, started: Date, observations: ReadObservation[]) {
  if (!observations.length) return;
  try {
    after(async () => {
      try { await recordReadHealth(project, started, observations); }
      catch { console.warn('Could not save connection read status.'); }
    });
  }
  catch { console.warn('Could not save connection read status.'); }
}

// Attribute only single-resource reads. A combined report cannot verify each account.
export function observedRead(name: string, input: unknown, error?: unknown): ReadObservation[] {
  if (!['report', 'campaigns_list', 'analytics_goals', 'gsc_get_site', 'gtm_list_containers'].includes(name)) return [];
  const args = input as { provider?: unknown; account_id?: unknown; account_ids?: unknown } | null;
  const provider = name === 'gsc_get_site' ? 'gsc' : name === 'gtm_list_containers' ? 'gtm' : args?.provider;
  const ids = args?.account_ids;
  const account = name === 'report' ? Array.isArray(ids) && ids.length === 1 && ids[0] : args?.account_id;
  if (typeof provider !== 'string' || !isCloudProvider(provider) || typeof account !== 'string' || !account) return [];
  if (error === undefined) return [{ provider, account, status: 'connected' }];
  return providerFailure(error) === 'authorization' ? [{ provider, account, status: 'reconnect' }] : [];
}
