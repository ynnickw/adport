import type { TenantPrincipal } from '../types';

export const RULES_TOOL = 'brief_rules_save';
/** Monthly budgets and rules bind every member, so only owners and admins accept them. */
export const mayApprove = (tool: string, role: TenantPrincipal['role']) => tool !== RULES_TOOL || role === 'owner' || role === 'admin';
