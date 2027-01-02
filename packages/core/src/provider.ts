import type { AcquisitionAnalytics } from './tools/acquisition.js';
import type { CopyTarget } from './copies.js';
import type { CustomerListTarget } from './customer-lists.js';
import { AdportError } from './errors.js';
import type { NormalizedQuery, Report } from './model.js';
import type { ReviewField, WriteReview } from './tools/review.js';

export interface Account {
  provider: string;
  id: string;
  name: string;
  currency?: string;
  timezone?: string;
  status?: string;
}

export type WriteKind = 'create' | 'update' | 'remove';

export interface WriteOperation {
  /** Tool name that produced this operation for the audit trail. */
  tool: string;
  provider: string;
  accountId: string;
  /** Additional accounts affected by a cross-account action, derived by its tool. */
  affectedAccountIds?: string[];
  kind: WriteKind;
  payload: Record<string, unknown>;
}

export interface BudgetDelta {
  /** Human-readable target, e.g. "campaign c1 daily budget". */
  target: string;
  /** What the amount is, when the words of the target do not say it, such as "target CPA". */
  kind?: 'bid' | 'daily' | 'total';
  /** Campaign ID only when the budget belongs exclusively to one campaign. */
  campaignId?: string;
  /** Native budget ID when several campaigns can share it. */
  resource?: string;
  /** Currency reported by the provider; omit when unknown. */
  currency?: string;
  fromMicros?: number;
  toMicros: number;
  /** The new amount comes on top of current spend, for example when a campaign leaves a shared budget that keeps its amount. */
  additional?: boolean;
}

/** Budget deltas and policy caps are whole micros. 1.1 * 1,000,000 is not a whole number in floating point. */
export const toMicros = (units: number): number => Math.round(units * 1_000_000);

/** What a budget delta limits. Names inside a target can contain "daily" or "bid", so they stand in quotes and only the words around them count. */
export function budgetKind({ target, kind }: Pick<BudgetDelta, 'target' | 'kind'>): 'bid' | 'daily' | 'total' | 'other' {
  if (kind) return kind;
  // Cut from the first opening to the last closing quote. An expression for this can backtrack on long names.
  const start = target.search(/["“]/), end = Math.max(target.lastIndexOf('"'), target.lastIndexOf('”'));
  const words = start >= 0 && end > start ? target.slice(0, start) + target.slice(end + 1) : target;
  // As a word of its own or of a field name, because IDs can contain these three letters.
  return /(?<![A-Za-z0-9])[Bb]id(?![a-z0-9])/.test(words) ? 'bid' : /daily/i.test(words) ? 'daily' : /total|lifetime/i.test(words) ? 'total' : 'other';
}

/** One change of a reviewed set, with the values its platform reported. */
export interface PreviewItem {
  provider: string;
  accountId: string;
  subject: string;
  fields: ReviewField[];
  notices?: string[];
}

export interface WritePreview {
  /** Finding approvals have their own lifecycle. */
  fromFinding?: boolean;
  summary: string;
  changes: string[];
  /** Explicit values read by the provider; never inferred from freeform change text. */
  fieldChanges?: Array<{ field: string; before: string; after: string }>;
  /** Review context shown alongside structured fields; full changes remain in Details. */
  notes?: string[];
  /** Adjustments the guard forced (e.g. "status coerced to PAUSED"). Never silent. */
  coercions: string[];
  budgetDeltas: BudgetDelta[];
  /** True when the platform validated the operation server-side (dry run). */
  serverValidated: boolean;
  /** Further accounts that the change reaches, as the provider read them. They must be open to changes too. */
  affectedAccountIds?: string[];
  /** Stands for what the write sends but the review does not list one by one, such as copied settings or the events of a file. Applying refuses when it differs. */
  fingerprint?: string;
  /** Structured review, shared by the CLI and every graphical adapter. */
  review?: WriteReview;
  /** Every change covered by one approval, in the order it was requested. */
  items?: PreviewItem[];
}

/** What a provider's plan step returns: everything the preview shows, plus the call that makes the change. */
export type WritePlan<Result extends string[] | WriteResult = string[]> = Omit<WritePreview, 'serverValidated'> & { execute(): Promise<Result> };

export interface WriteResult {
  applied: true;
  resourceIds: string[];
  details?: unknown;
  /** Safe for audit/host display; summarize partial failures without identifiers or secrets. */
  warnings?: string[];
}

/** Policy-derived constraints handed to providers on every preview/apply. */
export interface WriteGuard {
  forcePausedCreation: boolean;
  /** An approved change is being read again right before it runs. A dry run is optional here, because the real request follows at once. */
  applying?: boolean;
  /** Private to one policy recheck and its corresponding execution. */
  usePlan?: <T>(build: () => Promise<T>) => Promise<T>;
}

export function writePlanFor<T>(guard: WriteGuard | undefined, build: () => Promise<T>): Promise<T> {
  return guard?.usePlan ? guard.usePlan(build) : build();
}

export interface ProviderCapabilities {
  serverDryRun: boolean;
  /** Configuration-only integrations do not participate in performance reports. */
  reporting?: boolean;
}

/** A ready-to-call tool invocation (flows through the normal validate→apply gate). */
export interface StandardAction {
  tool: string;
  input: Record<string, unknown>;
}

/**
 * Provider-declared mappings for cross-platform actions the audit harness can
 * propose (each provider knows its own tool names and native status values).
 */
export interface StandardActions {
  pauseCampaign?: (accountId: string, campaignId: string) => StandardAction;
}

export interface AdProvider {
  readonly acquisitionAnalytics?: AcquisitionAnalytics;
  /** Customer lists of one ad account, for the shared upload tool. */
  readonly customerLists?: (accountId: string) => CustomerListTarget;
  /** Reads and creates campaigns, ad groups and ads of one ad account, for the shared copy tools. */
  readonly copies?: (accountId: string) => CopyTarget;
  readonly id: string;
  capabilities(): ProviderCapabilities;
  listAccounts(): Promise<Account[]>;
  /** Enrich an already-authorized account without enumerating the whole grant. */
  accountMetadata?(accountId: string): Promise<Pick<Account, 'currency' | 'timezone'>>;
  report(query: NormalizedQuery): Promise<Report>;
  /** Dry-run the operation (server-side where supported, client-side diff otherwise). */
  previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview>;
  /** Execute the operation for real. Only the policy engine may call this. */
  applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult>;
  /** Optional cross-platform action mappings used by the recommendation harness. */
  standardActions?(): StandardActions;
}

export class ProviderRegistry {
  private providers = new Map<string, AdProvider>();

  register(provider: AdProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(id: string): AdProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new AdportError(
        'NOT_CONNECTED',
        `Provider "${id}" is not connected. Run \`adport connect ${id}\` first.`,
      );
    }
    return provider;
  }

  list(): AdProvider[] {
    return [...this.providers.values()];
  }
}

/** Select providers for a read operation and fail clearly when none exist. */
export function selectConnectedProviders(registry: ProviderRegistry, providerId?: string): AdProvider[] {
  if (providerId) return [registry.get(providerId)];
  const providers = registry.list();
  if (providers.length === 0) {
    throw new AdportError(
      'NOT_CONNECTED',
      'No ad providers are connected. Run `adport connect <provider>` or configure provider environment variables.',
    );
  }
  return providers;
}

/** Select the connected ad platforms. Analytics and tag integrations have no ad results. */
export function selectReportingProviders(registry: ProviderRegistry, providerId?: string): AdProvider[] {
  const providers = selectConnectedProviders(registry, providerId).filter((provider) => provider.capabilities().reporting !== false);
  if (providers.length) return providers;
  if (providerId) throw new AdportError('INVALID_INPUT', 'This integration exposes configuration; use its native read tools.');
  throw new AdportError('NOT_CONNECTED', 'No ad platform is connected. Connect one first. Analytics and tag integrations have their own tools.');
}
