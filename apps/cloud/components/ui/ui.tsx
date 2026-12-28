import Link from 'next/link';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { isDashboardPage } from '@/lib/dashboard/pages';
import { BrandLockup, ProviderLogo, providerLabel } from '@/components/connections/logos';
import { InfoTooltip } from '@/components/ui/info-tooltip';

/** A page of its own, without the sidebar that already names it. */
export function PageHeader({ title, description }: { title: string; description?: string }) {
  return <div className="page-head"><div><h1>{title}</h1>{description ? <p className="subhead">{description}</p> : null}</div></div>;
}

/** One slim row: the name of the page and its main control. `note` qualifies the title, `description` is context the page cannot do without. */
export function DashboardPageHeader({ title, note, description, action }: { title: string; note?: string; description?: string; action?: ReactNode }) {
  return <>
    {/* On phones the open tab above already shows the name of a named page. */}
    <div className="page-head" data-named={isDashboardPage(title) || undefined}>
      <div className="page-title"><h1>{title}</h1>{note ? <span className="page-note">{note}</span> : null}</div>
      {action ? <div className="page-head-actions">{action}</div> : null}
    </div>
    {description ? <p className="page-context">{description}</p> : null}
  </>;
}

export function Field({ label, help, htmlFor, children }: { label: string; help?: React.ReactNode; htmlFor: string; children: React.ReactNode }) {
  return <div className="field"><div className="field-label"><label htmlFor={htmlFor}>{label}</label>{help ? <InfoTooltip label={`About ${label}`}>{help}</InfoTooltip> : null}</div>{children}</div>;
}

export function Metric({ label, value, foot, icon, caption, delta }: { label: string; value: string; foot: string; icon: ReactNode; caption: string; delta?: string }) {
  const help = <InfoTooltip label={`About ${label}`}>{foot}</InfoTooltip>;
  return (
    <div className="metric">
      <div className="metric-top"><span className="metric-icon" aria-hidden="true">{icon}</span>{delta && <span className="metric-change">{delta}</span>}{help}</div>
      <div className="metric-label">{label}</div>
      <div className="metric-value" style={{ '--metric-value-length': Math.max(1, Array.from(value).length) } as CSSProperties}>
        {value.split(/(?<=,)/).map((part, index) => <Fragment key={index}>{index > 0 ? <wbr /> : null}{part}</Fragment>)}
      </div>
      <div className="metric-foot">{caption}</div>
    </div>
  );
}

export function Empty({ title, copy, href, action, children, heading: Heading = 'h2', className = '' }: {
  title: string; copy?: string; href?: string; action?: string; children?: React.ReactNode; heading?: 'h2' | 'h3'; className?: string;
}) {
  return (
    <div className={className ? `empty ${className}` : 'empty'}>
      <Heading>{title}</Heading>
      {copy ? <p>{copy}</p> : null}
      {href && action ? <Link className="button" href={href}>{action}</Link> : null}
      {children}
    </div>
  );
}

export function Provider({ name }: { name: string }) {
  return (
    <span className="provider">
      <span className="provider-logo"><ProviderLogo name={name} /></span>
      <span className="provider-name">{providerLabel(name)}</span>
    </span>
  );
}

const CONNECTION_STATUS: Record<string, string> = { connected: 'Connected', error: 'Reconnect needed', revoked: 'Disconnected' };

export function StatusPill({ status }: { status: string }) {
  const tone = status === 'connected' ? '' : status === 'error' ? 'critical' : status === 'revoked' ? 'neutral' : 'warn';
  return <span className={`status ${tone}`}>{CONNECTION_STATUS[status] ?? sentenceCase(status)}</span>;
}

const ACRONYMS: Record<string, string> = { api: 'API', mcp: 'MCP', id: 'ID', url: 'URL', oauth: 'OAuth' };
/** Provider and event codes ("ENABLED", "api_key_created") read as plain sentence-case labels. */
export function sentenceCase(value: string): string {
  const words = value.replace(/[_-]+/g, ' ').trim().toLowerCase().split(/\s+/).map(word => ACRONYMS[word] ?? word);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function AuthFrame({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <main className="auth-page">
      <section className={`auth-card${wide ? ' auth-card-wide' : ''}`} aria-label={label}>
        <div className="auth-body">
          {wide ? null : <BrandLockup size="large" />}
          {children}
        </div>
      </section>
    </main>
  );
}

export function formatNumber(value = 0): string { return new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(value); }
export function formatMoney(value = 0, currency = 'EUR'): string {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).format(value); }
  catch { return `${formatNumber(value)} ${currency}`; }
}
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return 'N/A';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value)) + ' UTC';
}
/** "3 minutes ago" style for scanning recent activity; pair it with formatDate in a title. */
export function formatRelative(value: string | Date, now = Date.now()): string {
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  if (seconds > 30 * 86_400) return formatDate(value);
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (seconds < 3_600) return format.format(-Math.round(seconds / 60), 'minute');
  if (seconds < 86_400) return format.format(-Math.round(seconds / 3_600), 'hour');
  if (seconds < 604_800) return format.format(-Math.round(seconds / 86_400), 'day');
  return format.format(-Math.round(seconds / 604_800), 'week');
}
