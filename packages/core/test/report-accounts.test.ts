import { describe, expect, it } from 'vitest';
import { reportAccounts, type ReportRow } from '../src/index.js';

const row = (id: string, status: string, spend: number, level: ReportRow['entity']['level'] = 'campaign'): ReportRow =>
  ({ provider: 'google', accountId: '1', entity: { level, id, name: id, status }, metrics: { spend, clicks: 0 } });
const read = (rows: ReportRow[], limit = 10) => reportAccounts(['1'], limit, async () => ({ rows }));

describe('deleted items in a report', () => {
  it.each(['DELETED', 'REMOVED', 'Deleted'])('leaves out %s items without results and keeps those with results', async (status) => {
    const report = await read([row('old', status, 0), row('spent', status, 5), row('paused', 'PAUSED', 0), row('account', status, 0, 'account')]);
    expect(report.rows.map(({ entity }) => entity.id)).toEqual(['spent', 'paused', 'account']);
    expect(report.truncated).toBeUndefined();
  });

  it('still says that there are more rows when it left some out', async () => {
    expect(await read([row('old', 'REMOVED', 0), row('a', 'PAUSED', 1), row('b', 'PAUSED', 1)], 2)).toMatchObject({ truncated: true, rows: [{ entity: { id: 'a' } }, { entity: { id: 'b' } }] });
  });
});
