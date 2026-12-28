import { expect, it } from 'vitest';
import { createContext } from '@adport/core';
import { providerModules } from './provider-fixtures.js';
import { examples } from './tool-examples.js';

const { registry } = await createContext({ providerModules: providerModules() });

/** Data about a person, or a list of people that is already hashed. Addresses of stores and settings are not personal. */
const PERSONAL = /^(?:hashed_)?(?:email|email_address|phone|phone_number|em|ph)$|^(?:caller_id|client_ip_address|ip_address|user_data|user_identifiers|people|hashes|records_sha256)$/;

it('keeps personal data out of the approval data of every tool', () => {
  const personal = registry.list().map(tool => ({ tool, paths: examples(tool, 'x').map(item => item.path).filter(path => path.some(key => PERSONAL.test(key))) })).filter(item => item.paths.length);
  expect(personal.flatMap(({ tool, paths }) => paths.filter(path => !(tool.sensitiveInputs ?? []).some(input => `${path.join('.')}.`.startsWith(`${input}.`))).map(path => `${tool.name}: ${path.join('.')}`))).toEqual([]);
  // Each tool that takes customer records or conversion events.
  expect(personal.map(({ tool }) => tool.name).sort()).toMatchInlineSnapshot(`
    [
      "customer_list_upload",
      "google_ingest_conversion_events",
      "google_upload_call_conversions",
      "google_upload_click_conversions",
      "google_upload_conversion_adjustments",
      "gravity_send_conversion_events",
      "linkedin_send_conversion_events",
      "meta_send_conversion_events",
      "microsoft_upload_offline_conversion_adjustments",
      "microsoft_upload_offline_conversions",
      "openai_send_conversion_events",
      "pinterest_create_customer_list",
      "pinterest_send_conversion_events",
      "pinterest_update_customer_list_records",
      "reddit_send_conversion_events",
      "reddit_update_audience_users",
      "snapchat_add_audience_users",
      "snapchat_remove_audience_users",
      "snapchat_send_conversion_events",
      "spotify_send_conversion_events",
      "tiktok_send_conversion_events",
      "x_send_conversion_events",
      "x_update_custom_audience_users",
    ]
  `);
});

it('answers an unreadable address or number with a message about the field, never with an exception', () => {
  const thrown = registry.list().flatMap(tool => ['example.com', '1.5', 'https://'].flatMap(text => examples(tool, text).flatMap(({ path, value }) => {
    try { tool.input.safeParse(value); return []; } catch (error) { return [`${tool.name}: ${path.join('.')}: ${String(error)}`]; }
  })));
  expect(thrown).toEqual([]);
});
