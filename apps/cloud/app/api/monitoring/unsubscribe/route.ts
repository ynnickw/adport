import { escapeEmailHtml, renderEmail } from '@/lib/email/layout';
import { manageUrl, readUnsubscribe } from '@/lib/monitoring/links';
import { leaveMonitoring } from '@/lib/monitoring/store';

function page(heading: string, body: string, status = 200, action?: { label: string; href: string }) {
  const html = renderEmail({ preheader: '', heading, body, action }).replace('<style>', `<title>${heading} | Adport</title>\n  <meta name="robots" content="noindex">\n  <style>`);
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
const invalid = () => page('This link is not valid', 'Open Alerts in the Adport dashboard to manage your emails.', 400, { label: 'Open Alerts', href: '/dashboard/alerts' });

/** Mail scanners open links, so opening this page never changes anything. */
export async function GET(request: Request) {
  const target = readUnsubscribe(new URL(request.url));
  if (!target) return invalid();
  const noun = target.kind === 'alert' ? 'alert' : 'scheduled report';
  return page('Stop these emails?', `You will no longer receive this ${noun}. Other recipients are not affected.
    <form method="post" style="margin-top:24px"><button type="submit" style="border:0;border-radius:7px;padding:12px 22px;background-color:#ff6b00;color:#211a15;font:700 15px/20px Arial,Helvetica,sans-serif;cursor:pointer">Stop these emails</button></form>`);
}

/** Also serves the one-click request that mail apps send. */
export async function POST(request: Request) {
  const target = readUnsubscribe(new URL(request.url));
  if (!target) return invalid();
  const item = await leaveMonitoring(target.kind, target.id, target.userId);
  if (!item) return page('Already removed', 'This alert or report no longer exists.');
  return page('Emails stopped', `You no longer receive “${escapeEmailHtml(item.name)}”.`, 200, { label: 'Open Alerts', href: escapeEmailHtml(manageUrl(item.organizationId, target.kind, target.id)) });
}
