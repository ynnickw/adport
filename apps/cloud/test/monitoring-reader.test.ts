import { afterEach, expect, it, vi } from 'vitest';
import { CONCURRENCY, pool } from '@/lib/monitoring/reader';

afterEach(() => { vi.restoreAllMocks(); });

it('gives up when work cannot be claimed, but goes on after a job failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const claim = vi.fn().mockRejectedValue(new Error('missing column'));
  expect(await pool(Date.now() + 200, claim)).toBe(CONCURRENCY);
  expect(claim).toHaveBeenCalledTimes(CONCURRENCY);

  const done: number[] = [];
  let next = 0;
  expect(await pool(Date.now() + 5_000, async () => {
    const id = next++;
    return id < 10 ? async () => { if (id < 5) throw new Error('failed'); done.push(id); } : undefined;
  })).toBe(5);
  expect(done).toEqual([5, 6, 7, 8, 9]);
});
