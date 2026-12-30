import { Actor } from 'apify';
import { totals } from './report.js';
await Actor.main(async () => {
  const { key, period } = await Actor.getInput();
  const rows = await totals(key,period);
  if (rows.length) await Actor.pushData(rows);
});
