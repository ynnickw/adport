import 'server-only';
import { AD_GROUP_PROVIDERS, AD_PROVIDERS, ANALYTICS_PROVIDERS, CAMPAIGN_PROVIDERS, COPY_PROVIDERS, CUSTOMER_LIST_PROVIDERS, AdportError, createContext, createToolRegistry, selectRuntimeCatalog, PolicyEngine, toolProvider, type ToolRegistry, type ToolSelection, type AdportRuntime, type AnyToolDefinition, type ProviderModule } from '@adport/core';
import { toolAccessPath } from '@/lib/assistants/tool-access-link';
import { summarizeToolCatalog } from '@/lib/mcp/tool-selection';
import { AppleAdsClient, AppleAdsProvider, appleTools } from '@adport/provider-apple';
import { AnalyticsClient, Ga4Provider, SearchConsoleProvider, gscTools } from '@adport/provider-analytics';
import { googleOAuthClient } from '../connections/platforms/google-oauth';
import { GtmClient, GtmProvider, gtmTools } from '@adport/provider-gtm';
import { GoogleAdsProvider, GoogleAdsRestClient, googleTools } from '@adport/provider-google';
import { MetaAdsProvider, MetaGraphClient, metaTools } from '@adport/provider-meta';
import { MicrosoftAdsClient, MicrosoftAdsProvider, microsoftTools } from '@adport/provider-microsoft';
import { GravityClient, GravityProvider, gravityTools } from '@adport/provider-gravity';
import { GravityMcpTransport } from '../connections/platforms/gravity-mcp';
import { refreshGravity } from '../connections/platforms/gravity-oauth';
import { hostedAccessToken, microsoftGrant } from '../connections/hosted-grant';
import { matomoTokens } from '../connections/platforms/matomo-oauth';
import { createHostedMatomoProvider } from '../connections/platforms/matomo';
import { posthogTokens } from '../connections/platforms/posthog-oauth';
import { PostHogClient, PostHogProvider } from '@adport/provider-posthog';
import { OpenAIAdsClient, OpenAIAdsProvider, openaiTools } from '@adport/provider-openai';
import { RedditAdsClient, RedditAdsProvider, redditTools } from '@adport/provider-reddit';
import { TikTokAdsProvider, TikTokClient, tiktokTools } from '@adport/provider-tiktok';
import { SnapchatAdsClient, SnapchatAdsProvider, snapchatTools } from '@adport/provider-snapchat';
import { SpotifyAdsClient, SpotifyAdsProvider, spotifyTools } from '@adport/provider-spotify';
import { PinterestAdsClient, PinterestAdsProvider, pinterestTools } from '@adport/provider-pinterest';
import { LinkedInAdsClient, LinkedInAdsProvider, linkedinTools } from '@adport/provider-linkedin';
import { XAdsClient, XAdsProvider, xTools } from '@adport/provider-x';
import { EbayClient, EbayProvider, ebayTools } from '@adport/provider-ebay';
import { ebayCloudApp } from '../connections/platforms/ebay-oauth';
import { env, googleEnv } from '@/lib/env';
import { cloudProviderApp } from '../connections/provider-oauth-extra';
import { rotateProviderTokens } from '../connections/credential-rotation';
import { providerAllowedForOrganization } from '../connections/provider-rollout';
import { AccountScopedProvider, createAccountScopeAuthorizer } from '../connections/account-scope';
import { hydrateApple, hydrateMeta, hydrateMicrosoft, hydrateReddit, hydrateTikTok } from '../connections/provider-oauth';
import {
  getOrganizationPolicy,
  loadProviderRuntimeState,
  PostgresAuditStore,
  PostgresFindingsStore,
  PostgresPendingStore,
} from '../repository';
import { CLOUD_PROVIDERS, type CloudProvider, type HostedOAuthGrant, type ProviderCredentialMap, type StoredProviderCredential, type TenantPrincipal } from '../types';
import { isSyntheticReviewer } from '../assistants/synthetic-reviewer';
import { HttpError } from '@/lib/http';
import { ProjectMediaLibrary } from '../media/media';
import { canTargetCampaigns } from '../brief/authority';
import { ProjectBrief } from '../brief/service';
import { briefReviewer } from '../brief/review';
import { ProjectMonitoring } from '../monitoring/service';
import { instrumentCloudTools } from './analytics-tools';
import { PostgresResourceSecretStore } from '../connections/resource-credentials';
import { PostgresRedditCatalogAccessStore } from '../connections/platforms/reddit-catalog-access';
import { PostgresTikTokCatalogAccessStore } from '../connections/platforms/tiktok-catalog-access';
import { rejectUnavailableGtm } from '../connections/platforms/gtm-connection-recovery';

interface TenantRuntimeOptions {
  surface?: 'dashboard' | 'mcp' | 'api';
  catalog?: ToolSelection;
  /** Set only after the approval action verifies the project browser session. */
  dashboardOperationId?: string;
  /** Every project that the connection can reach. The list of tools covers them all. */
  discoveryProjectIds?: readonly string[];
}

/**
 * Build the tenant runtime. Tenant grants come from the encrypted vault; the
 * Adport-owned application identity for each OAuth provider is injected from
 * server secrets, so no tenant ever holds an application secret.
 */
export function createTenantRuntime(principal: TenantPrincipal, options: TenantRuntimeOptions = {}): Promise<AdportRuntime> {
  return buildTenantRuntime(principal, options);
}

/** Discover with a candidate grant without reading or writing the active vault. */
export async function discoverProviderAccounts<P extends CloudProvider>(principal: TenantPrincipal, provider: P, credential: ProviderCredentialMap[P]) {
  const discovery = { provider, credential: { ...credential } };
  const runtime = await buildTenantRuntime(principal, {}, discovery);
  const connected = runtime.ctx.providers.get(provider);
  const accounts = await connected.listAccounts();
  const pages = connected instanceof MetaAdsProvider ? await connected.listPages() : undefined;
  if (connected instanceof GoogleAdsProvider && 'refreshToken' in discovery.credential) {
    Object.assign(discovery.credential, { loginCustomerIds: connected.loginCustomerIds() });
  }
  return { accounts, pages, credential: discovery.credential };
}

type RuntimeCredentials = { [P in CloudProvider]?: ProviderCredentialMap[P] & { connectionId?: string } };
type RuntimeState = Omit<Awaited<ReturnType<typeof loadProviderRuntimeState>>, 'credentials'> & { credentials: RuntimeCredentials };

async function buildTenantRuntime(principal: TenantPrincipal, options: TenantRuntimeOptions,
  discovery?: { provider: CloudProvider; credential: StoredProviderCredential }): Promise<AdportRuntime> {
  if (isSyntheticReviewer(principal.organizationId)) {
    throw new HttpError('This demo workspace has been retired. Reconnect with your real Adport account to use connected provider accounts.', 403);
  }
  const enforceAccountScope = !discovery;
  const media = new ProjectMediaLibrary(principal);
  const [policy, state]: [Awaited<ReturnType<typeof getOrganizationPolicy>>, RuntimeState] = await Promise.all([
    getOrganizationPolicy(principal.organizationId),
    discovery ? {
      credentials: { [discovery.provider]: discovery.credential },
      enabledAccountIds: {},
      inventory: [],
    } : loadProviderRuntimeState(principal.organizationId),
  ]);
  const { credentials, enabledAccountIds, inventory } = state;
  const modules: ProviderModule[] = [];
  const discoveryProjects = options.discoveryProjectIds ?? [principal.organizationId];
  const scopeProvider = <T extends ProviderModule['provider']>(provider: T): ProviderModule['provider'] =>
    enforceAccountScope ? new AccountScopedProvider(provider, enabledAccountIds[provider.id as keyof typeof enabledAccountIds] ?? new Set(),
      inventory.filter(account => account.provider === provider.id).map(account => ({
        provider: account.provider, id: account.accountId, name: account.name,
        currency: account.currency ?? undefined, status: account.status ?? undefined,
      })), inventory.filter(account => account.provider === provider.id && account.reportingOnly).map(account => account.accountId)) : provider;
  const persistTokens = (provider: keyof ProviderCredentialMap) => {
    let expected = credentials[provider]!;
    return async (tokens: Parameters<typeof rotateProviderTokens>[0]['tokens']) => {
      if (discovery) { Object.assign(discovery.credential, tokens); return; }
      if (!expected.connectionId) throw new Error('The provider connection is unavailable.');
      await rotateProviderTokens({ organizationId: principal.organizationId, provider, connectionId: expected.connectionId, expected, tokens });
      expected = { ...expected, ...tokens } as typeof expected;
    };
  };
  const accessToken = (provider: 'gravity' | 'matomo' | 'posthog', grant: HostedOAuthGrant & { connectionId?: string },
    refresh: Parameters<typeof hostedAccessToken>[3]) => {
    if (discovery) return async () => {
      if (grant.expiresAt <= Date.now() / 1000 + 30) Object.assign(grant, await refresh(grant.refreshToken));
      return grant.accessToken;
    };
    if (!grant.connectionId) throw new Error('The provider connection is unavailable.');
    return hostedAccessToken(principal.organizationId, provider, { ...grant, connectionId: grant.connectionId }, refresh);
  };
  if (credentials.snapchat && providerAllowedForOrganization('snapchat', principal.organizationId)) {
    const persist = persistTokens('snapchat');
    const provider = new SnapchatAdsProvider(new SnapchatAdsClient({ ...cloudProviderApp('snapchat'), refreshToken: credentials.snapchat.refreshToken, onRefreshToken: refreshToken => persist({ refreshToken }) }), media);
    modules.push({ provider: scopeProvider(provider), tools: snapchatTools(provider) });
  }
  if (credentials.spotify && providerAllowedForOrganization('spotify', principal.organizationId)) {
    const persist = persistTokens('spotify');
    const provider = new SpotifyAdsProvider(new SpotifyAdsClient({ ...cloudProviderApp('spotify'), refreshToken: credentials.spotify.refreshToken, onRefreshToken: refreshToken => persist({ refreshToken }) }), media,
      enforceAccountScope ? { resourceSecrets: new PostgresResourceSecretStore(principal, 'spotify', enabledAccountIds.spotify ?? new Set()) } : {});
    modules.push({ provider: scopeProvider(provider), tools: spotifyTools(provider) });
  }
  if (credentials.pinterest && providerAllowedForOrganization('pinterest', principal.organizationId)) {
    const persist = persistTokens('pinterest');
    const provider = new PinterestAdsProvider(new PinterestAdsClient({ ...cloudProviderApp('pinterest'), refreshToken: credentials.pinterest.refreshToken, onRefreshToken: refreshToken => persist({ refreshToken }) }), media);
    modules.push({ provider: scopeProvider(provider), tools: pinterestTools(provider) });
  }
  if (credentials.linkedin && providerAllowedForOrganization('linkedin', principal.organizationId)) {
    const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ ...cloudProviderApp('linkedin'), ...credentials.linkedin, onTokens: persistTokens('linkedin') }), media, 'PARTNER_API');
    modules.push({ provider: scopeProvider(provider), tools: linkedinTools(provider) });
  }
  if (credentials.ebay && providerAllowedForOrganization('ebay', principal.organizationId)) {
    const { ruName: _ruName, ...app } = ebayCloudApp();
    const provider = new EbayProvider(new EbayClient({ ...app, refreshToken: credentials.ebay.refreshToken }));
    modules.push({ provider: scopeProvider(provider), tools: ebayTools(provider) });
  }
  if (credentials.x && providerAllowedForOrganization('x', principal.organizationId)) {
    const { X_CONSUMER_KEY: consumerKey, X_CONSUMER_SECRET: consumerSecret } = env();
    if (!consumerKey || !consumerSecret) throw new Error('X Ads application credentials are not configured.');
    const provider = new XAdsProvider(new XAdsClient({ consumerKey, consumerSecret, ...credentials.x }), undefined, media);
    modules.push({ provider: scopeProvider(provider), tools: xTools(provider) });
  }
  for (const id of ['ga4', 'gsc'] as const) {
    if (!credentials[id] || !providerAllowedForOrganization(id, principal.organizationId)) continue;
    const client = new AnalyticsClient({ ...googleOAuthClient(id), refreshToken: credentials[id]!.refreshToken });
    if (id === 'ga4') { const provider = new Ga4Provider(client); modules.push({ provider: scopeProvider(provider), tools: [] }); }
    else { const provider = new SearchConsoleProvider(client); modules.push({ provider: scopeProvider(provider), tools: gscTools(provider) }); }
  }
  if (credentials.gtm && providerAllowedForOrganization('gtm', principal.organizationId)) {
    const config = googleEnv();
    const provider = new GtmProvider(new GtmClient({
      clientId: config.GOOGLE_ADS_CLIENT_ID, clientSecret: config.GOOGLE_ADS_CLIENT_SECRET,
      refreshToken: credentials.gtm.refreshToken,
    }));
    modules.push({ provider: scopeProvider(provider), tools: gtmTools(provider) });
  }
  if (credentials.google) {
    const config = googleEnv();
    const client = new GoogleAdsRestClient({
      clientId: config.GOOGLE_ADS_CLIENT_ID,
      clientSecret: config.GOOGLE_ADS_CLIENT_SECRET,
      refreshToken: credentials.google.refreshToken,
      loginCustomerIds: credentials.google.loginCustomerIds,
    });
    const provider = new GoogleAdsProvider(client, media);
    modules.push({ provider: scopeProvider(provider), tools: googleTools(provider) });
  }
  if (credentials.meta) {
    const provider = new MetaAdsProvider(new MetaGraphClient(hydrateMeta(credentials.meta)),
      enforceAccountScope ? new Set(credentials.meta.selectedPageIds ?? []) : undefined, media);
    modules.push({ provider: scopeProvider(provider), tools: metaTools(provider) });
  }
  if (credentials.tiktok) {
    const resolved = hydrateTikTok(credentials.tiktok);
    const catalogAccess = new PostgresTikTokCatalogAccessStore(principal, enabledAccountIds.tiktok ?? new Set());
    const provider = new TikTokAdsProvider(new TikTokClient(resolved), { appId: resolved.appId, secret: resolved.secret }, media, catalogAccess);
    modules.push({ provider: scopeProvider(provider), tools: tiktokTools(provider) });
  }
  if (credentials.apple) {
    const provider = new AppleAdsProvider(new AppleAdsClient(hydrateApple(credentials.apple)), media);
    modules.push({ provider: scopeProvider(provider), tools: appleTools(provider) });
  }
  if (credentials.matomo) {
    const grant = credentials.matomo;
    const provider = createHostedMatomoProvider('grantId' in grant ? { url: grant.url,
      accessToken: accessToken('matomo', grant, refreshToken =>
        matomoTokens(grant, { grant_type: 'refresh_token', refresh_token: refreshToken })),
    } : grant);
    modules.push({ provider: scopeProvider(provider), tools: [] });
  }
  if (credentials.posthog && providerAllowedForOrganization('posthog', principal.organizationId)) {
    const grant = credentials.posthog;
    // Refresh never widens access. The projects chosen at consent stay the client's hard boundary.
    const provider = new PostHogProvider(new PostHogClient({ host: grant.region, projectIds: grant.projectIds,
      accessToken: accessToken('posthog', grant, async refreshToken => {
        const { projectIds: _granted, scopes: _scopes, ...tokens } = await posthogTokens(grant.region, { grant_type: 'refresh_token', refresh_token: refreshToken });
        return tokens;
      }) }));
    modules.push({ provider: scopeProvider(provider), tools: [] });
  }
  if (credentials.gravity) {
    const grant = credentials.gravity;
    const provider = 'grantId' in grant ? new GravityProvider(new GravityMcpTransport(accessToken('gravity', grant,
      refreshToken => refreshGravity(refreshToken, grant.scopes))), grant.scopes, media) : new GravityProvider(new GravityClient(grant), undefined, media);
    const canEdit = !('grantId' in grant) || grant.scopes.includes('write');
    // For several projects the tools stay listed, because another project may allow changes. The provider refuses them here.
    const listChanges = canEdit || discoveryProjects.length > 1;
    modules.push({ provider: scopeProvider(provider), tools: gravityTools(provider).filter(tool => listChanges || tool.annotations.readOnly) });
  }
  if (credentials.openai) {
    const provider = new OpenAIAdsProvider(new OpenAIAdsClient(credentials.openai), media,
      enforceAccountScope ? new PostgresResourceSecretStore(principal, 'openai', enabledAccountIds.openai ?? new Set()) : undefined);
    modules.push({ provider: scopeProvider(provider), tools: openaiTools(provider) });
  }
  if (credentials.microsoft) {
    const stored = credentials.microsoft;
    const microsoftCredentials = hydrateMicrosoft(stored);
    let client: MicrosoftAdsClient;
    if (discovery) {
      const persist = persistTokens('microsoft');
      client = new MicrosoftAdsClient(microsoftCredentials, refreshToken => persist({ refreshToken }));
    } else {
      if (!stored.connectionId) throw new Error('The Microsoft connection is unavailable.');
      const grant = { ...microsoftGrant(stored), connectionId: stored.connectionId };
      client = new class extends MicrosoftAdsClient {
        override getAccessToken = hostedAccessToken(principal.organizationId, 'microsoft', grant,
          token => this.exchangeRefreshToken(token));
      }(microsoftCredentials);
    }
    const provider = new MicrosoftAdsProvider(client, {}, media);
    modules.push({ provider: scopeProvider(provider), tools: microsoftTools(provider) });
  }
  if (credentials.reddit) {
    const stored = credentials.reddit;
    const persist = persistTokens('reddit');
    const client = new RedditAdsClient({
      ...hydrateReddit(stored),
      onRefreshToken: refreshToken => persist({ refreshToken }),
    });
    const provider = new RedditAdsProvider(client, media, new PostgresRedditCatalogAccessStore(principal, enabledAccountIds.reddit ?? new Set()));
    modules.push({ provider: scopeProvider(provider), tools: redditTools(provider) });
  }
  const dashboardUrl = (id: string) => new URL(
    `/approvals/${id}?` + new URLSearchParams({ projectId: principal.organizationId }),
    env().ADPORT_CLOUD_BASE_URL,
  ).href;
  const engine = new PolicyEngine(policy, new PostgresPendingStore(principal, options.dashboardOperationId),
    new PostgresAuditStore(principal), { dashboardUrl, dashboardOperationId: options.dashboardOperationId },
    briefReviewer(principal.organizationId, options.catalog?.providers ?? null));
  const authorizeAccounts = createAccountScopeAuthorizer(enabledAccountIds);
  const connected = new Set(modules.map(module => module.provider.id));
  const runtime = await createContext({
    providerModules: modules,
    ...(options.surface === 'mcp' ? hostedRegistryOptions(discoveryProjects) : { capabilityProviders: CLOUD_PROVIDERS }),
    engine,
    authorizeToolCall: enforceAccountScope ? (tool, input) => {
      // A set of changes names no single platform. It asks again for each change.
      if (tool.inputForProviders && input.provider === undefined) return;
      const platform = toolProvider(tool, input);
      if (platform !== 'core' && platform !== 'audit' && !connected.has(platform)) {
        if (tool.namespace === 'gtm') return rejectUnavailableGtm(principal, !tool.annotations.readOnly);
        throw new AdportError('NOT_CONNECTED', 'This platform is not connected in the selected project.');
      }
      authorizeAccounts(tool, input);
    } : undefined,
    findings: new PostgresFindingsStore(principal.organizationId),
    media,
    monitoringTools: true,
    monitoring: new ProjectMonitoring(principal),
    briefTools: true,
    brief: new ProjectBrief(principal, !canTargetCampaigns(options.catalog)),
  });
  if (options.surface === 'mcp') completeMcpCatalog(runtime.registry, discoveryProjects, connected.has('gravity'));
  const selected = options.catalog ? selectRuntimeCatalog(runtime, options.catalog, false, {
    canWrite: principal.scopes.includes('tools:write'), excludedTools: ['recommendation_apply'],
    manageAccessUrl: new URL(toolAccessPath(principal.organizationId, principal.apiKeyId ?? principal.clientId ?? '', principal.apiKeyId ? 'key' : 'oauth',
      principal.oauthOrganizationGrantId ?? principal.oauthOrganizationGroupId), env().ADPORT_CLOUD_BASE_URL).href,
  }) : runtime;
  return enforceAccountScope ? instrumentCloudTools(selected, principal, options.surface ?? 'dashboard') : selected;
}

function hostedRegistryOptions(projectIds: readonly string[]) {
  return {
    capabilityProviders: CLOUD_PROVIDERS,
    analyticsProviders: ANALYTICS_PROVIDERS.filter(id => projectIds.some(project => providerAllowedForOrganization(id, project))),
    campaignProviders: CAMPAIGN_PROVIDERS,
    adGroupProviders: AD_GROUP_PROVIDERS,
    adProviders: AD_PROVIDERS,
    customerListProviders: CUSTOMER_LIST_PROVIDERS,
    copyProviders: COPY_PROVIDERS.campaign,
    mediaTools: true,
    monitoringTools: true,
    briefTools: true,
  };
}

/** Factories define schemas without calling a provider. These handlers never execute. */
function unavailableTools<T extends object>(provider: string, factory: (provider: T) => AnyToolDefinition[]): AnyToolDefinition[] {
  const metadataOnly = new Proxy({} as T, { get() { throw new Error('Tool catalog construction must not access a provider.'); } });
  return factory(metadataOnly).map(tool => ({
    ...tool,
    async handler() { throw new AdportError('NOT_CONNECTED', `${provider} is not connected in the selected project.`); },
  }));
}

/** A stable catalog lets clients use platforms connected after OAuth consent. */
function completeMcpCatalog(registry: ToolRegistry, projectIds: readonly string[], gravityConnected = false): void {
  const registered = new Set(registry.list().map(tool => tool.name));
  const catalog = [
    ...(projectIds.some(id => providerAllowedForOrganization('gtm', id)) ? unavailableTools('gtm', gtmTools) : []),
    ...(projectIds.some(id => providerAllowedForOrganization('gsc', id)) ? unavailableTools('gsc', gscTools) : []),
    ...unavailableTools('google', googleTools), ...unavailableTools('meta', metaTools),
    ...unavailableTools('tiktok', tiktokTools), ...unavailableTools('apple', appleTools),
    ...unavailableTools('microsoft', microsoftTools), ...unavailableTools('reddit', redditTools),
    ...unavailableTools('openai', openaiTools), ...(gravityConnected ? [] : unavailableTools('gravity', gravityTools)),
    ...unavailableTools('snapchat', snapchatTools), ...unavailableTools('spotify', spotifyTools),
    ...unavailableTools('pinterest', pinterestTools), ...unavailableTools('linkedin', linkedinTools),
    ...unavailableTools('x', xTools),
    ...(projectIds.some(id => providerAllowedForOrganization('ebay', id)) ? unavailableTools('ebay', ebayTools) : []),
  ];
  registry.register(catalog.filter(tool => !registered.has(tool.name)));
}

/** Estimate the advertised catalog using definitions only, without loading credentials. */
export function hostedToolCatalogCounts(projectIds: readonly string[]) {
  const registry = createToolRegistry(hostedRegistryOptions(projectIds));
  completeMcpCatalog(registry, projectIds);
  return summarizeToolCatalog(registry.list());
}
