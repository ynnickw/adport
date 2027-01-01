import type { NextConfig } from 'next';
import path from 'node:path';
import { PROFILE_AVATAR_ORIGINS } from './lib/organizations/member-profiles';

export function buildContentSecurityPolicy(supabaseOrigin: string, allowOAuthRedirects = false, development = false): string {
  const formAction = allowOAuthRedirects
    ? "form-action 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*"
    : "form-action 'self'";
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `img-src 'self' data: ${supabaseOrigin} ${PROFILE_AVATAR_ORIGINS.join(' ')}`,
    `media-src 'self' ${supabaseOrigin}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    // React development mode needs eval for source-mapped stacks; never allowed in production.
    development ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
    // The Next.js dev server streams HMR updates over a local websocket.
    development ? `connect-src 'self' ${supabaseOrigin} ws:` : `connect-src 'self' ${supabaseOrigin}`,
    formAction,
  ].join('; ');
}

const config: NextConfig = {
  // Keep our checked-in Next.js guidance instead of regenerating its punctuation.
  agentRules: false,
  transpilePackages: ['@adport/integrations'],
  output: process.env.VERCEL ? undefined : 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  outputFileTracingIncludes: {
    '/api/media/cover': ['./.pdf-renderer/**/*'],
  },
  poweredByHeader: false,
  experimental: {
    serverActions: {
      bodySizeLimit: '1mb',
    },
  },
  async redirects() {
    // Preserve historical reviewer links without shipping recordings in every build.
    const archive = 'https://cdn.jsdelivr.net/gh/ynnickw/adport@fe2fd10c7b25ae6762b3c56beabc06e80c10b881/apps/cloud/public/review';
    return [
      { source: '/review/adport-demo.html', destination: archive + '/adport-chatgpt-demo-20261010.mp4', permanent: false },
      { source: '/review/adport-chatgpt-demo-20261010.mp4', destination: archive + '/adport-chatgpt-demo-20261010.mp4', permanent: false },
      { source: '/review/shopify-comparison.mp4', destination: archive + '/shopify-comparison.mp4', permanent: false },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [{
        source: '/compare/shopify',
        has: [{ type: 'query', key: 'hmac' }],
        destination: '/api/compare/shopify/install',
      }],
    };
  },
  async headers() {
    const supabaseOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL
      ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
      : 'http://127.0.0.1:55321';
    const development = process.env.NODE_ENV === 'development';
    const contentSecurityPolicy = buildContentSecurityPolicy(supabaseOrigin, false, development);
    const oauthConsentContentSecurityPolicy = buildContentSecurityPolicy(supabaseOrigin, true, development);
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
        ],
      },
      // Only the personal report tab is embeddable. Dashboard and OAuth pages stay isolated.
      {
        source: '/teams',
        headers: [{ key: 'Content-Security-Policy', value: contentSecurityPolicy.replace(
          "frame-ancestors 'none'", 'frame-ancestors https://teams.microsoft.com https://*.teams.microsoft.com https://teams.cloud.microsoft',
        ) }],
      },
      {
        source: '/oauth/authorize',
        headers: [{ key: 'Content-Security-Policy', value: oauthConsentContentSecurityPolicy }],
      },
      { source: '/dashboard', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }] },
      { source: '/dashboard/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }] },
      { source: '/auth/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }, { key: 'Link', value: '</source>; rel="source"' }] },
      { source: '/oauth/provider-complete', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/mcp', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }, { key: 'Link', value: '</source>; rel="source"' }] },
    ];
  },
};

export default config;
