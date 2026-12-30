import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export function verifySlack(raw: Buffer, headers: Headers, secret: string, now = Date.now()) {
  const ts = headers.get('x-slack-request-timestamp');
  const signature = headers.get('x-slack-signature');
  if (!ts || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300 || !signature || !/^v0=[a-f0-9]{64}$/.test(signature)) return false;
  const mac = createHmac('sha256', secret).update('v0:' + ts + ':').update(raw).digest();
  return timingSafeEqual(mac, Buffer.from(signature.slice(3), 'hex'));
}

export const slackUrl = (type: 'services' | 'commands') => z.string().url().refine(value => {
  const url = new URL(value);
  return url.origin === 'https://hooks.slack.com' && !url.username && !url.password && url.pathname.startsWith('/' + type + '/');
});

export const limits = z.object({
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable(),
  threshold: z.coerce.number().finite().positive().max(1e12).nullable(),
}).refine(v => (v.currency === null) === (v.threshold === null));

const metric = z.number().finite().nullish();
const report = z.object({
  resolved_date_range: z.object({ start: z.string().date(), end: z.string().date() }),
  errors: z.array(z.unknown()), warnings: z.array(z.unknown()),
  summary: z.object({ complete: z.boolean(), groups: z.array(z.object({
    currency: z.string().nullish(), metrics: z.object({ spend: metric, roas: metric, conversions: metric }),
  })) }),
});

export function message(input: unknown, limit: z.infer<typeof limits>, base: string) {
  const { summary, errors, warnings, resolved_date_range: dates } = report.parse(input);
  if (errors.length && !summary.groups.length) throw Error('No providers available');
  return renderReport(summary, Boolean(errors.length || warnings.length), limit, base, 'Adport · ' + dates.start + (dates.end === dates.start ? '' : ' to ' + dates.end));
}

export function sampleMessage(base: string) {
  return renderReport({ complete: true, groups: [
    { currency: 'USD', metrics: { spend: 540, conversions: 28, roas: 3.2 } },
    { currency: 'EUR', metrics: { spend: 185, conversions: 15, roas: 4 } },
  ] }, false, { currency: 'USD', threshold: 500 }, base, 'Adport · Sample data · Example USD 500 threshold');
}

function renderReport(summary: z.infer<typeof report>['summary'], hasWarnings: boolean,
  limit: z.infer<typeof limits>, base: string, title: string) {
  const lines = [title];
  if (!summary.complete || hasWarnings) lines.push('Partial report or provider warning. Check Adport before acting.');
  const fmt = (n?: number | null) => n == null ? 'N/A' : n.toFixed(2);
  for (const { currency, metrics: m } of summary.groups) {
    const label = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'Unknown currency';
    const alert = limit.threshold !== null && currency === limit.currency && m.spend != null && m.spend >= limit.threshold;
    lines.push((alert ? '⚠ Daily threshold reached · ' : '') + label + ' · Spend ' + fmt(m.spend) +
      ' · ROAS ' + fmt(m.roas) + ' · Conversions ' + fmt(m.conversions));
  }
  if (!summary.groups.length) lines.push('No spend data reported.');
  const text = lines.join('\n');
  if (text.length > 2900) throw Error('Report exceeds Slack limit');
  return { text, unfurl_links: false, unfurl_media: false, blocks: [
    { type: 'section', text: { type: 'plain_text', text } },
    { type: 'section', text: { type: 'mrkdwn', text: '<' + new URL('/dashboard/approvals', base).href + '|Review pending changes in Adport>' } },
  ] };
}
