import { briefGetSchema, briefNoteAddSchema, briefNoteDeleteSchema, briefOutput, briefRulesSaveSchema, briefSaveSchema, type BriefService } from '../brief.js';
import { AdportError } from '../errors.js';
import type { AdProvider } from '../provider.js';
import { defineTool, type AnyToolDefinition, type ToolContext } from './registry.js';
import { guardedWriteTool } from './write.js';

function service(ctx: ToolContext): BriefService {
  if (!ctx.brief) throw new AdportError('NOT_CONNECTED', 'The project brief needs a hosted Adport project.');
  return ctx.brief;
}
/** A connection limited to some platforms only sees and edits goals and budgets for those platforms. */
const platforms = (ctx: ToolContext) => ctx.catalog?.selection.providers ?? null;

function target(ctx: ToolContext) {
  const brief = service(ctx), selected = platforms(ctx);
  const provider: AdProvider = {
    id: 'brief', capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [],
    report: async () => { throw new AdportError('INVALID_INPUT', 'Use the report tool for performance data.'); },
    previewWrite: op => brief.previewWrite(op, selected), applyWrite: op => brief.applyWrite(op, selected),
  };
  return { provider, accountId: brief.scopeId };
}

const shared = { namespace: 'core', provider: 'brief', openWorld: false, contextTarget: target,
  catalog: { category: 'core', exposure: 'standard' } } as const;

/** Registered only by hosts that store projects. */
export function briefTools(): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'brief_get', namespace: 'core', catalog: shared.catalog, output: briefOutput,
      description: 'Read the project brief: what the business does, how to work on its accounts, goals, monthly budgets with their current pace, rules that Adport enforces, and dated notes from earlier work. Read it once before analyzing results or proposing changes, and compare results with these goals.',
      input: briefGetSchema, annotations: { readOnly: true, openWorld: false },
      handler: async ({ search }, ctx) => service(ctx).get(platforms(ctx), search),
    }),
    guardedWriteTool({ ...shared, name: 'brief_save', kind: 'update', payload: briefSaveSchema,
      description: 'Save the business background, working instructions or goals of the project brief. Fields you omit stay unchanged.' }),
    guardedWriteTool({ ...shared, name: 'brief_rules_save', kind: 'update', payload: briefRulesSaveSchema,
      description: 'Propose monthly budgets and the rules Adport enforces for every change: blocked words in ad text, campaign name pattern, dates without changes, and the time zone they use. A project owner or admin always approves this in the Adport dashboard, so share the returned link.' }),
    guardedWriteTool({ ...shared, name: 'brief_note_add', kind: 'create', payload: briefNoteAddSchema, destructive: false,
      description: 'Remember one decision, test result or client request with its date, so later conversations know about it. Do not store passwords or personal data.' }),
    guardedWriteTool({ ...shared, name: 'brief_note_delete', kind: 'remove', payload: briefNoteDeleteSchema, destructive: true,
      description: 'Delete a note from the project brief.' }),
  ];
}
