import { NextResponse, type NextRequest } from 'next/server';
import { verifiedGrokShopping } from '@/lib/auth/grok-shopping';
import { updateSession } from '@/lib/supabase/proxy';

export async function proxy(request: NextRequest) {
  // These routes authorize requests independently of browser sessions.
  if (['/api/discord/interactions', '/api/slack/commands', '/api/slack/run'].includes(request.nextUrl.pathname)) return NextResponse.next();
  if (request.nextUrl.pathname === '/oauth/clients/gravity' || request.nextUrl.pathname === '/oauth/clients/posthog' || request.nextUrl.pathname === '/api/public-support' || request.nextUrl.pathname === '/api/ebay/account-deletion' || request.nextUrl.pathname === '/mcp' || request.nextUrl.pathname === '/mcp/claude' || request.nextUrl.pathname === '/source') return NextResponse.next();
  const response = await updateSession(request);
  if (await verifiedGrokShopping(request)) {
    response.headers.set('X-Adport-Verified-Agent', 'grok-shopping');
    response.headers.set('Cache-Control', 'private, no-store');
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
