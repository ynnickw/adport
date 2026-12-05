import { resolveDeployment } from '@/lib/deployment';

// Public source offer for network users, including REST and MCP clients.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.redirect(resolveDeployment().sourceUrl, 307);
}
