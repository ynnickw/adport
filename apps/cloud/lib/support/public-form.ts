/** Origin and response rules shared by the public forms on adport.dev. */
export function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  if (['https://adport.dev', 'https://www.adport.dev', 'https://app.adport.dev'].includes(origin)) return origin;
  if (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return origin;
  return null;
}

export function respond(request: Request, body: unknown, status = 200): Response {
  const origin = allowedOrigin(request);
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Vary': 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      ...(status === 429 ? { 'Retry-After': '60' } : {}),
    },
  });
}

export function OPTIONS(request: Request): Response {
  const origin = allowedOrigin(request);
  if (!origin) return respond(request, { error: 'Origin not allowed.' }, 403);
  return new Response(null, { status: 204, headers: {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  } });
}
