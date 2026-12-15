import { transientDatabaseCode } from '@/lib/database-errors';
import {
  exchangeMcpAuthorizationCode,
  exchangeMcpRefreshToken,
  getMcpOAuthClient,
} from '@/lib/mcp/oauth-repository';
import { OAuthGrantError, oauthError, validateRedirectUri, validateResource, verifyAccessTokenSignature } from '@/lib/mcp/oauth';
import { captureProductEvent } from '@/lib/product-analytics/product-analytics';

function tokenResponse(pair: Awaited<ReturnType<typeof exchangeMcpAuthorizationCode>>) {
  return Response.json({
    access_token: pair.accessToken,
    token_type: 'Bearer',
    expires_in: pair.expiresIn,
    refresh_token: pair.refreshToken,
    scope: pair.scopes.join(' '),
  }, { headers: { 'cache-control': 'no-store', pragma: 'no-cache' } });
}

function oauthDiagnostic(event: string, details: Record<string, unknown> = {}) {
  console.info(JSON.stringify({ area: 'mcp_oauth', event, ...details }));
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return oauthError('invalid_request', 'Token requests must use form encoding.');
  }
  const grantType = String(form.get('grant_type') ?? '');
  try {
    const clientId = String(form.get('client_id') ?? '');
    const client = clientId ? await getMcpOAuthClient(clientId) : undefined;
    if (!client) return oauthError('invalid_client', 'Unknown client_id.', 401);
    const resource = validateResource(String(form.get('resource') ?? ''));
    if (grantType === 'authorization_code') {
      const code = String(form.get('code') ?? '');
      const codeVerifier = String(form.get('code_verifier') ?? '');
      const redirectUri = validateRedirectUri(String(form.get('redirect_uri') ?? ''));
      if (!code || !codeVerifier) throw new OAuthGrantError('code and code_verifier are required.');
      const pair = await exchangeMcpAuthorizationCode({ clientId, code, codeVerifier, redirectUri, resource });
      try {
        const claims = verifyAccessTokenSignature(pair.accessToken);
        const name = client.clientName.toLowerCase();
        const agent = name.includes('codex') ? 'codex' : name.includes('chatgpt') ? 'chatgpt' : name.includes('claude') ? 'claude' : name.includes('cursor') ? 'cursor' : 'other';
        if (claims.organization_id) captureProductEvent({ userId: claims.sub, organizationId: claims.organization_id }, { event: 'agent_connected', agent });
      } catch { /* Analytics must not invalidate an issued authorization grant. */ }
      oauthDiagnostic('authorization_code_exchanged');
      return tokenResponse(pair);
    }
    if (grantType === 'refresh_token') {
      const refreshToken = String(form.get('refresh_token') ?? '');
      if (!refreshToken) throw new OAuthGrantError('refresh_token is required.');
      const pair = await exchangeMcpRefreshToken({
        clientId,
        refreshToken,
        scopes: form.has('scope') ? String(form.get('scope')) : undefined,
        resource,
      });
      oauthDiagnostic('refresh_exchanged', { reusedRotatedToken: pair.reusedRotatedToken === true });
      return tokenResponse(pair);
    }
    return oauthError('unsupported_grant_type', 'Supported grant types are authorization_code and refresh_token.');
  } catch (error) {
    const code = transientDatabaseCode(error);
    const grant = error instanceof OAuthGrantError;
    oauthDiagnostic('token_exchange_rejected', {
      grantType: ['authorization_code', 'refresh_token'].includes(grantType) ? grantType : 'unknown',
      reason: grant ? error.reason : code ?? 'internal_error',
    });
    if (grant) return oauthError('invalid_grant', error.message);
    return code ? oauthError('temporarily_unavailable', 'Token service temporarily unavailable.', 503)
      : oauthError('server_error', 'Token exchange could not complete.', 500);
  }
}
