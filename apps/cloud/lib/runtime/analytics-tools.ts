import 'server-only';
import { rememberReads, observedRead } from '../connections/read-health';
import { operationHealth } from './operation-health';
import { providerCategory } from '../connections/providers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ReadTimeout, withinReadDeadline } from '../read-deadline';
import { AdportError, type AdportRuntime } from '@adport/core';
import { captureProductEvent } from '../product-analytics/product-analytics';
import type { TenantPrincipal } from '../types';
import { recordBriefRead } from '../brief/reads';
import { recordAssistantRead } from '../assistants/assistant-connection';

const insideTool = new AsyncLocalStorage<boolean>();

/** Wrap this hosted instance only. The core registry and local adapters stay telemetry free. */
export function instrumentCloudTools(runtime: AdportRuntime, principal: TenantPrincipal, surface: 'dashboard' | 'mcp' | 'api'): AdportRuntime {
  const call = runtime.registry.call.bind(runtime.registry);
  runtime.registry.call = async (name, input, ctx) => {
    if (insideTool.getStore()) return call(name, input, ctx);
    const tool = runtime.registry.get(name);
    async function execute() {
      const started = Date.now();
      const provider = input && typeof input === 'object' && 'provider' in input ? input.provider : tool.namespace;
      function observe(error?: unknown) {
        if (surface === 'mcp' && tool.annotations.readOnly && runtime.dataSource !== 'synthetic') {
          rememberReads(principal.organizationId, new Date(started), observedRead(name, input, error));
        }
      }
      try {
        const result = await dispatch();
        const errors = (result as { errors?: unknown } | null)?.errors;
        const failures = Array.isArray(errors) ? errors : [];
        if ((result as { data_source?: string } | null)?.data_source !== 'synthetic') {
          observe(failures.length ? failures[0]?.message ?? 'unknown' : undefined);
        }
        if (!failures.length) console.info(JSON.stringify(operationHealth(surface, provider, started)));
        else {
          const groups = new Map<string, ReturnType<typeof operationHealth>>();
          for (const failure of failures) {
            const event = operationHealth(surface, failure?.provider ?? provider, started, failure?.message ?? 'unknown');
            groups.set(event.provider, event);
          }
          for (const event of groups.values()) console.info(JSON.stringify(event));
        }
        return result;
      } catch (error) {
        if ((error as { code?: string })?.code === 'PROVIDER_ERROR') observe(error);
        console.info(JSON.stringify(operationHealth(surface, provider, started, error ?? 'unknown')));
        throw error;
      }
    }
    async function dispatch() {
      const result = call(name, input, ctx);
      if (surface !== 'mcp' || !tool.annotations.readOnly) return result;
      try {
        return await withinReadDeadline(result, 90_000);
      } catch (error) {
        if (!(error instanceof ReadTimeout)) throw error;
        console.warn('MCP read timed out', tool.name);
        throw new AdportError('PROVIDER_ERROR', 'This read took too long. Try fewer accounts or a shorter date range.');
      }
    }
    if (tool.namespace === 'analytics' || providerCategory(tool.namespace) === 'analytics') return execute();
    const apply = input !== null && typeof input === 'object' && 'pending_operation_id' in input && Boolean(input.pending_operation_id);
    const category = tool.namespace === 'audit' && name !== 'recommendation_apply' ? 'audit' : !tool.annotations.readOnly ? (apply ? 'write_apply' : 'write_preview')
      : name === 'report' ? 'report' : 'read';
    return insideTool.run(true, async () => {
      try {
        const result = await execute();
        const value = (name === 'recommendation_apply' ? (result as { result?: unknown })?.result : result) as { status?: string; errors?: unknown[] } | null;
        // A preview is not an applied change, and partial provider failures are not success.
        if (value?.errors?.length) captureProductEvent(principal, { event: 'tool_failed', category, surface, reason: 'provider' });
        else if (category === 'audit' || tool.annotations.readOnly || value?.status === 'applied' || value?.status === 'pending_validation') {
          const completedCategory = tool.annotations.readOnly || category === 'audit' ? category : value?.status === 'applied' ? 'write_apply' : 'write_preview';
          const rows = (result as { rows?: unknown[] } | null)?.rows;
          captureProductEvent(principal, { event: 'tool_completed', category: completedCategory, surface,
            ...(name === 'report' ? { has_rows: Array.isArray(rows) && rows.length > 0 } : {}) });
          // Count only data reads through the assistant transport. Empty account
          // discovery, partial errors, previews and dashboard reads do not verify setup.
          const data = result as { accounts?: unknown[]; rows?: unknown[]; data_source?: string } | null;
          if (surface === 'mcp' && name === 'brief_get' && tool.annotations.readOnly && runtime.dataSource !== 'synthetic' && data?.data_source !== 'synthetic') {
            try { await recordBriefRead(principal, ctx.catalog?.selection.providers ?? null, result, ctx.catalog?.selection); }
            catch { console.error('Could not record brief read.'); }
          }
          if (surface === 'mcp' && runtime.dataSource !== 'synthetic' && tool.annotations.readOnly && data?.data_source !== 'synthetic'
            && ((name === 'report' && Boolean(data?.rows?.length)) || (name === 'accounts_list' && Boolean(data?.accounts?.length)))) {
            try { await withinReadDeadline(recordAssistantRead(principal), 1_500); }
            catch { console.error('Could not record assistant connection verification.'); }
          }
        }
        return result;
      } catch (error) {
        const code = (error as { code?: string })?.code;
        const reason = code?.startsWith('PENDING_') || code === 'POLICY_VIOLATION' ? 'policy'
          : code === 'INVALID_INPUT' ? 'invalid_input' : code === 'PROVIDER_ERROR' ? 'provider' : 'other';
        captureProductEvent(principal, { event: 'tool_failed', category, surface, reason });
        throw error;
      }
    });
  };
  return runtime;
}
