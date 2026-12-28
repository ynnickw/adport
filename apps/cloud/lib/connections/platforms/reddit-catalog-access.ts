import 'server-only';
import { catalogGrant, catalogScope, creationScope, type RedditCatalogAccessMode, type RedditCatalogAccessStore, type RedditCatalogScope } from '@adport/provider-reddit';
import { PostgresCatalogAccessStore } from './catalog-access';

export class PostgresRedditCatalogAccessStore extends PostgresCatalogAccessStore<RedditCatalogScope['kind'], RedditCatalogAccessMode> implements RedditCatalogAccessStore {
  protected readonly platform = { provider: 'reddit', label: 'Reddit', table: 'private.reddit_catalog_access', catalogScope, catalogGrant, creationScope };
}
