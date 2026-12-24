import type { TikTokClient } from './client.js';
import type { CreativePayload } from './smart-plus.js';

type Row = Record<string, unknown>;

/** TikTok sends null for every field that does not apply; a missing field means the same. */
export const withoutNulls = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? {}, (_key, item) => item === null ? undefined : item));

const unavailable: Record<string, string> = {
  IS_PRIVATE_ACCOUNT: 'is private. Make it public in the TikTok app',
  NOT_BUSINESS_ACCOUNT: 'is not a business account. Switch it to one in the TikTok app',
  NO_VALID_BIND_ACCOUNT: 'is no longer linked to this ad account. Link it again in TikTok Ads Manager',
  SCOPE_UNAVAILABLE: 'does not give this ad account the permissions it needs. Link it again in TikTok Ads Manager',
};

/** TikTok checks the profile only when an ad is created, so the preview already names a profile that it will probably refuse. */
export async function profileNotices(client: TikTokClient, account: string, group: Row, smart: boolean, creatives: CreativePayload[]): Promise<string[]> {
  const notices = new Set<string>(), checked = new Map<string, Promise<Row | undefined>>();
  for (const { identity_type, identity_id, identity_authorized_bc_id, tiktok_item_id } of creatives) {
    if (identity_type === 'CUSTOMIZED_USER') {
      const onTikTok = group.placement_type === 'PLACEMENT_TYPE_AUTOMATIC' || Array.isArray(group.placements) && group.placements.includes('PLACEMENT_TIKTOK');
      if (onTikTok && (smart || !group.catalog_id)) notices.add('! TikTok no longer accepts a custom name (CUSTOMIZED_USER) for new ads that run on TikTok itself. Choose a TikTok profile from tiktok_identities.');
    }
    // TikTok reports the availability of these two kinds only.
    if (!['TT_USER', 'BC_AUTH_TT'].includes(identity_type)) continue;
    const key = `${identity_type}:${identity_id}:${identity_authorized_bc_id ?? ''}`;
    if (!checked.has(key)) checked.set(key, client.get<unknown>('identity/info', { advertiser_id: account, identity_type, identity_id, ...(identity_authorized_bc_id ? { identity_authorized_bc_id } : {}) }).then(data => (withoutNulls(data) as { identity_info?: Row }).identity_info, () => undefined));
    const profile = await checked.get(key);
    if (typeof profile?.available_status !== 'string') { notices.add('! Adport could not check whether TikTok accepts this profile for ads.'); continue; }
    const name = `The TikTok profile "${profile.display_name ?? profile.username ?? identity_id}"`;
    if (profile.available_status !== 'AVAILABLE') notices.add(`! ${name} ${unavailable[profile.available_status] ?? `is not available for ads (${profile.available_status})`}, or TikTok will probably refuse this ad.`);
    else if (!tiktok_item_id && profile.can_push_video === false) notices.add(`! ${name} allows only ads from its existing posts (tiktok_item_id), so TikTok will probably refuse this ad.`);
  }
  return [...notices];
}
