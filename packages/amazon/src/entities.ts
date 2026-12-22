import type { z } from 'zod';
import {
  adGroupSchema, campaignSchema, keywordSchema, negativeKeywordSchema, negativeTargetSchema, productAdSchema, targetSchema,
} from './schemas.js';

/**
 * Sponsored Products v3 resources. Names are not uniform on the wire (for example
 * negative keywords list as `keywordId` but are created as `negativeKeywordId`), so each
 * one is recorded as published. Verified 2026-12-22 against the official OpenAPI document
 * behind https://advertising.amazon.com/API/docs/en-us/sponsored-products/3-0/openapi/prod.
 */
export interface SpResource<T = unknown> {
  /** `application/vnd.{media}.v3+json` for both Content-Type and Accept. */
  media: string;
  path: string;
  /** Collection key of list responses, mutation requests and 207 bodies. */
  collection: string;
  /** Entity key inside a 207 success item when `Prefer: return=representation` is honoured. */
  entityKey: string;
  /** ID key of listed entities and update requests. */
  idKey: string;
  /** ID key of a 207 success item. */
  receiptKey: string;
  idFilter: string;
  schema: z.ZodType<T>;
}

const resource = <T>(value: SpResource<T>) => value;

export const CAMPAIGN = resource({ media: 'spCampaign', path: '/sp/campaigns', collection: 'campaigns', entityKey: 'campaign', idKey: 'campaignId', receiptKey: 'campaignId', idFilter: 'campaignIdFilter', schema: campaignSchema });
export const AD_GROUP = resource({ media: 'spAdGroup', path: '/sp/adGroups', collection: 'adGroups', entityKey: 'adGroup', idKey: 'adGroupId', receiptKey: 'adGroupId', idFilter: 'adGroupIdFilter', schema: adGroupSchema });
export const PRODUCT_AD = resource({ media: 'spProductAd', path: '/sp/productAds', collection: 'productAds', entityKey: 'productAd', idKey: 'adId', receiptKey: 'adId', idFilter: 'adIdFilter', schema: productAdSchema });
export const KEYWORD = resource({ media: 'spKeyword', path: '/sp/keywords', collection: 'keywords', entityKey: 'keyword', idKey: 'keywordId', receiptKey: 'keywordId', idFilter: 'keywordIdFilter', schema: keywordSchema });
export const TARGET = resource({ media: 'spTargetingClause', path: '/sp/targets', collection: 'targetingClauses', entityKey: 'targetingClause', idKey: 'targetId', receiptKey: 'targetId', idFilter: 'targetIdFilter', schema: targetSchema });

export const NEGATIVES = {
  ad_group_negative_keywords: resource({ media: 'spNegativeKeyword', path: '/sp/negativeKeywords', collection: 'negativeKeywords', entityKey: 'negativeKeyword', idKey: 'keywordId', receiptKey: 'negativeKeywordId', idFilter: 'negativeKeywordIdFilter', schema: negativeKeywordSchema }),
  campaign_negative_keywords: resource({ media: 'spCampaignNegativeKeyword', path: '/sp/campaignNegativeKeywords', collection: 'campaignNegativeKeywords', entityKey: 'campaignNegativeKeyword', idKey: 'keywordId', receiptKey: 'campaignNegativeKeywordId', idFilter: 'campaignNegativeKeywordIdFilter', schema: negativeKeywordSchema }),
  ad_group_negative_products: resource({ media: 'spNegativeTargetingClause', path: '/sp/negativeTargets', collection: 'negativeTargetingClauses', entityKey: 'negativeTargetingClause', idKey: 'targetId', receiptKey: 'targetId', idFilter: 'negativeTargetIdFilter', schema: negativeTargetSchema }),
  campaign_negative_products: resource({ media: 'spCampaignNegativeTargetingClause', path: '/sp/campaignNegativeTargets', collection: 'campaignNegativeTargetingClauses', entityKey: 'campaignNegativeTargetingClauses', idKey: 'targetId', receiptKey: 'campaignNegativeTargetingClauseId', idFilter: 'campaignNegativeTargetIdFilter', schema: negativeTargetSchema }),
} as const;
/** Everything an ad group or campaign matches or excludes. */
export const TARGETING = { keywords: KEYWORD, targets: TARGET, ...NEGATIVES } as const;
