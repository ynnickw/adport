import { z } from 'zod';

const storeUrl = z.string().url().refine(value => {
  const url = new URL(value);
  // Meta's own app inventory still returns legacy http://itunes.apple.com URLs.
  // This value is sent to Meta as data; Adport never fetches the store URL.
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash;
}, 'Use an HTTP(S) app-store URL without credentials or a fragment');

export const appPromotedObject = z.object({
  application_id: z.string().regex(/^\d+$/).describe('Meta application ID from meta_advertisable_applications, not the App Store ID'),
  object_store_url: storeUrl.optional(),
}).strict();

/** AdPromotedObject.CustomEventType in Meta's Business SDK, checked 2026-12-23. */
const conversionEvent = z.enum(['PURCHASE', 'LEAD', 'COMPLETE_REGISTRATION', 'ADD_TO_CART', 'ADD_TO_WISHLIST', 'INITIATED_CHECKOUT', 'ADD_PAYMENT_INFO', 'CONTENT_VIEW', 'SEARCH', 'START_TRIAL',
  'SUBSCRIBE', 'SUBMIT_APPLICATION', 'CONTACT', 'SCHEDULE', 'FIND_LOCATION', 'CUSTOMIZE_PRODUCT', 'DONATE', 'TUTORIAL_COMPLETION', 'LEVEL_ACHIEVED', 'ACHIEVEMENT_UNLOCKED', 'SPENT_CREDITS', 'RATE',
  'AD_IMPRESSION', 'LISTING_INTERACTION', 'SERVICE_BOOKING_REQUEST', 'MESSAGING_CONVERSATION_STARTED_7D', 'D2_RETENTION', 'D7_RETENTION', 'OTHER']);
const metaId = z.string().regex(/^\d+$/);

/** What an ad set optimizes for. Combinations checked against Meta's ad set and promoted object references and live dry runs, 2026-12-23. */
export const adSetPromotedObject = z.object({
  pixel_id: metaId.optional().describe('Website events: a pixel from meta_list_pixels, with custom_event_type'),
  custom_event_type: conversionEvent.optional().describe('Event of the pixel or app to optimize for, such as PURCHASE or LEAD'),
  custom_event_str: z.string().trim().min(1).max(100).optional().describe('Exact name of your own event, with custom_event_type OTHER'),
  custom_conversion_id: metaId.optional().describe('A custom conversion instead of a pixel event'),
  application_id: metaId.optional().describe('App promotion: the Meta application ID from meta_advertisable_applications, with object_store_url'),
  object_store_url: storeUrl.optional(),
  page_id: metaId.optional().describe('A Facebook Page, for instant forms and messages'),
}).strict().superRefine((value, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const sources = [value.pixel_id, value.custom_conversion_id, value.application_id].filter(Boolean).length;
  if (sources > 1) issue('pixel_id', 'Choose one of pixel_id, custom_conversion_id and application_id');
  if (!sources && !value.page_id) issue('pixel_id', 'Pass pixel_id, custom_conversion_id, application_id or page_id');
  if (value.pixel_id && !value.custom_event_type) issue('custom_event_type', 'A pixel needs custom_event_type, such as PURCHASE or LEAD');
  if (value.custom_event_type && !value.pixel_id && !value.application_id) issue('custom_event_type', 'custom_event_type needs pixel_id or application_id');
  if ((value.custom_event_type === 'OTHER') !== (value.custom_event_str !== undefined)) issue('custom_event_str', 'Use custom_event_str together with custom_event_type OTHER, and only then');
  if (!value.application_id !== !value.object_store_url) issue('object_store_url', 'Pass application_id and object_store_url together');
});

// Application.object_store_urls is an API object, not the campaign's singular URL.
export const advertisableApplication = z.object({
  id: z.string().regex(/^\d+$/),
  name: z.string().nullish(),
  object_store_urls: z.record(z.string(), z.unknown()).nullish(),
});

export const advertisableApplicationsOutput = z.object({
  applications: z.array(advertisableApplication),
  count: z.number().int().nonnegative(),
  next_cursor: z.string().optional(),
  truncated: z.boolean(),
});

export type AppPromotedObject = z.infer<typeof appPromotedObject>;
export type AdSetPromotedObject = z.infer<typeof adSetPromotedObject>;
