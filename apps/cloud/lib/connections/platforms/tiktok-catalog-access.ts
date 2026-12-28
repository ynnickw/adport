import 'server-only';
import { catalogGrant, catalogScope, creationScope, type TikTokCatalogAccessMode, type TikTokCatalogAccessStore, type TikTokCatalogScope } from '@adport/provider-tiktok';
import { PostgresCatalogAccessStore } from './catalog-access';

export class PostgresTikTokCatalogAccessStore extends PostgresCatalogAccessStore<TikTokCatalogScope['kind'], TikTokCatalogAccessMode> implements TikTokCatalogAccessStore {
  protected readonly platform = { provider: 'tiktok', label: 'TikTok', table: 'private.tiktok_catalog_access', catalogScope, catalogGrant, creationScope };
}
