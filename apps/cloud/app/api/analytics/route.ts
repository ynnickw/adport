import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { analyticsConfig, analyticsPreference, captureProductEvent, setAnalyticsPreference } from '@/lib/product-analytics/product-analytics';
import { ANALYTICS_PAGES } from '@/lib/product-analytics/analytics-pages';
import { billingInteractionSchema } from '@/lib/product-analytics/analytics-events';
import { enforceRateLimit } from '@/lib/repository';
import { env } from '@/lib/env';
import { HttpError, apiError, noStoreJson } from '@/lib/http';

const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preference'), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('page'), page: z.enum(ANALYTICS_PAGES) }).strict(),
  z.object({ action: z.literal('billing'), projectId: z.string().uuid(), interaction: billingInteractionSchema }).strict(),
]);

export async function GET() {
  try {
    const principal = await sessionPrincipal();
    return noStoreJson({ configured: Boolean(analyticsConfig()), enabled: await analyticsPreference(principal.userId!) });
  } catch { return noStoreJson({ error: 'Sign in to manage analytics.' }, 401); }
}

export async function POST(request: Request) {
  try {
    if (request.headers.get('origin') !== new URL(env().ADPORT_CLOUD_BASE_URL).origin) throw new HttpError('Invalid origin.', 403);
    const input = inputSchema.parse(await request.json());
    const principal = await sessionPrincipal(input.action === 'billing' ? input.projectId : undefined).catch(() => { throw new HttpError('Sign in to manage analytics.', 401); });
    if (!(input.action === 'preference' && !input.enabled) && !await enforceRateLimit(`analytics:${principal.userId}`, 90)) throw new HttpError('Please try again shortly.', 429);
    if (input.action === 'preference') {
      await setAnalyticsPreference(principal.userId!, input.enabled);
      if (input.enabled) captureProductEvent(principal, { event: 'analytics_enabled' });
      return noStoreJson({ enabled: input.enabled });
    }
    if (input.action === 'billing') {
      if (analyticsConfig() && await analyticsPreference(principal.userId!) === true) captureProductEvent(principal, input.interaction);
    } else captureProductEvent(principal, { event: 'dashboard_viewed', page: input.page });
    return noStoreJson({ accepted: true });
  } catch (error) { return apiError(error, error instanceof HttpError ? error.status : 400); }
}
