import 'server-only';
import { after } from 'next/server';
import { AdportError, briefNoteAddSchema, briefNoteDeleteSchema, briefNoteUpdateSchema, briefRulesSaveSchema, briefSaveSchema, type BriefService, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { assistantBrief } from './reads';
import { requireScope } from '../auth/principal';
import type { PlatformScope } from '../monitoring/store';
import type { TenantPrincipal } from '../types';
import { addNote, changeNote, prepareNote, findNote, resolveBrief, resolveRules, saveBrief, saveRules } from './store';

const preview = (summary: string, changes: string[], notes: string[] = []): WritePreview =>
  ({ summary, changes, coercions: [], budgetDeltas: [], serverValidated: true, ...(notes.length ? { notes } : {}) });

/** Reads the new budgets once the response is on its way. The hourly check picks up whatever this misses. */
export function checkBudgetsSoon(projectId: string): void {
  // Loaded late: the check needs the tenant runtime, which itself needs this service.
  const check = () => import('./run').then(({ refreshBudgets }) => refreshBudgets(projectId)).catch(() => console.error('Budget check after a change failed'));
  try { after(check); } catch { /* Not inside a request. */ }
}

/** The assistant-facing side of the project brief. It has no access to any ad platform. */
export class ProjectBrief implements BriefService {
  constructor(private readonly principal: TenantPrincipal, private readonly campaignReadOnly = false) {}

  get scopeId() { return this.principal.organizationId; }

  async get(providers: PlatformScope, search?: string) {
    requireScope(this.principal, 'tools:read');
    return assistantBrief(this.scopeId, providers, !this.campaignReadOnly && this.principal.scopes.includes('tools:write') && this.principal.role !== 'viewer', search);
  }

  async previewWrite(op: WriteOperation, providers: PlatformScope): Promise<WritePreview> {
    this.authorize(op);
    switch (op.tool) {
      case 'brief_save': {
        const input = briefSaveSchema.parse(op.payload);
        const { changes } = await resolveBrief(this.principal, input, providers);
        // A dashboard or a second connection can have a wider view than the
        // proposing assistant. Never expand the set of goals it can replace.
        return { ...preview('Update the project brief', changes),
          ...(input.goals ? { fingerprint: JSON.stringify(providers ? [...providers].sort() : null) } : {}) };
      }
      case 'brief_rules_save': {
        const { changes, notices } = await resolveRules(this.principal, briefRulesSaveSchema.parse(op.payload), providers);
        return preview('Change monthly budgets and rules', changes, [...notices, 'A project owner or admin approves this in the dashboard. No campaign is changed.']);
      }
      case 'brief_note_add': {
        const note = briefNoteAddSchema.parse(op.payload);
        const { existing } = await prepareNote(this.scopeId, note, providers);
        if (existing) throw new AdportError('INVALID_INPUT', 'This note is already saved. Use brief_get to check it before proposing a change.');
        return preview('Add a project note', [
          [note.date ?? 'Today', note.kind, note.provider, note.ad_account_id, note.entity, note.text].filter(Boolean).join(' · '),
          ...[note.rationale, note.evidence, note.review_on && 'Review on ' + note.review_on].filter((value): value is string => Boolean(value)),
        ], note.kind === 'restriction' ? ['Advisory only. This does not enforce a rule.'] : []);
      }
      case 'brief_note_delete':
      case 'brief_note_update': {
        const update = op.tool === 'brief_note_update' ? briefNoteUpdateSchema.parse(op.payload) : undefined;
        const input = update ?? briefNoteDeleteSchema.parse(op.payload);
        const note = await findNote(this.scopeId, input.note_id, providers);
        if (input.version !== undefined && note.version !== input.version) throw new AdportError('PENDING_MISMATCH', 'This note changed. Read it again.');
        return { ...preview(update ? 'Update a project note' : 'Delete a project note',
          [note.text, ...(update ? [note.state + ' → ' + update.state, ...(update.review_on !== undefined ? ['Review: ' + (update.review_on ?? 'None')] : [])] : [])]),
          fingerprint: String(note.version) };
      }
      default: throw new AdportError('UNKNOWN_TOOL', `Unknown brief action ${op.tool}.`);
    }
  }

  async applyWrite(op: WriteOperation, providers: PlatformScope): Promise<WriteResult> {
    this.authorize(op);
    switch (op.tool) {
      case 'brief_save': await saveBrief(this.principal, briefSaveSchema.parse(op.payload), providers); return { applied: true, resourceIds: [this.scopeId] };
      case 'brief_rules_save': {
        const { budgetsChanged } = await saveRules(this.principal, briefRulesSaveSchema.parse(op.payload), providers);
        if (budgetsChanged) checkBudgetsSoon(this.scopeId);
        return { applied: true, resourceIds: [this.scopeId] };
      }
      case 'brief_note_add': return { applied: true, resourceIds: [(await addNote(this.principal, briefNoteAddSchema.parse(op.payload), providers)).id] };
      case 'brief_note_update':
      case 'brief_note_delete': {
        const update = op.tool === 'brief_note_update' ? briefNoteUpdateSchema.parse(op.payload) : undefined;
        const input = update ?? briefNoteDeleteSchema.parse(op.payload);
        await changeNote(this.principal, input, providers);
        return { applied: true, resourceIds: [input.note_id] };
      }
      default: throw new AdportError('UNKNOWN_TOOL', `Unknown brief action ${op.tool}.`);
    }
  }

  private authorize(op: WriteOperation) {
    requireScope(this.principal, 'tools:write');
    if (op.accountId !== this.scopeId) throw new AdportError('INVALID_INPUT', 'This belongs to another project.');
  }
}
