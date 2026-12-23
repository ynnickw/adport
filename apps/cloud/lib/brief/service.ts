import 'server-only';
import { after } from 'next/server';
import { AdportError, briefNoteAddSchema, briefNoteDeleteSchema, briefRulesSaveSchema, briefSaveSchema, type BriefService, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { requireScope } from '../auth/principal';
import type { PlatformScope } from '../monitoring/store';
import type { TenantPrincipal } from '../types';
import { addNote, deleteNote, findNote, readBrief, resolveBrief, resolveRules, saveBrief, saveRules } from './store';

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
  constructor(private readonly principal: TenantPrincipal) {}

  get scopeId() { return this.principal.organizationId; }

  async get(providers: PlatformScope, search?: string) {
    requireScope(this.principal, 'tools:read');
    return readBrief(this.scopeId, providers, { search });
  }

  async previewWrite(op: WriteOperation, providers: PlatformScope): Promise<WritePreview> {
    this.authorize(op);
    switch (op.tool) {
      case 'brief_save': return preview('Update the project brief', (await resolveBrief(this.principal, briefSaveSchema.parse(op.payload), providers)).changes);
      case 'brief_rules_save': {
        const { changes, notices } = await resolveRules(this.principal, briefRulesSaveSchema.parse(op.payload), providers);
        return preview('Change monthly budgets and rules', changes, [...notices, 'A project owner or admin approves this in the dashboard. No campaign is changed.']);
      }
      case 'brief_note_add': {
        const { text, date } = briefNoteAddSchema.parse(op.payload);
        return preview('Add a project note', [`${date ?? 'Today'}: ${text}`]);
      }
      case 'brief_note_delete': return preview('Delete a project note', [(await findNote(this.scopeId, briefNoteDeleteSchema.parse(op.payload).note_id)).text]);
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
      case 'brief_note_add': return { applied: true, resourceIds: [(await addNote(this.principal, briefNoteAddSchema.parse(op.payload))).id] };
      case 'brief_note_delete': {
        const { note_id } = briefNoteDeleteSchema.parse(op.payload);
        await deleteNote(this.principal, note_id);
        return { applied: true, resourceIds: [note_id] };
      }
      default: throw new AdportError('UNKNOWN_TOOL', `Unknown brief action ${op.tool}.`);
    }
  }

  private authorize(op: WriteOperation) {
    requireScope(this.principal, 'tools:write');
    if (op.accountId !== this.scopeId) throw new AdportError('INVALID_INPUT', 'This belongs to another project.');
  }
}
