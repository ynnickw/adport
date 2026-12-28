import type { Rule, RuleContext, RulePack } from '../types.js';

/** False when the status says that the campaign is stopped or over. Provider vocabularies differ, and an ENDING_SOON campaign still runs. */
function mayBeActive(status = ''): boolean {
  return !/(PAUS|DISABLE|REMOV|DELET|CLOS|ARCHIV|ENDED|COMPLET|CANCEL)/i.test(status);
}

/** Rough units per US dollar for currencies with small units. Only the size matters: a limit of 50 must not mean 30 cents. */
const CURRENCY_SCALE: Record<string, number> = {
  JPY: 150, KRW: 1400, IDR: 16_000, VND: 25_000, HUF: 350, CLP: 950, COP: 4000, ARS: 1400, PYG: 7500, CRC: 500, UYU: 40,
  INR: 85, PKR: 280, BDT: 120, LKR: 300, NPR: 140, PHP: 57, THB: 33, TWD: 32, RUB: 90, UAH: 41, KZT: 500, CZK: 22, ISK: 130, RSD: 105,
  TRY: 40, EGP: 50, NGN: 1500, KES: 130, TZS: 2500, UGX: 3700, DZD: 130, MXN: 18, ZAR: 18, SEK: 10, NOK: 10, DKK: 7, HKD: 8, CNY: 7,
};
const spendLimit = (ctx: RuleContext, limit: number) => limit * (CURRENCY_SCALE[ctx.currency ?? ''] ?? 1);
const money = (ctx: RuleContext, value?: number) => [value, ctx.currency].filter((part) => part !== undefined).join(' ');

const zeroConversionSpend: Rule = {
  id: 'zero-conversion-spend',
  title: 'Active campaign spending with zero conversions',
  description: 'Flags campaigns that spent above the threshold over the range without a single tracked conversion.',
  evaluate(ctx) {
    const minSpend = spendLimit(ctx, ctx.config.zero_conversion_min_spend!);
    return ctx.rows
      .filter((row) => mayBeActive(row.entity.status))
      .filter((row) => (row.metrics.spend ?? 0) >= minSpend && row.metrics.conversions === 0)
      .map((row) => ({
        entity: row.entity,
        severity: (row.metrics.spend ?? 0) >= minSpend * 3 ? ('critical' as const) : ('warn' as const),
        title: `"${row.entity.name}" spent ${money(ctx, row.metrics.spend)} with 0 conversions`,
        detail:
          `Campaign ${row.entity.id} spent ${money(ctx, row.metrics.spend)} between ${ctx.range.start} and ${ctx.range.end} ` +
          'without any tracked conversion. Either conversion tracking is broken or the spend is wasted.',
        recommendation:
          'Verify conversion tracking first; if tracking is correct, pause the campaign and rework targeting/creative.',
        // Without a status the campaign may be paused already.
        proposedAction: row.entity.status ? ctx.actions.pauseCampaign?.(ctx.accountId, row.entity.id) : undefined,
        metrics: row.metrics,
      }));
  },
};

const lowCtr: Rule = {
  id: 'low-ctr',
  title: 'High impressions with very low CTR',
  description: 'Flags campaigns whose creative/targeting is not resonating (lots of impressions, few clicks).',
  evaluate(ctx) {
    const minImpressions = ctx.config.low_ctr_min_impressions!;
    const threshold = ctx.config.low_ctr_threshold_pct!;
    return ctx.rows
      .filter((row) => mayBeActive(row.entity.status))
      .filter((row) => (row.metrics.impressions ?? 0) >= minImpressions && (row.metrics.ctr ?? 100) < threshold)
      .map((row) => ({
        entity: row.entity,
        severity: 'warn' as const,
        title: `"${row.entity.name}" CTR ${row.metrics.ctr}% over ${row.metrics.impressions} impressions`,
        detail: `CTR is below ${threshold}% despite meaningful reach. The ad or audience likely needs work.`,
        recommendation: 'Review creative and audience targeting; test new headlines/assets before touching budgets.',
        metrics: row.metrics,
      }));
  },
};

const cpaOutlier: Rule = {
  id: 'cpa-outlier',
  title: 'Campaign CPA far above account median',
  description: 'Flags active converting campaigns whose cost per conversion is a large multiple of the account median.',
  evaluate(ctx) {
    const multiplier = ctx.config.cpa_outlier_multiplier!;
    const converting = ctx.rows.filter((row) => (row.metrics.conversions ?? 0) > 0 && (row.metrics.cpa ?? 0) > 0);
    if (converting.length < 3) return [];
    const cpas = converting.map((row) => row.metrics.cpa!).sort((a, b) => a - b);
    const middle = cpas.length / 2;
    const median = (cpas[Math.ceil(middle - 1)]! + cpas[Math.floor(middle)]!) / 2;
    return converting
      .filter((row) => mayBeActive(row.entity.status))
      .filter((row) => row.metrics.cpa! > median * multiplier)
      .map((row) => ({
        entity: row.entity,
        severity: 'warn' as const,
        title: `"${row.entity.name}" CPA ${money(ctx, row.metrics.cpa)} vs account median ${money(ctx, Math.round(median * 100) / 100)}`,
        detail: `Cost per conversion is more than ${multiplier}× the account median over the range.`,
        recommendation: 'Shift budget toward lower-CPA campaigns, or tighten targeting/bids here.',
        metrics: row.metrics,
      }));
  },
};

const negativeRoas: Rule = {
  id: 'negative-roas',
  title: 'Campaign returning less than it spends',
  description: 'Flags campaigns with tracked revenue whose ROAS is below break-even.',
  evaluate(ctx) {
    const minSpend = spendLimit(ctx, ctx.config.roas_min_spend!);
    return ctx.rows
      .filter((row) => mayBeActive(row.entity.status))
      .filter(
        (row) =>
          (row.metrics.spend ?? 0) >= minSpend &&
          (row.metrics.conversion_value ?? 0) > 0 &&
          row.metrics.roas !== undefined && row.metrics.roas < 1,
      )
      .map((row) => ({
        entity: row.entity,
        severity: 'warn' as const,
        title: `"${row.entity.name}" ROAS ${row.metrics.roas} (below break-even)`,
        detail: `Spent ${money(ctx, row.metrics.spend)} for ${money(ctx, row.metrics.conversion_value)} in tracked revenue over the range.`,
        recommendation: 'Check margins and attribution windows; consider bid/budget reduction or audience changes.',
        metrics: row.metrics,
      }));
  },
};

export const corePerformancePack: RulePack = {
  name: 'core-performance',
  version: '0.1.0',
  rules: [zeroConversionSpend, lowCtr, cpaOutlier, negativeRoas],
  // Spend limits are about US dollars. Currencies with small units use more units.
  defaults: {
    zero_conversion_min_spend: 50,
    low_ctr_min_impressions: 5000,
    low_ctr_threshold_pct: 0.5,
    cpa_outlier_multiplier: 2.5,
    roas_min_spend: 50,
  },
};
