import { gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { AdportError, dayStart, historyTime, noAnswer } from '@adport/core';
import { XAdsClient, type XParams } from './client.js';
import { readLimited } from './limited-body.js';
import { xId } from './schemas.js';

export const X_PLACEMENTS = ['ALL_ON_TWITTER', 'SPOTLIGHT', 'TREND'] as const;
const scalar = z.array(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable()).length(1).nullable().optional();
const statsSchema = z.object({
  data_type: z.literal('stats'), time_series_length: z.literal(1),
  data: z.array(z.object({ id: xId, id_data: z.array(z.object({ segment: z.null(), metrics: z.object({
    billed_charge_local_micro: scalar, impressions: scalar, url_clicks: scalar,
  }).catchall(z.json()) })).length(1) })),
  request: z.object({ params: z.object({
    account_id: xId.optional(),
    start_time: z.string(), end_time: z.string(), entity: z.string(), entity_ids: z.array(xId),
    placement: z.string(), granularity: z.literal('TOTAL'), metric_groups: z.array(z.string()),
  }) }),
});
type Stats = z.infer<typeof statsSchema>;
const jobSchema = z.object({
  id_str: z.string().regex(/^\d+$/), account_id: xId, status: z.enum(['PROCESSING', 'SUCCESS', 'FAILED']), url: z.string().nullable(),
  start_time: z.string(), end_time: z.string(), entity: z.string(), entity_ids: z.array(xId), placement: z.string(),
  granularity: z.literal('TOTAL'), metric_groups: z.array(z.string()),
});
type Job = z.infer<typeof jobSchema>;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** The figures of a job are as old as the job, so an older one no longer answers a report about today. */
const MAX_JOB_AGE_MS = 15 * 60_000;

/** Report jobs are read computations, not advertising mutations. */
export class XAdsAnalytics {
  private readonly jobs = new Map<string, { job: Job; createdAt: number }>();
  private readonly inflight = new Map<string, Promise<Stats>>();
  constructor(private readonly client: XAdsClient, private readonly fetchImpl: typeof fetch = fetch, private readonly pause: (ms: number) => Promise<unknown> = delay) {}

  async totals(accountId: string, params: XParams, asynchronous: boolean): Promise<Stats> {
    const key = JSON.stringify([accountId, Object.entries(params).sort(), asynchronous]);
    const active = this.inflight.get(key);
    if (active) return active;
    const promise = this.load(accountId, params, asynchronous, key);
    this.inflight.set(key, promise);
    try { return await promise; } finally { this.inflight.delete(key); }
  }
  private async load(accountId: string, params: XParams, asynchronous: boolean, key: string): Promise<Stats> {
    xId.parse(accountId);
    if (!asynchronous) return validateStats(await this.client.request('GET', `stats/accounts/${accountId}`, statsSchema, params), params, accountId);
    const path = `stats/jobs/accounts/${accountId}`;
    let started = this.jobs.get(key);
    if (!started || Date.now() - started.createdAt > MAX_JOB_AGE_MS) {
      const createdAt = Date.now();
      started = { job: (await this.client.request('POST', path, z.object({ data: jobSchema }), params)).data, createdAt };
    }
    let { job } = started;
    validateJob(job, accountId, params);
    for (let attempt = 0; attempt <= 15; attempt++) {
      if (job.status === 'FAILED') throw new AdportError('PROVIDER_ERROR', `x: analytics job ${job.id_str} failed`);
      if (job.status === 'SUCCESS') {
        if (!job.url) throw new AdportError('PROVIDER_ERROR', 'x: successful analytics job has no download URL');
        return validateStats(await this.download(job.url, job.id_str), params, accountId);
      }
      // Keep only an unfinished job: the next identical request on this client resumes it. A finished job whose file cannot be read may never become readable.
      this.jobs.set(key, started);
      if (attempt === 15) break;
      await this.pause(1000);
      const id = job.id_str;
      const response: { data: Job[] } = await this.client.request('GET', path, z.object({ data: z.array(jobSchema) }), { job_ids: id });
      this.jobs.delete(key);
      const match = response.data.filter(row => row.id_str === id);
      if (match.length !== 1 || response.data.length !== 1) throw new AdportError('PROVIDER_ERROR', 'x: analytics polling returned a different or duplicate job');
      job = match[0]!;
      validateJob(job, accountId, params);
    }
    throw new AdportError('PROVIDER_ERROR', `x: analytics job ${job.id_str} is still processing; retry this report to resume polling`);
  }
  private async download(raw: string, id: string): Promise<Stats> {
    let url: URL;
    try { url = new URL(raw); } catch { throw new AdportError('PROVIDER_ERROR', 'x: invalid analytics download URL'); }
    if (url.origin !== 'https://ton.twimg.com' || url.username || url.password || url.hash || url.pathname !== `/advertiser-api-async-analytics/stats_job_${id}.json.gz`) {
      throw new AdportError('PROVIDER_ERROR', 'x: untrusted analytics download URL');
    }
    let response: Response;
    try { response = await this.fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(30_000) }); }
    catch { throw noAnswer('X'); }
    if (!response.ok || !response.body) throw new AdportError('PROVIDER_ERROR', 'x: analytics download failed');
    const compressed = await readLimited(response.body, MAX_FILE_BYTES).catch((error: Error) => {
      throw error.message === 'size' ? new AdportError('PROVIDER_ERROR', 'x: invalid or oversized analytics download') : noAnswer('X');
    });
    try {
      // fetch may already decompress HTTP Content-Encoding, unlike a raw .gz file.
      const bytes = compressed[0] === 0x1f && compressed[1] === 0x8b ? gunzipSync(compressed, { maxOutputLength: MAX_FILE_BYTES }) : compressed;
      const parsed = statsSchema.safeParse(JSON.parse(bytes.toString('utf8')));
      if (!parsed.success) throw new Error('schema');
      return parsed.data;
    } catch { throw new AdportError('PROVIDER_ERROR', 'x: invalid or oversized analytics download'); }
  }
}
function matches(data: Stats['request']['params'], params: XParams): boolean {
  return Date.parse(data.start_time) === Date.parse(String(params.start_time)) && Date.parse(data.end_time) === Date.parse(String(params.end_time)) &&
    data.entity === params.entity && data.placement === params.placement && data.granularity === params.granularity &&
    [...data.entity_ids].sort().join(',') === String(params.entity_ids).split(',').sort().join(',') &&
    [...data.metric_groups].sort().join(',') === String(params.metric_groups).split(',').sort().join(',');
}
function validateJob(job: Job, accountId: string, params: XParams) {
  if (job.account_id !== accountId || !matches(job, params)) throw new AdportError('PROVIDER_ERROR', 'x: analytics job scope does not match the report');
}
function validateStats(data: Stats, params: XParams, accountId: string): Stats {
  const ids = String(params.entity_ids).split(','), returned = data.data.map(row => row.id);
  if (data.request.params.account_id !== undefined && data.request.params.account_id !== accountId || !matches(data.request.params, params) || new Set(returned).size !== returned.length || returned.some(id => !ids.includes(id)) || ids.some(id => !returned.includes(id))) {
    throw new AdportError('PROVIDER_ERROR', 'x: analytics returned incomplete, duplicate or incorrectly scoped data');
  }
  return data;
}

/** The start of an account day. When the clocks skip midnight, the day starts at its first existing time. */
export function xAccountMidnight(date: string, timezone: string, plusDays = 0): number {
  z.iso.date().parse(date);
  try { return dayStart(date, timezone, plusDays); }
  catch { throw new AdportError('PROVIDER_ERROR', 'x: invalid account timezone'); }
}
/** X only takes whole hours, in UTC or with an offset. Midnight in India is not a whole hour in UTC, so it goes as 00:00:00+05:30. */
export function xReportTime(at: number, timezone: string): string {
  if (at % 3_600_000 === 0) return new Date(at).toISOString();
  const local = `${historyTime(at, timezone).replace(' ', 'T')}:00`, offset = Date.parse(`${local}Z`) - at;
  return `${local}${offset < 0 ? '-' : '+'}${new Date(Math.abs(offset)).toISOString().slice(11, 16)}`;
}
