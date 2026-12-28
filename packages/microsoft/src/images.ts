import { AdportError, LocalMediaResolver, creativesOutput, defineTool, guardedWriteTool, mediaSourceFields, type AnyToolDefinition, type Creative, type MediaResolver, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { MicrosoftAdsClient, type RequestScope } from './client.js';
import { MicrosoftNativeService, microsoftId as id, microsoftNativeId as nativeId, microsoftRows as rows, type MicrosoftPlan, type MicrosoftRow as Row } from './native.js';
import type { MicrosoftAdsProvider } from './provider.js';

const imageType = z.enum(['GenericImage', 'Image16x9', 'Image15x10', 'Image4x3', 'Image12x10', 'Image1x1', 'Image191x100', 'Image4x1']);
const upload = z.object({ ...mediaSourceFields, image_type: imageType.default('GenericImage'), alt_text: z.string().max(1000).optional() })
  .refine(value => Boolean(value.media_id) !== Boolean(value.file_path), 'Choose media_id or file_path');
const image = z.object({ image_id: id });
const output = creativesOutput.extend({ images: z.array(z.record(z.string(), z.unknown())), next_page_index: z.number().int().nonnegative().optional() });
export const MICROSOFT_IMAGE_WRITES = new Set(['microsoft_upload_image', 'microsoft_delete_image']);

/** MicrosoftDocs/Advertising@fdee2fcf and official Python SDK@4b6fb31c; live-verified CSV flags. */
export class MicrosoftImageService extends MicrosoftNativeService {
  constructor(client: MicrosoftAdsClient, scope: (account: string) => Promise<RequestScope>, campaign: (account: string, campaign: string) => Promise<unknown>, private readonly media: MediaResolver = new LocalMediaResolver()) { super(client, scope, campaign); }

  private async page(account: string, pageIndex: number, pageSize: number): Promise<Row[]> {
    const result = await this.request(account, 'MediaMetaData/QueryByAccountId', {
      MediaEnabledEntities: 'ImageAdExtension, ResponsiveAd', PageInfo: { Index: pageIndex, Size: pageSize }, ReturnAdditionalFields: 'Text',
    });
    if (!Object.hasOwn(result, 'MediaMetaData')) throw new AdportError('PROVIDER_ERROR', 'microsoft: image-library metadata was not returned');
    const images = rows(result.MediaMetaData);
    if (images.length > pageSize || new Set(images.map(value => nativeId(value.Id))).size !== images.length) throw new AdportError('PROVIDER_ERROR', 'microsoft: invalid image-library page');
    return images;
  }

  private async scan(account: string, imageIds: string[]) {
    const missing = new Set(imageIds.map(value => id.parse(value))), found: Row[] = [], seen = new Set<string>();
    for (let page = 0; missing.size && page < 5; page++) {
      const values = await this.page(account, page, 1000);
      for (const value of values) {
        const key = nativeId(value.Id);
        if (seen.has(key)) throw new AdportError('PROVIDER_ERROR', 'microsoft: image-library pagination did not advance');
        seen.add(key);
        if (missing.delete(key)) found.push(value);
      }
      if (values.length < 1000) return { found, missing, complete: true };
    }
    return { found, missing, complete: !missing.size };
  }

  private async owned(account: string, imageId: string): Promise<Row> {
    const { found, complete } = await this.scan(account, [imageId]);
    if (!complete) throw new AdportError('PROVIDER_ERROR', 'microsoft: cannot verify image ownership within the 5000-image library scan limit');
    if (!found[0]) throw new AdportError('INVALID_INPUT', 'microsoft: image was not found in the selected account library');
    return found[0];
  }

  private gallery(account: string, images: Row[], truncated: boolean, nextPage?: number) {
    const creatives: Creative[] = images.map(value => {
      const imageId = nativeId(value.Id), alt = typeof value.Text === 'string' ? value.Text : undefined;
      const representations = rows(value.Representations);
      const media: Creative['media'] = representations.flatMap(item => {
        if (typeof item.Url !== 'string') return [];
        try {
          const url = new URL(item.Url);
          if (url.protocol === 'https:' && !url.username && !url.password && url.hostname === 'www.bing.com') return [{ type: 'image' as const, url: item.Url, ...(alt ? { alt } : {}) }];
        } catch { /* Unsupported previews remain in native metadata. */ }
        return [];
      });
      return { id: imageId, account_id: account, provider: 'microsoft', name: `Image ${imageId}`, type: String(value.MediaType ?? 'IMAGE'), headlines: [], descriptions: alt ? [alt] : [], landing_urls: [], media, actions: [] };
    });
    return output.parse({ images, creatives, truncated, ...(nextPage !== undefined ? { next_page_index: nextPage } : {}) });
  }

  async list(input: { account_id: string; page_index: number; page_size: number }) {
    const images = await this.page(input.account_id, input.page_index, input.page_size);
    const truncated = images.length === input.page_size;
    return this.gallery(input.account_id, images, truncated, truncated ? input.page_index + 1 : undefined);
  }

  async get(input: { account_id: string; image_id: string }) {
    return this.gallery(input.account_id, [await this.owned(input.account_id, input.image_id)], false);
  }

  async lookupMany(account: string, imageIds: string[]) {
    const { found, missing } = await this.scan(account, imageIds);
    return { ...this.gallery(account, found, missing.size > 0), missing_image_ids: [...missing] };
  }

  async extensionUses(input: { account_id: string; image_id: string }) {
    await this.owned(input.account_id, input.image_id);
    const result = await this.request(input.account_id, 'MediaAssociations/Query', { MediaEnabledEntities: 'ImageAdExtension', MediaIds: [input.image_id] });
    // The native response is one array of associations per requested media ID.
    if (!Array.isArray(result.MediaAssociations) || result.MediaAssociations.length !== 1 || !Array.isArray(result.MediaAssociations[0])) throw new AdportError('PROVIDER_ERROR', 'microsoft: image-extension associations were not returned');
    const associations = rows(result.MediaAssociations[0]);
    for (const value of associations) {
      nativeId(value.EntityId);
      if (nativeId(value.MediaId) !== input.image_id || value.MediaEnabledEntity !== 'ImageAdExtension') throw new AdportError('PROVIDER_ERROR', 'microsoft: image-extension association identity mismatch');
    }
    return { image_id: input.image_id, associations, coverage: 'ImageAdExtension only; ResponsiveAd uses are not returned by this API', truncated: false };
  }

  async plan(op: WriteOperation): Promise<MicrosoftPlan> {
    id.parse(op.accountId);
    const expectedKind = op.tool === 'microsoft_upload_image' ? 'create' : 'remove';
    if (op.provider !== 'microsoft' || !MICROSOFT_IMAGE_WRITES.has(op.tool) || op.kind !== expectedKind) throw new AdportError('INVALID_INPUT', 'microsoft: image operation kind mismatch');
    if (op.tool === 'microsoft_upload_image') {
      const input = upload.parse(op.payload);
      // The native Image.Data limit is 102400 base64 characters.
      const file = await this.media.read(input, { maxBytes: 76800, contentTypes: ['image/png', 'image/jpeg', 'image/gif'] });
      const warnings: string[] = [];
      return { summary: `Upload Microsoft image ${file.name}`, changes: [`+ ${input.image_type}; ${file.contentType}; ${file.bytes.byteLength} bytes; SHA-256 ${file.sha256}`, ...(input.alt_text !== undefined ? [`Image alt text: ${JSON.stringify(input.alt_text)}`] : []), 'Creates an unattached image. Microsoft validates dimensions and rejects animation; PNG images are converted to JPEG.'], coercions: [], budgetDeltas: [], resultWarnings: () => warnings, execute: async () => {
        const result = await this.request(op.accountId, 'Media', { AccountId: op.accountId, Media: [{ Type: 'Image', MediaType: input.image_type, ...(input.alt_text !== undefined ? { Text: input.alt_text } : {}), Data: Buffer.from(file.bytes).toString('base64') }] });
        const created = Array.isArray(result.MediaIds) ? result.MediaIds.filter(value => value !== null).map(nativeId) : [];
        if (created.length !== 1) throw new AdportError('PROVIDER_ERROR', 'microsoft: image upload receipt mismatch; reconcile before retrying', { resourceIds: created });
        let readback: Row | undefined;
        try {
          const { found, complete } = await this.scan(op.accountId, created);
          if (!complete) {
            warnings.push(`Microsoft accepted the upload. The library has 5000 images or more, so Adport could not check image ${created[0]} there. Check it in Microsoft Advertising.`);
            return created;
          }
          readback = found[0];
        } catch { /* Reported below, like an image that is missing. */ }
        if (!readback) throw new AdportError('PROVIDER_ERROR', `microsoft: image ${created[0]} upload was accepted but library readback failed; reconcile before retrying`, { resourceIds: created });
        if (input.alt_text !== undefined && readback.Text !== input.alt_text) throw new AdportError('PROVIDER_ERROR', 'microsoft: uploaded image alt text was not confirmed; reconcile before retrying', { resourceIds: created });
        return created;
      } };
    }
    const input = image.parse(op.payload), current = await this.owned(op.accountId, input.image_id);
    const uses = await this.extensionUses({ account_id: op.accountId, image_id: input.image_id });
    if (uses.associations.length) throw new AdportError('INVALID_INPUT', 'microsoft: image is assigned to an image extension; remove the reference before deletion');
    const warnings: string[] = [];
    return { summary: `Delete Microsoft image ${input.image_id}`, changes: [`- ${input.image_id}; type ${String(current.MediaType)}; alt text ${JSON.stringify(current.Text ?? null)}`, 'Permanent deletion. Microsoft atomically rejects images assigned to any image extension or responsive ad. The preflight association API covers image extensions only.'], coercions: [], budgetDeltas: [], resultWarnings: () => warnings, execute: async () => {
      await this.request(op.accountId, 'Media', { AccountId: op.accountId, MediaIds: [input.image_id] }, 'DELETE');
      const { found, complete } = await this.scan(op.accountId, [input.image_id]);
      if (!complete) warnings.push(`Microsoft accepted the deletion. The library has 5000 images or more, so Adport could not check that image ${input.image_id} is gone. Check it in Microsoft Advertising.`);
      if (found.length) throw new AdportError('PROVIDER_ERROR', 'microsoft: image deletion was not confirmed; reconcile before retrying', { resourceIds: [input.image_id] });
      return [input.image_id];
    } };
  }
}

export function microsoftImageTools(provider: MicrosoftAdsProvider): AnyToolDefinition[] {
  return [
    defineTool({ name: 'microsoft_images', namespace: 'microsoft', description: 'View account-library image metadata, alt text and native image previews. Native page indexes start at zero; a full page may have a continuation.', input: z.object({ account_id: id, page_index: z.number().int().nonnegative().max(100000).default(0), page_size: z.number().int().positive().max(1000).default(20) }), output, presentation: 'creatives', pagination: { cursorInput: 'page_index', cursorOutput: 'next_page_index' }, annotations: { readOnly: true }, handler: input => provider.images.list(input) }),
    defineTool({ name: 'microsoft_get_library_image', namespace: 'microsoft', description: 'Read one image through the selected account library finder, including native alt text and previews. Ownership lookup is bounded to 5000 images.', input: z.object({ account_id: id, image_id: id }), output, presentation: 'creatives', annotations: { readOnly: true }, handler: input => provider.images.get(input) }),
    defineTool({ name: 'microsoft_image_extension_associations', namespace: 'microsoft', description: 'Read image-extension references for an account-owned image. This API does not return responsive-ad references; an empty result does not prove global non-use.', input: z.object({ account_id: id, image_id: id }), output: z.object({ image_id: id, associations: z.array(z.record(z.string(), z.unknown())), coverage: z.string(), truncated: z.boolean() }), annotations: { readOnly: true }, handler: input => provider.images.extensionUses(input) }),
    guardedWriteTool({ name: 'microsoft_upload_image', namespace: 'microsoft', provider: 'microsoft', kind: 'create', description: 'Upload a SHA-256-bound static image as an unattached account asset. Hosted calls require project media_id. Native cap 76800 bytes; PNG converts to JPEG. Alt text is set at creation; no serving association is created.', payload: upload }),
    guardedWriteTool({ name: 'microsoft_delete_image', namespace: 'microsoft', provider: 'microsoft', kind: 'remove', description: 'Permanently delete an account-owned image only if Microsoft verifies it is unassigned. Preflight checks image-extension uses; native deletion also rejects responsive-ad assignments.', payload: image }),
  ];
}
