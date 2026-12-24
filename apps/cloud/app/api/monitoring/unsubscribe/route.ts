import { escapeEmailHtml, renderEmail } from '@/lib/email/layout';
import { manageUrl, readUnsubscribe } from '@/lib/monitoring/links';
import { leaveMonitoring } from '@/lib/monitoring/store';
import { leaveBudgetEmails } from '@/lib/brief/store';

function page(heading: string, body: string, status = 200, action?: { label: string; href: string }) {
  const html = renderEmail({ preheader: '', heading, body, action }).replace('<style>', `<title>${heading} | Adport</title>\n  <meta name="robots" content="noindex">\n  <style>`);
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
const invalid = () => page('This link is not valid', 'Manage your emails in Alerts &amp; reports in the Adport dashboard.', 400, { label: 'Alerts &amp; reports', href: '/dashboard/alerts' });

/** Mail scanners open links, so opening this page never changes anything. */
export async function GET(request: Request) {
  const target = readUnsubscribe(new URL(request.url));
  if (!target) return invalid();
  const noun = target.kind === 'alert' ? 'this alert' : target.kind === 'report' ? 'this scheduled report' : 'monthly budgets';
  return page(`Stop emails for ${noun}?`, `Only your subscription to ${noun} will change. Other recipients will still get their emails.
    <form method="post" style="margin-top:24px"><button type="submit" style="border:0;border-radius:7px;padding:12px 22px;background-color:#ff6b00;color:#211a15;font:700 15px/20px Arial,Helvetica,sans-serif;cursor:pointer">Stop these emails</button> <a style="display:inline-block;padding:12px;color:inherit" href="/dashboard/${target.kind === 'budget' ? 'brief' : 'alerts'}">Cancel</a></form>`);
}

/** Also serves the one-click request that mail apps send. */
export async function POST(request: Request) {
  const target = readUnsubscribe(new URL(request.url));
  if (!target) return invalid();
  const item = target.kind === 'budget' ? await leaveBudgetEmails(target.id, target.userId) : await leaveMonitoring(target.kind, target.id, target.userId);
  if (!item) return page('Already removed', 'It no longer exists.');
  return page('Emails stopped', `You no longer receive “${escapeEmailHtml(item.name)}”.`, 200, { label: target.kind === 'budget' ? 'Project brief' : 'Alerts &amp; reports', href: escapeEmailHtml(manageUrl(item.organizationId, target.kind, target.id)) });
}
