/** Like Promise.all over the values, with at most limit calls at the same time. */
export async function mapBounded<T, R>(values: T[], limit: number, map: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => { while (next < values.length) { const index = next++; results[index] = await map(values[index]!); } }));
  return results;
}
