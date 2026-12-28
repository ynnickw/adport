import { describe, expect, it } from 'vitest';
import codes from '../src/ui/currency-minor-units.json';
import { widget } from './widget-harness.js';

// Exercise every published code, including historical reporting currencies.
// Additional codes known to the runtime get the runtime's own display precision.
const currencies = new Map<string, number | undefined>(Intl.supportedValuesOf('currency').map(code => [code, undefined]));
for (const group of [codes.isoMinorUnits, codes.additionalGoogleCodes]) {
  for (const [unit, list] of Object.entries(group)) {
    for (const code of list.split(' ')) currencies.set(code, unit === 'N.A.' ? undefined : Number(unit));
  }
}

const locales = ['en-US', 'de-DE', 'ar-EG-u-nu-arab'];
const google = { lowTopOfPageBidMicros: '1387085', highTopOfPageBidMicros: '5080555' };

describe('localized bid and spend views', () => {
  it.each(locales)('formats the reference currencies throughout the rendered widgets in %s', locale => {
    const ui = widget();
    ui.message({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale } });
    for (const [currency, digits] of currencies) {
      const style: Intl.NumberFormatOptions = currency === 'XXX' ? {} : { style: 'currency', currency };
      const precision = currency === 'XXX' ? 2 : digits;
      const format = new Intl.NumberFormat(locale, { ...style, minimumFractionDigits: precision, maximumFractionDigits: precision });
      const low = format.format(1.387085), high = format.format(5.080555);
      const range = low + '–' + high;
      const verify = (tool: string, data: object, expected: string) => {
        ui.render('data', { ...data, currency }, tool);
        expect(ui.app.innerHTML, tool + ' ' + currency).toContain('<span class="planning-number">' + expected + '</span>');
      };
      verify('google_keyword_ideas', { results: [{ text: 'sample', keywordIdeaMetrics: google }] }, range);
      verify('google_keyword_historical_metrics', { results: [{ text: 'sample', keywordMetrics: google }] }, range);
      for (const tool of ['microsoft_keyword_ideas', 'microsoft_keyword_historical_metrics']) {
        verify(tool, { rows: [{ Keyword: 'sample', SuggestedBid: 1.387085 }] }, low);
      }
      verify('microsoft_keyword_traffic_estimates', { rows: [{ AdGroupEstimates: [{ KeywordEstimates: [
        { Keyword: 'sample', Maximum: { TotalCost: 5.080555 } },
      ] }] }] }, high);
      verify('spotify_bid_estimate', { bid_estimate_min: 1387085, bid_estimate_max: 5080555, cost_model: 'CPM' }, range);
      ui.render('report', { rows: [{ provider: 'google', accountId: 'test', currency, entity: { name: 'sample' }, metrics: { spend: 1.387085 } }] });
      expect(ui.app.innerHTML, 'spend ' + currency).toContain('<small>Spend</small><strong>' + low + '</strong>');
    }
  });

  it('accepts legacy host locales, keeps the last valid locale on bad input and re-renders saved results', () => {
    const ui = widget({ locale: 'de_DE' });
    ui.render('data', { currency: ' iqD ', results: [{ text: 'sample', keywordIdeaMetrics: google }] }, 'google_keyword_ideas');
    expect(ui.app.innerHTML).toContain('1,387\u00a0IQD–5,081\u00a0IQD');
    ui.message({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'bad/locale' } });
    expect(ui.app.innerHTML).toContain('1,387\u00a0IQD–5,081\u00a0IQD');
    ui.details.open = true;
    ui.globals({ locale: 'en_US' });
    expect(ui.app.innerHTML).toContain('IQD\u00a01.387–IQD\u00a05.081');
    expect(ui.details.open).toBe(true);
  });

  it('keeps tiny numeric estimates, partial bounds and explicitly missing currencies distinguishable', () => {
    const ui = widget();
    ui.render('data', { currency: 'USD', rows: [{ Keyword: 'sample', SuggestedBid: 1e-7 }] }, 'microsoft_keyword_ideas');
    expect(ui.app.innerHTML).toContain('&lt;$0.01');
    ui.render('data', { value: { currency: 'XXX', bid_estimate_min: 0, cost_model: 'CPCL' } }, 'spotify_bid_estimate');
    expect(ui.app.innerHTML).toContain('Low 0.00');
    expect(ui.app.innerHTML.match(/Account currency unavailable/g)).toHaveLength(1);
    expect(ui.app.innerHTML).toContain('CPCL');
    // Fields of Meta's ad account delivery estimate reference. It returns people, not money.
    ui.render('data', { estimates: [{ estimate_mau_lower_bound: 22000, estimate_mau_upper_bound: 25900, estimate_ready: true, targeting_optimization_types: [] }] }, 'meta_delivery_estimate');
    expect(ui.app.innerHTML).toContain('>22000<');
    expect(ui.app.innerHTML).toContain('>25900<');
    expect(ui.app.innerHTML).not.toContain('Account currency unavailable');
    // An estimate in micros is money on every platform, so without a currency the card has to say so.
    ui.render('data', { minimum_bid_micros: 1387085 }, 'pinterest_audience_estimate');
    expect(ui.app.innerHTML).toContain('>1.39<');
    expect(ui.app.innerHTML).toContain('Account currency unavailable');
  });
});
