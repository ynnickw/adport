import 'server-only';
import { z } from 'zod';
import { digestApiKey, safeEqual } from '@/lib/crypto';
import { env } from '@/lib/env';

/** Budget emails belong to the project, so their id is the project id. */
export type MonitoringKind = 'alert' | 'report' | 'budget';
const idSchema = z.uuid();

const sign = (kind: MonitoringKind, id: string, userId: string) => digestApiKey(`monitoring-unsubscribe:v1:${kind}:${id}:${userId}`);

/** Opens the item in the right project, even when another one is selected in the dashboard. */
export function manageUrl(projectId: string, kind?: MonitoringKind, id?: string): string {
  if (kind === 'budget') return new URL('/dashboard/brief?' + new URLSearchParams({ projectId }), env().ADPORT_CLOUD_BASE_URL).href;
  return new URL('/dashboard/alerts?' + new URLSearchParams({ projectId, ...(kind && id ? { [kind]: id } : {}) }), env().ADPORT_CLOUD_BASE_URL).href;
}

/** Only stops this person's emails for this one item, so it works without signing in. */
export function unsubscribeUrl(kind: MonitoringKind, id: string, userId: string): string {
  return new URL('/api/monitoring/unsubscribe?' + new URLSearchParams({ kind, id, user: userId, token: sign(kind, id, userId) }), env().ADPORT_CLOUD_BASE_URL).href;
}

export function readUnsubscribe(url: URL): { kind: MonitoringKind; id: string; userId: string } | undefined {
  const kind = url.searchParams.get('kind'), id = idSchema.safeParse(url.searchParams.get('id')), userId = idSchema.safeParse(url.searchParams.get('user'));
  if (kind !== 'alert' && kind !== 'report' && kind !== 'budget' || !id.success || !userId.success) return undefined;
  return safeEqual(url.searchParams.get('token') ?? '', sign(kind, id.data, userId.data)) ? { kind, id: id.data, userId: userId.data } : undefined;
}
