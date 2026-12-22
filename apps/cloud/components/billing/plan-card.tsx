import { PiCheckBold } from 'react-icons/pi';
import catalog from '@/lib/billing/plan-catalog.json';
import type { UpgradePlanId } from '@/lib/billing/plan-limit';
import { PricingAgentMarks, PricingProviderStack } from './pricing-integrations';

const COPY = {
  operator: ['For owners and small teams', 'Manage more ad accounts with a teammate.'],
  premium: ['For growing teams', 'Keep brands, departments, and projects organized in one place.'],
  agency: ['For larger teams', 'Coordinate more accounts and people across your organization.'],
  enterprise: ['For your organization', 'More room for your accounts, team, and audit history.'],
};

function Check() { return <span className="comparison-check" aria-hidden="true"><PiCheckBold /></span>; }

export function PlanCard({ planId, interval = 'monthly', badge, featured = false, action, note, compact = false, monitoring }: {
  planId: UpgradePlanId; interval?: 'monthly' | 'annual'; badge?: string; featured?: boolean;
  action?: React.ReactNode; note?: React.ReactNode;
  compact?: boolean; monitoring?: boolean;
}) {
  const plan = catalog[planId];
  const annualPrice = plan.annualPriceEur !== null ? (plan.annualPriceEur / 12).toFixed(2) : plan.monthlyPriceEur;
  const price = interval === 'annual' ? annualPrice : plan.monthlyPriceEur;
  const features = ['Preview and approve ad changes', 'Budget caps & protected accounts', `${plan.maxRetentionDays}-day audit history`, 'Unlimited isolated projects', 'Free read-only viewers', 'MCP, CLI, REST & dashboard'];
  if (plan.samlSso) features.push('SAML single sign-on');
  return <article className={`pricing-card${featured ? ' pricing-card-featured' : ''}`} aria-label={`${plan.name} plan`}>
    {badge ? <span className="pricing-recommended">{badge}</span> : null}
    <header className="pricing-card-header">{!compact ? <p className="pricing-eyebrow">{COPY[planId]![0]}</p> : null}<h3>{plan.name}</h3>{!compact ? <p className="pricing-description">{COPY[planId]![1]}</p> : null}</header>
    <div className="pricing-card-body">
      <div className="pricing-amount">{price === null ? <strong className="pricing-custom-amount">Let’s talk</strong> : <><strong data-monthly={plan.monthlyPriceEur ?? undefined} data-annual={annualPrice ?? undefined}><span className="pricing-value">€{price}</span></strong><span>/ month</span></>}</div>
      <p className="pricing-billing-note">{price === null ? 'A plan tailored to your organization' : interval === 'annual' ? `€${plan.annualPriceEur} billed yearly` : 'Billed monthly'}</p>
      <div className="pricing-limits">{monitoring ? <>
        <span><strong>{plan.maxAlerts ?? 'Unlimited'}</strong> active alerts</span>
        <span>Checked {plan.alertCheckHours === 1 ? 'hourly' : `every ${plan.alertCheckHours} hours`}</span>
        <span><strong>{plan.maxScheduledReports ?? 'Unlimited'}</strong> scheduled reports</span>
      </> : <><span><strong>{plan.maxActiveAccounts ?? 'Unlimited'}</strong> active ad accounts</span><span><strong>{plan.maxMembers ?? 'Unlimited'}</strong> editors</span>{compact ? <span><strong>{plan.maxRetentionDays}</strong> days of audit history</span> : null}{compact && plan.samlSso ? <span>SAML single sign-on</span> : null}</>}</div>
      {action}{note ? <p className="pricing-trial-note">{note}</p> : null}
      {!compact ? <><p className="pricing-list-title">Included with {plan.name}</p>
      <ul className="pricing-features">{features.map(feature => <li key={feature}><Check /><span>{feature}</span></li>)}
          <li className="pricing-platform-feature"><span className="pricing-platform-label"><Check /><span>Ad platforms</span></span><PricingProviderStack planName={plan.name} /></li>
          <li className="pricing-ai-feature"><span className="pricing-platform-label"><Check /><span>ChatGPT &amp; Claude</span></span><PricingAgentMarks /></li>
          <li className="pricing-ai-feature"><span className="pricing-platform-label"><Check /><span>Any MCP client</span></span><PricingAgentMarks mcp /></li>
      </ul></> : null}
    </div>
  </article>;
}
