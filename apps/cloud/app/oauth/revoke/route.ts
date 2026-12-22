import { transientDatabaseCode } from '@/lib/database-errors';
import { getMcpOAuthClient, revokeMcpOAuthToken } from '@/lib/mcp/oauth-repository';
import { oauthError } from '@/lib/mcp/oauth';

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return oauthError('invalid_request', 'Revocation requests must use form encoding.');
  }
  const clientId = String(form.get('client_id') ?? '');
  const token = String(form.get('token') ?? '');
  try {
    if (!clientId || !(await getMcpOAuthClient(clientId))) return oauthError('invalid_client', 'Unknown client_id.', 401);
    if (!token) return oauthError('invalid_request', 'token is required.');
    await revokeMcpOAuthToken(clientId, token);
  } catch (error) {
    const code = transientDatabaseCode(error);
    console.error(JSON.stringify({ area: 'mcp_oauth', event: 'revocation_failed', reason: code ?? 'internal_error' }));
    return oauthError(code ? 'temporarily_unavailable' : 'server_error', 'Could not confirm token revocation.', code ? 503 : 500);
  }
  return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
}
