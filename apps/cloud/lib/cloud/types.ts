export interface TenantPrincipal {
  organizationId: string;
  userId?: string;
  apiKeyId?: string;
  oauthTokenId?: string;
  /** Explicit OAuth consent for accessible projects in this company. API keys stay project-bound. */
  oauthOrganizationGroupId?: string;
  /** A multi-organization consent and its explicit organization scope. */
  oauthOrganizationGrantId?: string;
  oauthOrganizationGroupIds?: string[];
  oauthProjectIds?: string[];
  clientId?: string;
  role?: 'owner' | 'admin' | 'member' | 'viewer';
  /** Scopes granted to the credential before dynamic plan and role checks. */
  grantedScopes?: string[];
  entitlement?: {
    planId: 'reader' | 'operator' | 'premium' | 'agency' | 'enterprise';
    planName: string;
    writeAccess: boolean;
  };
  scopes: string[];
}

/**
 * Credentials that Adport Cloud stores per tenant. OAuth-brokered providers
 * store only the user grant (token); the Adport-owned application identity
 * (client/app id, secret, developer token, user agent) lives in server
 * environment secrets and is injected when the tenant runtime is built.
 * Optional application fields remain for records created before the broker.
 */
export interface StoredGoogleCredential {
  refreshToken: string;
  /** Legacy single-manager setting retained for old encrypted records. */
  loginCustomerId?: string;
  /** Manager customer id keyed by the operating client customer id. */
  loginCustomerIds?: Record<string, string>;
}

export interface StoredMetaCredential {
  accessToken: string;
  /** Explicit cloud Page scope. Missing means no Page access until selection. */
  selectedPageIds?: string[];
  appId?: string;
  appSecret?: string;
  /** Unix seconds when Meta reports the long-lived user token expires. */
  expiresAt?: number;
}

export interface StoredTikTokCredential {
  accessToken: string;
  appId?: string;
  secret?: string;
  sandbox?: boolean;
}

export interface StoredMicrosoftCredential {
  refreshToken: string;
  developerToken?: string;
  clientId?: string;
  clientSecret?: string;
  sandbox?: boolean;
}

export interface StoredRedditCredential {
  refreshToken: string;
  clientId?: string;
  clientSecret?: string;
  userAgent?: string;
}

/** Apple Ads service-provider authorization stores only the tenant grant. */
export interface StoredAppleCredential {
  refreshToken: string;
}

export interface HostedOAuthGrant {
  grantId: string;
  accessToken: string;
  refreshToken: string;
  /** Unix seconds. */
  expiresAt: number;
}

export interface MatomoApplication { url: string; clientId: string; clientSecret: string }

export interface ProviderCredentialMap {
  gravity: { apiKey: string } | (HostedOAuthGrant & { scopes: string[] });
  openai: { apiKey: string };
  /** Organization-scoped service account key; Unity has no OAuth for advertisers. */
  unity: { keyId: string; secretKey: string; organizationId: string };
  matomo: { url: string; tokenAuth: string } | (MatomoApplication & HostedOAuthGrant);
  /** Region-specific grant limited to the projects chosen at consent. */
  posthog: HostedOAuthGrant & { region: 'us' | 'eu'; projectIds: string[]; scopes: string[] };
  plausible: { url: string; apiKey: string };
  ga4: { refreshToken: string };
  gsc: { refreshToken: string };
  gtm: { refreshToken: string };
  google: StoredGoogleCredential;
  meta: StoredMetaCredential;
  tiktok: StoredTikTokCredential;
  microsoft: StoredMicrosoftCredential;
  reddit: StoredRedditCredential;
  apple: StoredAppleCredential;
  snapchat: { refreshToken: string };
  spotify: { refreshToken: string };
  pinterest: { refreshToken: string };
  linkedin: { accessToken: string; expiresAt?: number; refreshToken?: string; refreshExpiresAt?: number };
  x: { accessToken: string; accessTokenSecret: string };
  amazon: { refreshToken: string };
  /**
   * eBay refresh tokens do not rotate; they expire after about 18 months (Unix seconds). `userDigest` is the
   * SHA-256 digest of the immutable eBay user ID that marketplace account deletion notices are matched against.
   */
  ebay: { refreshToken: string; refreshTokenExpiresAt?: number; userDigest?: string };
}

/** The indexed digest that lets a provider's account deletion notice find a stored grant. */
export function credentialSubjectDigest(provider: CloudProvider, credential: StoredProviderCredential): string | null {
  return provider === 'ebay' && 'userDigest' in credential && credential.userDigest ? credential.userDigest : null;
}

export type CloudProvider = keyof ProviderCredentialMap;
export type StoredProviderCredential = ProviderCredentialMap[CloudProvider];

export const CLOUD_PROVIDERS = ['ga4', 'gsc', 'matomo', 'posthog', 'plausible', 'gtm', 'google', 'meta', 'tiktok', 'microsoft', 'reddit', 'apple', 'snapchat', 'spotify', 'pinterest', 'linkedin', 'x', 'openai', 'gravity', 'amazon', 'ebay', 'unity'] as const satisfies readonly CloudProvider[];
/** Providers whose connection is established through the Adport-owned OAuth application. */
export const OAUTH_PROVIDERS = ['gravity', 'matomo', 'posthog', 'ga4', 'gsc', 'gtm', 'google', 'meta', 'tiktok', 'microsoft', 'reddit', 'apple', 'snapchat', 'spotify', 'pinterest', 'linkedin', 'x', 'amazon', 'ebay'] as const satisfies readonly CloudProvider[];
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];
const credentialProviders = ['openai', 'gravity', 'unity', 'matomo', 'plausible'] as const satisfies readonly CloudProvider[];
export type CredentialProvider = (typeof credentialProviders)[number];
export function acceptsProviderCredential(value: string): value is CredentialProvider {
  return (credentialProviders as readonly string[]).includes(value);
}

export function isOAuthProvider(value: string): value is OAuthProvider {
  return (OAUTH_PROVIDERS as readonly string[]).includes(value);
}

export function isCloudProvider(value: string): value is CloudProvider {
  return (CLOUD_PROVIDERS as readonly string[]).includes(value);
}
