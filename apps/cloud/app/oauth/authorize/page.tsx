import { redirect } from 'next/navigation';
import { BrandLockup } from '@/components/connections/logos';
import { ConsentView } from './consent-view';
import { AuthFrame } from '@/components/ui/ui';
import { getMcpOAuthClient } from '@/lib/mcp/oauth-repository';
import { sessionPrincipal } from '@/lib/auth/principal';
import { validateAuthorizationRequest } from '@/lib/mcp/oauth';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';
import { listProjectAccess } from '@/lib/organizations/workspaces';
import { connectedCatalogProviders } from '@/lib/assistants/tool-catalog';

export const dynamic = 'force-dynamic';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AuthorizePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const item = first(value);
    if (item !== undefined) params.set(key, item);
  }
  const clientId = params.get('client_id') ?? '';
  const client = await getMcpOAuthClient(clientId);
  if (!client) return <AuthorizationError message="This MCP client is not registered with Adport." />;
  let authorization;
  try {
    authorization = validateAuthorizationRequest(params, client);
  } catch (error) {
    return <AuthorizationError message={error instanceof Error ? error.message : 'Invalid authorization request.'} />;
  }

  const supabase = await createClient();
  const { data } = await verifiedUser(supabase);
  if (!data.user) redirect(`/login?return_to=${encodeURIComponent(`/oauth/authorize?${params.toString()}`)}`);
  const projects = await listProjectAccess(data.user.id);
  if (!projects.length) {
    return <AuthorizationError message="Sign in with the invited account and accept your Adport invitation before connecting." />;
  }
  const principal = await sessionPrincipal();
  const providers = await connectedCatalogProviders(projects.map(project => project.id));
  const credentialScopes = principal.grantedScopes ?? principal.scopes;
  const grantedScopes = authorization.scopes.filter((scope) => credentialScopes.includes(scope));
  const redirectHost = new URL(authorization.redirectUri).host;

  return (
    <AuthFrame label="Authorize MCP client" wide>
      <ConsentView
        clientName={authorization.clientName}
        redirectHost={redirectHost}
        scopes={grantedScopes}
        projects={projects.map(project => ({ id: project.id, name: project.name, organizationId: project.organizationId, organizationName: project.organizationName, providers: providers[project.id] ?? [] }))}
        defaultProjectId={principal.organizationId}
        hidden={Array.from(params.entries()).filter(([name]) => ['client_id', 'response_type', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'].includes(name))}
      />
    </AuthFrame>
  );
}

function AuthorizationError({ message }: { message: string }) {
  return (
    <AuthFrame label="authorization error">
      <BrandLockup size="large" />
      <h1>Connection could not start.</h1>
      <div className="error-callout" role="alert">{message}</div>
      <p>Return to your MCP client and try connecting again.</p>
    </AuthFrame>
  );
}
