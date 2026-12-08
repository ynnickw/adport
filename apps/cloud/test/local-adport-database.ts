import ports from '../../../scripts/cloud/disposable-ports.json';

export function isLocalAdportTestDatabase(url: URL) {
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) return false;
  const disposable = process.env.ADPORT_CI_INTEGRATION === '1' && process.env.ADPORT_RUN_DATABASE_TESTS === '1';
  const bases = disposable ? [...ports.preferredBases, ...ports.legacyBases] : ports.legacyBases;
  return bases.some(base => url.port === String(base + 2));
}
