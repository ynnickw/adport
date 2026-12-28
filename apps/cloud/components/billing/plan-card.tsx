import { PiCheckBold } from 'react-icons/pi';
import catalog from '@/lib/billing/plan-catalog.json';
import type { UpgradePlanId } from '@/lib/billing/plan-limit';

const STACKS = { free: 1, pro: 2, growth: 3, business: 4 };

const COPY = {
  free: 'Manage your own campaigns.',
  pro: 'Manage campaigns with a teammate.',
  growth: 'Run several brands or client accounts.',
  business: 'Coordinate a larger team across clients.',
};

function Limit({ children }: { children: React.ReactNode }) {
  return <li><PiCheckBold aria-hidden="true" /><span>{children}</span></li>;
}

export function PlanCard({ planId, interval = 'monthly', badge, featured = false, action, note, monitoring }: {
  planId: Exclude<UpgradePlanId, 'enterprise'> | 'free'; interval?: 'monthly' | 'annual'; badge?: string; featured?: boolean;
  action?: React.ReactNode; note?: React.ReactNode;
  monitoring?: boolean;
}) {
  const plan = catalog[planId];
  const free = planId === 'free';
  const annualPrice = (plan.annualPriceEur / 12).toFixed(2);
  const price = !free && interval === 'annual' ? annualPrice : plan.monthlyPriceEur;
  const accountLimits = <>
    <Limit><strong>{plan.maxActiveAccounts}</strong> active ad accounts</Limit>
    <Limit><strong>{plan.maxMembers}</strong> {free ? 'editor' : 'editors'}</Limit>
    <Limit><strong>{plan.maxRetentionDays}</strong> days of audit history</Limit>
  </>;
  const monitoringLimits = <>
    <Limit><strong>{plan.maxAlerts}</strong> {free ? 'email alert' : 'email alerts'} · {plan.alertCheckHours === 1 ? 'hourly' : plan.alertCheckHours === 24 ? 'daily' : `every ${plan.alertCheckHours} hours`}</Limit>
    <Limit><strong>{plan.maxScheduledReports}</strong> {free ? 'scheduled report' : 'scheduled reports'}</Limit>
  </>;
  return <article className={`pricing-card${featured ? ' pricing-card-featured' : ''}`} aria-label={`${plan.name} plan`}>
    {badge ? <span className="pricing-recommended">{badge}</span> : null}
    <header className="pricing-card-header">
      <div className="pricing-plan-title">
        <h3>{plan.name}</h3>
        <span className="plan-art" aria-hidden="true">{Array.from({ length: STACKS[planId] }, (_, index) => <i key={index} />)}</span>
      </div>
      <p className="pricing-description">{COPY[planId]}</p>
    </header>
    <div className="pricing-card-body">
      <div className="pricing-card-offer">
        <div className="pricing-amount"><strong><span className="pricing-value">€{price}</span></strong><span>{free ? 'forever' : '/ month'}</span></div>
        <p className="pricing-billing-note">{free ? 'No card required' : interval === 'annual' ? `€${plan.annualPriceEur} billed yearly` : 'Billed monthly'}</p>
        {action}{note ? <p className="pricing-trial-note">{note}</p> : null}
      </div>
      <ul className="pricing-limits">
        {monitoring && monitoringLimits}
        {accountLimits}
        {!monitoring && monitoringLimits}
        {plan.samlSso && <Limit>SAML single sign-on</Limit>}
      </ul>
    </div>
  </article>;
}
