import Link from 'next/link';
import { Fragment, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { dashboardPageDescription } from '@/lib/dashboard/dashboard-page-copy';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { InfoTooltip } from '@/components/ui/info-tooltip';

export function PageHeader({ title, description, action, showDescription = false }: { title: string; description?: string; action?: React.ReactNode; showDescription?: boolean }) {
  return (
    <div className="page-head">
      <div>
        <div className="page-title"><h1>{title}</h1>{description && !showDescription ? <InfoTooltip label={`About ${title}`}>{description}</InfoTooltip> : null}</div>
        {description && showDescription ? <p className="subhead">{description}</p> : null}
      </div>
      {action ? <div className="page-head-actions">{action}</div> : null}
    </div>
  );
}

export function DashboardPageHeader({ title, description, showDescription = true, ...props }: ComponentProps<typeof PageHeader>) {
  return <PageHeader {...props} title={title} description={description ?? dashboardPageDescription(title)} showDescription={showDescription} />;
}

export function Field({ label, help, htmlFor, children }: { label: string; help?: React.ReactNode; htmlFor: string; children: React.ReactNode }) {
  return <div className="field"><div className="field-label"><label htmlFor={htmlFor}>{label}</label>{help ? <InfoTooltip label={`About ${label}`}>{help}</InfoTooltip> : null}</div>{children}</div>;
}

export function Metric({ label, value, foot, icon, caption, delta }: { label: string; value: string; foot: string; icon?: ReactNode; caption?: string; delta?: string }) {
  const help = <InfoTooltip label={`About ${label}`}>{foot}</InfoTooltip>;
  return (
    <div className="metric">
      {icon ? <div className="metric-top"><span className="metric-icon" aria-hidden="true">{icon}</span>{delta && <span className="metric-change">{delta}</span>}{help}</div> : null}
      <div className="metric-label">{label}{icon ? null : help}</div>
      <div className="metric-value" style={{ '--metric-value-length': Math.max(1, Array.from(value).length) } as CSSProperties}>
        {value.split(/(?<=,)/).map((part, index) => <Fragment key={index}>{index > 0 ? <wbr /> : null}{part}</Fragment>)}
      </div>
      {caption ? <div className="metric-foot">{caption}</div> : null}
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
      {providerLabel(name)}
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
        <div className="auth-body">{children}</div>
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
