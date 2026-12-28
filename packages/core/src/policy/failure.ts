import { AdportError } from '../errors.js';
import { asRecord } from '../json.js';
import type { WriteRefusal } from './write-outcome.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const resourcePatterns: Record<string, RegExp> = {
  google: /^customers\/\d+\/[A-Za-z]+\/\d+(?:~\d+)*(?:~[A-Z_]+)*$/,
  tiktok: /^\d+(?:_\d+_\d+_[a-z0-9]{8}(?:-[a-z0-9]{4}){3}-[a-z0-9]{12})?$/,
  meta: /^\d+$/, apple: /^\d+$/, microsoft: /^\d+$/, pinterest: /^\d+$/,
  snapchat: uuid, spotify: uuid, media: uuid,
  reddit: /^(?:\d+|ca\.\d+|t3_[a-z0-9]+)$/,
  linkedin: /^(?:[1-9]\d{0,18}|urn:li:(?:(?:sponsoredCampaign|sponsoredCampaignGroup|sponsoredCreative|ugcPost|share):\d+|(?:image|video|document):[A-Za-z0-9_-]+))$/,
  x: /^(?:[0-9a-z]{1,32}|\d+_\d+)$/,
  openai: /^[A-Za-z0-9_-]{1,128}$/,
  gravity: /^[A-Za-z0-9_-]{1,128}$/,
  ebay: /^[A-Za-z0-9_-]{1,64}$/,
  mock: /^(?:c|g|a)\d+$/,
};

const detailsOf = (error: unknown) => error instanceof AdportError ? asRecord(error.details) : {};

/** What a failed write names as existing. */
export const namedResources = (error: unknown): unknown[] => {
  const { resource_ids, resourceIds } = detailsOf(error);
  return [resource_ids, resourceIds].flatMap(ids => Array.isArray(ids) ? ids.slice(0, 100) : []);
};

/** Failure audits exclude messages, submitted values, receipts and capabilities. */
export function failureAuditDetails(provider: string, error: unknown, refusal?: WriteRefusal) {
  const candidates = [...namedResources(error), detailsOf(error).media_id];
  const pattern = Object.hasOwn(resourcePatterns, provider) ? resourcePatterns[provider] : undefined;
  const resourceIds = [...new Set(candidates.filter((value): value is string => typeof value === 'string' && value.length <= 256 && !!pattern?.test(value)))].slice(0, 100);
  return { phase: 'apply_failed', outcome: refusal ? 'REFUSED' : 'UNCONFIRMED', ...refusal, ...(error instanceof AdportError ? { error_code: error.code } : {}), ...(resourceIds.length ? { resourceIds } : {}) };
}
