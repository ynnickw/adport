import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { billingConfigured, billingPlanConfigured, stripePriceId, planForPrice } from '@/lib/billing/billing';
import { resetEnvForTests } from '@/lib/env';

const STRIPE_ENV_KEYS = [
  'STRIPE_SECRET_KEY', 'STRIPE_BUSINESS_PRICE_ID', 'STRIPE_BUSINESS_ANNUAL_PRICE_ID',
  'STRIPE_PRO_PRICE_ID', 'STRIPE_PRO_ANNUAL_PRICE_ID', 'STRIPE_GROWTH_PRICE_ID', 'STRIPE_GROWTH_ANNUAL_PRICE_ID',
  'STRIPE_AGENCY_V2_PRICE_ID', 'STRIPE_AGENCY_V2_ANNUAL_PRICE_ID', 'STRIPE_LEGACY_PRICE_PLAN_MAP',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_OPERATOR_PRICE_ID',
  'STRIPE_OPERATOR_ANNUAL_PRICE_ID',
  'STRIPE_PREMIUM_PRICE_ID',
  'STRIPE_PREMIUM_ANNUAL_PRICE_ID',
  'STRIPE_AGENCY_PRICE_ID',
  'STRIPE_AGENCY_ANNUAL_PRICE_ID',
] as const;

function clearStripeEnvironment() {
  for (const key of STRIPE_ENV_KEYS) delete process.env[key];
  resetEnvForTests();
}
beforeEach(clearStripeEnvironment);
afterEach(clearStripeEnvironment);

describe('Stripe billing configuration', () => {
  it('prefers current Business prices and recognizes earlier webhook prices', () => {
    process.env.STRIPE_AGENCY_V2_PRICE_ID = 'price_previous';
    process.env.STRIPE_BUSINESS_PRICE_ID = 'price_business';
    process.env.STRIPE_BUSINESS_ANNUAL_PRICE_ID = 'price_business_year';
    resetEnvForTests();
    expect(stripePriceId('business', 'monthly')).toBe('price_business');
    expect(stripePriceId('business', 'annual')).toBe('price_business_year');
    for (const id of ['price_previous', 'price_business', 'price_business_year']) expect(planForPrice(id)).toBe('business');
  });

  it('enables each paid plan independently after the shared Stripe configuration is present', () => {
    expect(billingConfigured()).toBe(false);

    process.env.STRIPE_SECRET_KEY = 'rk_live_test';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
    process.env.STRIPE_PRO_PRICE_ID = 'price_operator';
    process.env.STRIPE_PRO_ANNUAL_PRICE_ID = 'price_operator_annual';
    process.env.STRIPE_GROWTH_PRICE_ID = 'price_premium';
    process.env.STRIPE_GROWTH_ANNUAL_PRICE_ID = 'price_premium_annual';
    process.env.STRIPE_AGENCY_V2_PRICE_ID = 'price_agency';
    process.env.STRIPE_AGENCY_V2_ANNUAL_PRICE_ID = 'price_agency_annual';
    resetEnvForTests();

    expect(billingConfigured()).toBe(true);
    expect(billingPlanConfigured('pro', 'monthly')).toBe(true);
    expect(billingPlanConfigured('pro', 'annual')).toBe(true);
    expect(billingPlanConfigured('growth', 'monthly')).toBe(true);
    expect(billingPlanConfigured('growth', 'annual')).toBe(true);
    expect(billingPlanConfigured('business', 'monthly')).toBe(true);
    expect(billingPlanConfigured('business', 'annual')).toBe(true);
    expect(stripePriceId('pro', 'monthly')).toBe('price_operator');
    expect(stripePriceId('pro', 'annual')).toBe('price_operator_annual');
    expect(stripePriceId('growth', 'monthly')).toBe('price_premium');
    expect(stripePriceId('growth', 'annual')).toBe('price_premium_annual');
    expect(stripePriceId('business', 'monthly')).toBe('price_agency');
    expect(stripePriceId('business', 'annual')).toBe('price_agency_annual');
  });
});

 it('accepts grandfathered prices for webhooks without offering them to new checkouts', () => {
   process.env.STRIPE_OPERATOR_PRICE_ID = 'price_operator_old';
   process.env.STRIPE_PREMIUM_PRICE_ID = 'price_premium_old';
   process.env.STRIPE_AGENCY_PRICE_ID = 'price_agency_old';
   process.env.STRIPE_GROWTH_PRICE_ID = 'price_growth_new';
   process.env.STRIPE_LEGACY_PRICE_PLAN_MAP = JSON.stringify({price_older_agency:'agency'});
   resetEnvForTests();
   expect(planForPrice('price_premium_old')).toBe('growth');
   expect(planForPrice('price_operator_old')).toBe('pro');
   expect(planForPrice('price_agency_old')).toBe('business');
   expect(planForPrice('price_older_agency')).toBe('business');
   expect(planForPrice('price_growth_new')).toBe('growth');
   expect(stripePriceId('growth','monthly')).toBe('price_growth_new');
   expect(() => stripePriceId('business','monthly')).toThrow('not configured');
 });
