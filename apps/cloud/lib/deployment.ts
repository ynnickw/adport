import 'server-only';

export type DeploymentMode = 'hosted' | 'self-managed';

function httpUrl(input: string | undefined, field: string): URL {
  let value: URL;
  try { value = new URL(input ?? ''); } catch { throw new Error(field + ' must be a valid HTTP(S) URL.'); }
  if (!['https:', 'http:'].includes(value.protocol) || value.username || value.password) throw new Error(field + ' must be a valid HTTP(S) URL without credentials.');
  return value;
}

export function resolveDeployment(settings: Record<string, string | undefined> = process.env): { mode: DeploymentMode; sourceUrl: string } {
  const mode = settings.ADPORT_DEPLOYMENT_MODE ?? 'hosted';
  if (mode !== 'hosted' && mode !== 'self-managed') throw new Error('Unknown Adport deployment mode.');
  if (mode === 'self-managed') {
    const base = httpUrl(settings.ADPORT_CLOUD_BASE_URL, 'ADPORT_CLOUD_BASE_URL');
    if (settings.VERCEL || base.hostname === 'adport.dev' || base.hostname.endsWith('.adport.dev')) {
      throw new Error('Self-managed mode cannot be used on the managed Adport deployment.');
    }
    if (settings.STRIPE_SECRET_KEY || settings.STRIPE_WEBHOOK_SECRET) throw new Error('Self-managed mode does not use hosted billing credentials.');
    return { mode, sourceUrl: httpUrl(settings.ADPORT_SOURCE_URL, 'ADPORT_SOURCE_URL').href };
  }
  const sha = settings.VERCEL_GIT_COMMIT_SHA;
  return { mode, sourceUrl: settings.ADPORT_SOURCE_URL
    ? httpUrl(settings.ADPORT_SOURCE_URL, 'ADPORT_SOURCE_URL').href
    : 'https://github.com/ynnickw/adport' + (sha && /^[a-f0-9]{40}$/i.test(sha) ? '/tree/' + sha : '') };
}

export function isSelfManaged(): boolean {
  return resolveDeployment().mode === 'self-managed';
}
