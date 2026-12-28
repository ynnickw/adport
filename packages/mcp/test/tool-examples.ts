import type { AnyToolDefinition } from '@adport/core';
import { z } from 'zod';

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema | Schema[]; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; $ref?: string; enum?: unknown[]; const?: unknown; $defs?: Record<string, Schema>; additionalProperties?: Schema | boolean };

function walk(schema: Schema, root: Schema, text: string, path: string[] = [], depth = 0): Array<{ path: string[]; value: unknown }> {
  if (depth > 25) return [];
  if (schema.$ref) return walk(schema.$ref.split('/').slice(1).reduce((value, key) => (value as Record<string, unknown>)[key], root as unknown) as Schema, root, text, path, depth + 1);
  const found: Array<{ path: string[]; value: unknown }> = [];
  const within = (key: string, child: Schema, wrap: (value: unknown) => unknown) =>
    found.push(...walk(child, root, text, [...path, key], depth + 1).map(item => ({ path: item.path, value: wrap(item.value) })));
  for (const option of [...schema.anyOf ?? [], ...schema.oneOf ?? [], ...schema.allOf ?? []]) found.push(...walk(option, root, text, path, depth + 1));
  for (const [key, child] of Object.entries(schema.properties ?? {})) within(key, child, value => ({ [key]: value }));
  if (typeof schema.additionalProperties === 'object') within('en', schema.additionalProperties, value => ({ en: value }));
  if (schema.items) for (const child of [schema.items].flat()) found.push(...walk(child, root, text, path, depth + 1).map(item => ({ path: item.path, value: [item.value] })));
  // Fixed choices such as a status are not free text.
  if ([schema.type].flat().includes('string') && !schema.enum && schema.const === undefined) found.push({ path, value: text });
  return found;
}

/** One example per text field of a tool, with the text in this field only, so new fields are covered without a list to maintain. */
export function examples(tool: AnyToolDefinition, text: string) {
  const schema = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Schema;
  return walk(schema, schema, text);
}
