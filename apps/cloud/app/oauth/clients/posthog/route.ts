import { posthogClientMetadata } from '@/lib/cloud/posthog-oauth';

export function GET() {
  return Response.json(posthogClientMetadata(), { headers: { 'cache-control': 'public, max-age=300' } });
}
