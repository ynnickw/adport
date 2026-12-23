import { z } from 'zod';
import { AdportError } from './errors.js';

/** Name of a campaign or ad group: one line, without surrounding spaces, within the platform's limits. */
export const entityName = (max: number, min = 1) => z.string().trim().min(min).max(max)
  .regex(/^[^\x00-\x1f\x7f]*$/, 'Use a single line without control characters');

interface Rename { provider: string; platform: string; label: string; id: string; before?: string | null; name: string }

/** Preview of a new name, worded the same on every platform. */
export function renamePreview(input: Rename) {
  const { label, id, name } = input, before = input.before ?? '';
  if (before === name) throw new AdportError('INVALID_INPUT', `${input.provider}: ${label} ${id} already has this name`);
  return {
    summary: `Rename ${input.platform} ${label} "${before || id}"`,
    changes: [`~ ${label} ${id} name: ${before} → ${name}`],
    fieldChanges: [{ field: 'Name', before, after: name }],
    coercions: [], budgetDeltas: [],
  };
}

/** For tools that can edit more than the name: the rename preview when the name is all that changes. */
export function renameOnly(fields: Record<string, unknown>, input: Omit<Rename, 'name'>): Partial<ReturnType<typeof renamePreview>> {
  const changed = Object.keys(fields).filter(key => fields[key] !== undefined);
  return changed.length === 1 && changed[0] === 'name' ? renamePreview({ ...input, name: String(fields.name) }) : {};
}
