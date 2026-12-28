// Process deployment-scoped Vercel JSON lines locally. Never echo untrusted fields.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { CLOUD_PROVIDERS } from '../../apps/cloud/lib/types.ts';

const outcomes = new Set(['ok', 'temporary', 'timeout', 'pool_timeout', 'rate_limit', 'permission', 'authorization', 'unknown', 'refresh_failure']);
const duration = value => Number.isFinite(value) && value >= 0 && value <= 3_600_000;
export function summarize(records, now = Date.now()) {
  const buckets = new Map(), alerts = new Set();
  let cron, requests = 0, serverErrors = 0, challenges = 0;
  function add(key, ms, outcome) {
    if (!duration(ms) || !outcomes.has(outcome)) return;
    const row = buckets.get(key) ?? { times: [], failures: {} };
    row.times.push(ms);
    if (outcome !== 'ok') row.failures[outcome] = (row.failures[outcome] ?? 0) + 1;
    buckets.set(key, row);
  }
  for (const row of records) {
    if (row?.environment !== 'production') continue;
    requests++;
    if (row.responseStatusCode >= 500) serverErrors++;
    if (row.responseStatusCode === 401) challenges++;
    for (const log of row.logs?.length ? row.logs : [row]) {
      let item;
      try { item = JSON.parse(log.message); } catch { continue; }
      if (!item) continue;
      if (item.event === 'cloud_operation' && ['mcp', 'dashboard', 'api'].includes(item.surface)
        && (item.provider === 'shared' || CLOUD_PROVIDERS.includes(item.provider))) {
        add(item.surface + '/' + item.provider, item.ms, item.outcome);
      } else if (item.event === 'mcp_tool_list_sent') add('discovery', item.totalMs, 'ok');
      else if (item.event === 'mcp_tool_list_failed') add('discovery', item.totalMs, 'unknown');
      else if (item.event === 'monitoring_run' && Number.isFinite(row.timestamp)) {
        cron = Math.max(cron ?? 0, row.timestamp);
        add('monitoring', item.ms, item.errors ? 'unknown' : 'ok');
        if (item.errors) alerts.add('Inspect monitoring failures');
        if (item.failed || item.retrying || item.deferred) alerts.add('Inspect delivery retries and deferred work');
        if (item.ms >= 243000) alerts.add('Monitoring consumed at least 90% of its budget');
      }
    }
  }
  const rows = [];
  for (const [group, { times, failures }] of buckets) {
    times.sort((a,b) => a-b);
    const count = times.length, p95 = times[Math.ceil(count * .95) - 1], p99 = times[Math.ceil(count * .99) - 1];
    rows.push({ group, count, p95, p99, failures });
    if (failures.pool_timeout) alerts.add('Inspect database queue and connection pressure');
    if (count >= 20 && Object.values(failures).reduce((a,b) => a+b, 0) / count >= .05) alerts.add('Inspect failures for ' + group);
    if (count >= 20 && group !== 'monitoring' && p95 > 10000) alerts.add('Investigate slow reads for ' + group);
  }
  if (!requests || !rows.length) alerts.add('Insufficient runtime data');
  if (serverErrors) alerts.add('Inspect HTTP 5xx responses');
  if (cron && now - cron > 90 * 60000) alerts.add('Check the hourly monitoring schedule');
  return { requests, serverErrors, challenges, cronAgeMinutes: cron ? Math.round((now - cron) / 60000) : null, rows, alerts: [...alerts] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const records = [];
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { console.error('Expected Vercel JSON lines'); process.exit(2); }
  }
  const report = summarize(records);
  console.table(report.rows.map(row => ({ ...row, failures: JSON.stringify(row.failures) })));
  console.log({ requests: report.requests, serverErrors: report.serverErrors, challenges: report.challenges,
    cronAgeMinutes: report.cronAgeMinutes ?? 'unobserved', alerts: report.alerts });
  if (report.alerts.length) process.exitCode = 1;
}
