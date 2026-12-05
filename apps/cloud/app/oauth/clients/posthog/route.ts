import { posthogClientMetadata } from '@/lib/connections/platforms/posthog-oauth';

export function GET() {
  return Response.json(posthogClientMetadata(), { headers: { 'cache-control': 'public, max-age=300' } });
}
