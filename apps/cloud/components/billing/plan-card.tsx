import { PiCheckBold } from 'react-icons/pi';
import catalog from '@/lib/billing/plan-catalog.json';
import type { UpgradePlanId } from '@/lib/billing/plan-limit';
import { PricingAgentMarks, PricingProviderStack } from './pricing-integrations';

const STACKS = { reader: 1, operator: 2, premium: 3, agency: 4, enterprise: 5 };

const COPY = {
  reader: ['For individuals', 'Manage your own campaigns.'],
  operator: ['For owners and small teams', 'Manage campaigns with a teammate.'],
  premium: ['For growing teams', 'Run several brands or client accounts.'],
  agency: ['For larger teams', 'Coordinate a larger team across clients.'],
  enterprise: ['For your organization', 'More room for your accounts, team, and audit history.'],
};

function Check() { return <span className="comparison-check" aria-hidden="true"><PiCheckBold /></span>; }

function Limit({ children }: { children: React.ReactNode }) {
  return <li><PiCheckBold aria-hidden="true" /><span>{children}</span></li>;
}

export function PlanCard({ planId, interval = 'monthly', badge, featured = false, action, note, compact = false, monitoring }: {
  planId: UpgradePlanId | 'reader'; interval?: 'monthly' | 'annual'; badge?: string; featured?: boolean;
  action?: React.ReactNode; note?: React.ReactNode;
  compact?: boolean; monitoring?: boolean;
}) {
  const plan = catalog[planId];
  const free = planId === 'reader';
  const annualPrice = plan.annualPriceEur !== null ? (plan.annualPriceEur / 12).toFixed(2) : plan.monthlyPriceEur;
  const price = !free && interval === 'annual' ? annualPrice : plan.monthlyPriceEur;
  const features = ['Preview and approve ad changes', 'Budget caps & protected accounts', `${plan.maxRetentionDays}-day audit history`, 'Unlimited isolated projects', 'Free read-only viewers', 'MCP, CLI, REST & dashboard'];
  if (plan.samlSso) features.push('SAML single sign-on');
  const accountLimits = <>
    <Limit><strong>{plan.maxActiveAccounts ?? 'Unlimited'}</strong> active ad accounts</Limit>
    <Limit><strong>{plan.maxMembers ?? 'Unlimited'}</strong> {free ? 'editor' : 'editors'}</Limit>
    {compact && <Limit><strong>{plan.maxRetentionDays}</strong> days of audit history</Limit>}
  </>;
  const monitoringLimits = <>
    <Limit><strong>{plan.maxAlerts ?? 'Unlimited'}</strong> {free ? 'email alert' : 'email alerts'} · {plan.alertCheckHours === 1 ? 'hourly' : plan.alertCheckHours === 24 ? 'daily' : `every ${plan.alertCheckHours} hours`}</Limit>
    <Limit><strong>{plan.maxScheduledReports ?? 'Unlimited'}</strong> {free ? 'scheduled report' : 'scheduled reports'}</Limit>
  </>;
  return <article className={`pricing-card${featured ? ' pricing-card-featured' : ''}`} aria-label={`${plan.name} plan`}>
    {badge ? <span className="pricing-recommended">{badge}</span> : null}
    <header className="pricing-card-header">
      {!compact && <p className="pricing-eyebrow">{COPY[planId]![0]}</p>}
      <div className="pricing-plan-title">
        <h3>{plan.name}</h3>
        <span className="plan-art" aria-hidden="true">{Array.from({ length: STACKS[planId] }, (_, index) => <i key={index} />)}</span>
      </div>
      <p className="pricing-description">{COPY[planId]![1]}</p>
    </header>
    <div className="pricing-card-body">
      <div className="pricing-card-offer">
        <div className="pricing-amount">{price === null ? <strong className="pricing-custom-amount">Let’s talk</strong> : <><strong data-monthly={plan.monthlyPriceEur ?? undefined} data-annual={annualPrice ?? undefined}><span className="pricing-value">€{price}</span></strong><span>{free ? 'forever' : '/ month'}</span></>}</div>
        <p className="pricing-billing-note">{free ? 'No card required' : price === null ? 'A plan tailored to your organization' : interval === 'annual' ? `€${plan.annualPriceEur} billed yearly` : 'Billed monthly'}</p>
        {action}{note ? <p className="pricing-trial-note">{note}</p> : null}
      </div>
      <ul className="pricing-limits">
        {monitoring && monitoringLimits}
        {accountLimits}
        {!monitoring && monitoringLimits}
        {compact && plan.samlSso && <Limit>SAML single sign-on</Limit>}
      </ul>
      {!compact ? <><p className="pricing-list-title">Included with {plan.name}</p>
      <ul className="pricing-features">{features.map(feature => <li key={feature}><Check /><span>{feature}</span></li>)}
          <li className="pricing-platform-feature"><span className="pricing-platform-label"><Check /><span>Ad platforms</span></span><PricingProviderStack planName={plan.name} /></li>
          <li className="pricing-ai-feature"><span className="pricing-platform-label"><Check /><span>ChatGPT &amp; Claude</span></span><PricingAgentMarks /></li>
          <li className="pricing-ai-feature"><span className="pricing-platform-label"><Check /><span>Any MCP client</span></span><PricingAgentMarks mcp /></li>
      </ul></> : null}
    </div>
  </article>;
}
