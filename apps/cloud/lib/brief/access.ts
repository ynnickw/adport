import type { Policy } from '@adport/core';
import type { TenantPrincipal } from '../types';

export const RULES_TOOL = 'brief_rules_save';
export const isProjectAdmin = (role: TenantPrincipal['role']) => role === 'owner' || role === 'admin';

/** Monthly budgets and rules bind every member, so only owners and admins accept them. A project can require the same for ad changes. */
export const mayApprove = (policy: Policy, tool: string, role: TenantPrincipal['role']) =>
  isProjectAdmin(role) || (tool !== RULES_TOOL && policy.dashboard_approvers !== 'admins');

export const ADMIN_APPROVAL_NOTE = 'A project owner or admin can approve this change.';
