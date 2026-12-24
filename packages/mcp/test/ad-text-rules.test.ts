import { expect, it } from 'vitest';
import { z } from 'zod';
import { createContext, reviewAgainstRules, type AnyToolDefinition, type ProjectRules } from '@adport/core';
import { providerModules } from './provider-fixtures.js';

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema | Schema[]; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; $ref?: string; enum?: unknown[]; const?: unknown; $defs?: Record<string, Schema>; additionalProperties?: Schema | boolean };

/** One example per text field, with the word in this field only, so new fields are covered without a list to maintain. */
function examples(schema: Schema, root: Schema, path: string[] = [], depth = 0): Array<{ path: string[]; value: unknown }> {
  if (depth > 25) return [];
  if (schema.$ref) return examples(schema.$ref.split('/').slice(1).reduce((value, key) => (value as Record<string, unknown>)[key], root as unknown) as Schema, root, path, depth + 1);
  const found: Array<{ path: string[]; value: unknown }> = [];
  const within = (key: string, child: Schema, wrap: (value: unknown) => unknown) =>
    found.push(...examples(child, root, [...path, key], depth + 1).map(item => ({ path: item.path, value: wrap(item.value) })));
  for (const option of [...schema.anyOf ?? [], ...schema.oneOf ?? [], ...schema.allOf ?? []]) found.push(...examples(option, root, path, depth + 1));
  for (const [key, child] of Object.entries(schema.properties ?? {})) within(key, child, value => ({ [key]: value }));
  if (typeof schema.additionalProperties === 'object') within('en', schema.additionalProperties, value => ({ en: value }));
  if (schema.items) for (const child of [schema.items].flat()) found.push(...examples(child, root, path, depth + 1).map(item => ({ path: item.path, value: [item.value] })));
  // Fixed choices such as a status are not free text.
  if ([schema.type].flat().includes('string') && !schema.enum && schema.const === undefined) found.push({ path, value: 'forbidden' });
  return found;
}
const rules: ProjectRules = { timeZone: 'UTC', blockedWords: ['forbidden'], campaignNamePattern: null, freezes: [], blockOverBudget: false, budgets: [], currencyOf: () => null };
const fields = (tool: AnyToolDefinition) => {
  const schema = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Schema;
  return examples(schema, schema).map(({ path, value }) => ({ path: path.join('.'), field: path.at(-1)!,
    read: reviewAgainstRules([{ op: { provider: tool.namespace, accountId: '1', tool: tool.name, kind: 'create', payload: value as Record<string, unknown> }, preview: { summary: '', changes: [], coercions: [], budgetDeltas: [], serverValidated: true } }], rules, new Date()).violations.length > 0 }));
};
/** Identifiers, addresses and settings that nobody reads in an ad. */
const TECHNICAL = /(?:^|_)(?:ids?|urls?|uris?|hash|token|cursor|sha256|type|status|time|date|at|key|code|currency|country|language|locale|timezone)$/;

it('checks blocked words in every tool that writes text into ads', async () => {
  const { registry } = await createContext({ providerModules: providerModules() });
  const creative = registry.list().filter(tool => !tool.annotations.readOnly
    && /(?:create|update|add|replace|set)_(?:\w+_)?(?:ads?|creatives?|assets?|posts?|sitelinks?|callouts?|snippets?|cards?|forms?|extensions?|pins?|promotions?)$/.test(tool.name));
  expect(creative.length).toBeGreaterThan(40);
  // These only point to posts, media or store pages that already exist, or set status, dates and tracking.
  expect(creative.filter(tool => !fields(tool).some(item => item.read)).map(tool => tool.name).sort()).toMatchInlineSnapshot(`
    [
      "apple_create_ad",
      "apple_create_creative",
      "apple_update_ad",
      "apple_update_creative",
      "google_create_youtube_asset",
      "linkedin_create_reference_ad",
      "linkedin_set_creative_lead_form",
      "meta_create_ad",
      "meta_create_creative",
      "meta_update_ad",
      "pinterest_create_ad",
      "pinterest_update_ad",
      "reddit_create_ad",
      "reddit_update_ad",
      "snapchat_create_ad",
      "snapchat_update_ad",
      "spotify_create_asset",
      "x_create_media_creative",
      "x_create_promoted_posts",
      "x_create_repost_promotions",
      "x_create_scheduled_promoted_post",
    ]
  `);
  // Everything else that is not read. A field that people see in the ad belongs in TEXT_FIELD instead of this list.
  const unread = new Set(creative.flatMap(tool => fields(tool).filter(item => !item.read && !TECHNICAL.test(item.field)).map(item => item.field)));
  expect([...unread].sort()).toMatchInlineSnapshot(`
    [
      "ad_name",
      "author_organization",
      "call_to_action",
      "click_url_query_parameters",
      "dsc_name",
      "file_path",
      "googleplay_deep_link",
      "image",
      "ios_app_store_identifier",
      "ios_deep_link",
      "label",
      "landingPageUrl",
      "landing_page",
      "link",
      "media_keys",
      "name",
      "privacyPolicyUrl",
      "source",
      "thumbnail",
      "url_tags",
      "value",
      "variant",
      "video_cta_value",
    ]
  `);
});
