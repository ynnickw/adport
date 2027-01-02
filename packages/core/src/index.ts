export { AdportError, concernsNext, ConnectionError, FILE_TIMEOUT_MS, googleQuotaExceeded, invalid, noAnswer, providerFailure, REQUEST_TIMEOUT_MS, unansweredBy, type ProviderFailure, type AdportErrorCode } from './errors.js';
export { canonicalAccountId } from './account-id.js';
export { creativeSchema, creativesOutput, creativeActionSchema, creativeFieldSchema, creativeStatusAction, landingUrl, webUrl, type Creative, type CreativeAction } from './creatives.js';
export { LocalMediaResolver, mediaSourceFields, mediaContentType, mediaAssetSchema, verifyMedia, mediaUploadMetadataSchema, mediaWriteSchemas, mediaListSchema, mediaPlatformSchema, MEDIA_PLATFORMS, hostFileSchema, MAX_PROJECT_MEDIA_BYTES, MAX_INLINE_MEDIA_BYTES, MEDIA_UPLOAD_PART_BYTES, PROJECT_MEDIA_TYPES, type HostFile, type ManagedMediaLibrary, type MediaAsset, type MediaListInput, type MediaLibrary, type MediaSource, type MediaResolver, type VerifiedMedia } from './media.js';
export { MEDIA_UPLOAD_TOOLS, MEDIA_PREPARATION_TOOLS } from './tools/media-distribution.js';
export { mapBounded } from './concurrency.js';
export { reportAccounts } from './report-accounts.js';
export { csvDelimiter, csvRows } from './csv.js';
export { asRecord, isRecord, safeJson } from './json.js';
export { adportHome } from './paths.js';
export { trimSlashes } from './native-path.js';
export {
  METRICS,
  ENTITY_LEVELS,
  DATE_PRESETS,
  addRatios,
  limitRows,
  metricInputs,
  pickMetrics,
  resolveDateRange,
  rangeDayCount,
  roundMetrics,
  type MetricName,
  type EntityLevel,
  type DatePreset,
  type DateRange,
  type NormalizedQuery,
  type Report,
  type ReportGap,
  type ReportRow,
} from './model.js';
export {
  ProviderRegistry,
  budgetKind,
  selectConnectedProviders,
  toMicros,
  type Account,
  type AdProvider,
  type BudgetDelta,
  type PreviewItem,
  type ProviderCapabilities,
  type StandardAction,
  type StandardActions,
  writePlanFor,
  type WriteGuard,
  type WriteKind,
  type WriteOperation,
  type WritePlan,
  type WritePreview,
  type WriteResult,
} from './provider.js';
export {
  type AuditFinding,
  type FindingSeverity,
  type FindingStatus,
  type Rule,
  type RuleContext,
  type RuleFinding,
  type RulePack,
} from './audit/types.js';
export { corePerformancePack } from './audit/packs/core-performance.js';
export { FindingsStore, type FindingsRepository } from './audit/store.js';
export { AuditRunner, type AuditRunOptions, type AuditRunResult } from './audit/runner.js';
export { auditTools } from './audit/tools.js';
export { CredentialStore, type CredentialRecord, type CredentialSource } from './credentials/store.js';
export { GOOGLE_TOKEN_URL, oauthAnswer, OAuthGrant, oauthTokenSchema, renewedTokenWriter, renewGoogleAccess, requestOAuthToken, resolveOAuthCredentials, type OAuthCredentials, type OAuthToken } from './credentials/oauth.js';
export { FileResourceSecretStore, resourceSecretKey, type ResourceSecretScope, type ResourceSecretStore } from './credentials/resources.js';
export { FileCatalogAccessStore, type CatalogAccessGrant, type CatalogAccessRules, type CatalogAccessScope } from './credentials/catalog-access.js';
export { policySchema, loadPolicy, DEFAULT_POLICY, approvableInDashboard, approvesInDashboard, requiresDashboardApproval, type Policy, type LoadedPolicy } from './policy/policy.js';
export { PendingStore, replacesPreview, type ApprovalState, type ApprovalStatus, type PendingOperation, type PendingOperationStore } from './policy/pending.js';
export { errorCode, isRefusedStatus, statusCode, trackWriteRequest, writeRefusal } from './policy/write-outcome.js';
export { AuditLog, type AuditEntry, type AuditEntryStore } from './policy/audit.js';
export { PolicyEngine, canonicalHash, canonicalJson, hashOperation, type ApplyOutcome, type ChangeReview, type ChangeReviewer, type ValidationOutcome } from './policy/engine.js';
export { type ChangeSet, type ChangeSetItem } from './policy/change-set.js';
export { MAX_BULK_CHANGES } from './tools/bulk.js';
export { CUSTOMER_LIST_PROVIDERS, type CustomerListProvider } from './tools/customer-lists.js';
export { COPY_PROVIDERS, type CopyProvider } from './tools/copies.js';
export { type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from './copies.js';
export { NOT_A_CUSTOMER_LIST, batches, listColumn, type CustomerListAction, type CustomerListTarget, type CustomerListTransfer, type ListedPerson, type NewCustomerList } from './customer-lists.js';
export * from './people.js';
export * from './conversions.js';
export * from './history.js';
export * from './conversion-sender.js';
export {
  ToolRegistry,
  defineTool,
  toolProvider,
  nextPageArguments,
  additionalAccountIds,
  type AnyToolDefinition,
  type ToolAnnotations,
  type ToolContext,
} from './tools/registry.js';
export { gtmTools, gtmWriteSchemas, GTM_SCOPES, type GtmReader } from './tools/gtm.js';
export { guardedWriteTool } from './tools/write.js';
export { collectBudgets, collectIds, hasField } from './native-body.js';
export * from './monitoring.js';
export { monitoringTools } from './tools/monitoring.js';
export * from './brief.js';
export { briefTools } from './tools/brief.js';
export { activeFreeze, dailyBudgetChange, projectRuleReviewer, reviewAgainstRules, type PlannedBudget, type ProjectRules } from './policy/brief-rules.js';
export { hostedFeedUrl } from './tools/feed-source.js';
export { writeOutput } from './tools/outputs.js';
export { PROVIDER_MANIFEST } from './tools/providers.js';
export { TOOL_PROVIDERS, ANALYTICS_PROVIDERS, TOOL_CATEGORIES, TOOL_CATEGORY_IDS, isAnalyticsProvider, classifyTool, toolInSelection, type ToolProvider, type ToolProfile, type ToolCategory, type ToolSelection, type ToolCatalogMetadata } from './tools/catalog.js';
export { fieldLabel, operationSummary, reviewWrite, type ReviewField, type WriteReview } from './tools/review.js';
export { earlierEnds, scheduleChanges, unixMillis, unixSeconds, type DeliveryDates } from './schedule.js';
export { entityName, renameOnly, renamePreview } from './rename.js';
export { openReceipt, signReceipt } from './receipts.js';
export { planningViewSchema, type PlanningView } from './planning.js';
export { builtinTools } from './tools/builtin.js';
export { withProjectRouting, type AgentProject, type ProjectRouter } from './tools/projects.js';
export { SyntheticProvider, syntheticTools, syntheticSeed, syntheticStateSchema, type SyntheticCampaign, type SyntheticStateStore } from './testing/synthetic-provider.js';
export {
  createContext,
  createToolRegistry,
  selectRuntimeCatalog,
  type AdportRuntime,
  type CreateContextOptions,
  type ProviderModule,
} from './context.js';
export {
  CAMPAIGN_PROVIDERS,
  AD_GROUP_PROVIDERS,
  AD_PROVIDERS,
  fullCampaignReplacement,
  standardCampaignReplacement,
} from './tools/campaign-mappings.js';

export { gscTools, gscReportSchema, searchConsoleSite, GA4_SCOPES, GSC_SCOPES, type GscReader, type GscReportInput } from './tools/analytics.js';
export { analyticsTools, acquisitionInput, acquisitionRow, type AcquisitionAnalytics, type AnalyticsGoal, type AcquisitionQuery, type AcquisitionRow, type AcquisitionReport } from './tools/acquisition.js';
export { matomoBaseUrl, normalizeMatomoUrl } from './credentials/matomo.js';
export { POSTHOG_CLOUD_HOSTS, normalizePostHogHost, posthogHost, posthogProjectId, type PostHogRegion } from './credentials/posthog.js';
