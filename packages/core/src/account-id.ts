/** Match provider-accepted account aliases before routing or policy checks. */
export function canonicalAccountId(provider: string, value: string): string {
  let id = value.trim();
  if (provider === 'google') id = id.replace(/^customers\//, '').replaceAll('-', '');
  if (provider === 'meta') id = id.replace(/^act_/, '');
  if (['google', 'meta', 'tiktok', 'apple', 'microsoft', 'pinterest', 'linkedin'].includes(provider) && /^\d+$/.test(id)) id = id.replace(/^0+(?=\d)/, '');
  return id;
}

/** Each account once, as the caller first spelled it. */
export function uniqueAccountIds(provider: string, values: readonly string[]): string[] {
  const ids = values.map(value => canonicalAccountId(provider, value));
  return values.filter((_, index) => ids.indexOf(ids[index]!) === index);
}
