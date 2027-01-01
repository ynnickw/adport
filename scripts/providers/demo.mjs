import { createInterface } from 'node:readline/promises';
import { SyntheticProvider, syntheticSeed } from '../../packages/core/dist/index.js';

const provider = new SyntheticProvider({
  load: async () => syntheticSeed(),
  save: async () => { throw new Error('The demo is read-only.'); },
});
const accounts = await provider.listAccounts();
console.log('Offline campaign report · synthetic data · last 7 days');
for (const [index, account] of accounts.entries()) console.log(index + 1, account.name, account.currency);
const input = createInterface({ input: process.stdin, output: process.stdout });
try {
  const selection = process.argv[2] ?? await input.question('Choose an account [1]: ');
  const account = accounts[Number(selection.trim() || '1') - 1];
  if (!account) throw new Error('Choose a listed account number.');
  const report = await provider.report({
    accountIds: [account.id], level: 'campaign', dateRange: 'last_7_days',
    metrics: ['spend', 'clicks', 'conversions', 'cpa'],
  });
  console.table(report.rows.map(({ entity, currency, metrics }) => ({ campaign: entity.name, currency, ...metrics })));
} finally {
  input.close();
}
