import { AdportError, isRecord as object, normalizePostHogHost, posthogProjectId } from '@adport/core';

type PostHogFetch = (url: string, init: {
  method: 'GET' | 'POST'; redirect: 'error'; signal: AbortSignal; headers: Record<string, string>; body?: string;
}) => Promise<Pick<Response, 'ok' | 'status' | 'text'>>;

export interface PostHogCredentials {
  /** API host: https://us.posthog.com, https://eu.posthog.com or a self-hosted base URL. */
  host: string;
  /** Personal API key (phx_…) with project:read, action:read, event_definition:read and query:read. */
  personalApiKey: string;
  /** Selected projects. Every other project ID is refused before any request. */
  projectIds: string[];
}

export interface PostHogBearerCredentials {
  host: string;
  accessToken(): Promise<string>;
  /** Projects granted at consent (`scoped_teams`). */
  projectIds: string[];
}

/** HogQL placeholder values. User input reaches the query only through these. */
export type HogQLValue = string | number | boolean | null | HogQLValue[];

export interface HogQLResult { columns: string[]; results: unknown[][] }

/**
 * PostHog private API, read-only. GET for project metadata and POST only for the
 * Query API. Every path is scoped to a project ID, error bodies are classified but
 * never echoed, and pagination never follows a `next` link to another host.
 */
export class PostHogClient {
  readonly host: string;
  readonly projectIds: ReadonlySet<string>;
  constructor(private readonly credentials: PostHogCredentials | PostHogBearerCredentials, private readonly fetchImpl: PostHogFetch = fetch) {
    this.host = normalizePostHogHost(credentials.host);
    if ('personalApiKey' in credentials && !credentials.personalApiKey.trim()) throw new AdportError('INVALID_INPUT', 'posthog: personal API key is empty');
    this.projectIds = new Set(credentials.projectIds.map(posthogProjectId));
    if (!this.projectIds.size) throw new AdportError('INVALID_INPUT', 'posthog: select at least one project ID');
  }

  /** Validates the ID and refuses projects outside the selected set before any request. */
  project(value: unknown): string {
    const id = posthogProjectId(value);
    if (!this.projectIds.has(id)) throw new AdportError('INVALID_INPUT', 'This PostHog project is not selected for this connection.');
    return id;
  }

  private async token() {
    return 'accessToken' in this.credentials ? this.credentials.accessToken() : this.credentials.personalApiKey.trim();
  }

  private async send(projectId: string, method: 'GET' | 'POST', url: string, body?: unknown, timeout = 30_000): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json', authorization: 'Bearer ' + await this.token() };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Awaited<ReturnType<PostHogFetch>>, text: string;
    try {
      response = await this.fetchImpl(url, { method, redirect: 'error', signal: AbortSignal.timeout(timeout), headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      text = await response.text();
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'PostHog could not be reached (network error, redirect or timeout). Check POSTHOG_HOST.');
    }
    let data: unknown;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    if (!response.ok) throw classify(response.status, data, projectId);
    if (data === undefined) throw new AdportError('PROVIDER_ERROR', 'PostHog returned a non-JSON response. Check that POSTHOG_HOST is the API host, not an ingestion host or proxy.');
    return data;
  }

  /** Reads each selected project and fails if one of them is not readable. The credentials may see more projects; Adport never lists or reads them. */
  async projects(): Promise<Record<string, unknown>[]> {
    return Promise.all([...this.projectIds].map(id => this.projectSettings(id)));
  }

  async projectSettings(projectId: string): Promise<Record<string, unknown>> {
    const id = this.project(projectId);
    const data = await this.send(id, 'GET', `${this.host}/api/projects/${id}/`);
    if (!object(data) || String(data.id) !== id) throw new AdportError('PROVIDER_ERROR', 'PostHog returned settings for a different project.');
    return data;
  }

  /** Reads a project-scoped list, following `next` links up to `max` rows. */
  async list(projectId: string, resource: 'actions' | 'event_definitions', params: Record<string, string> = {}, max = 5000): Promise<Record<string, unknown>[]> {
    const id = this.project(projectId);
    const first = new URL(`${this.host}/api/projects/${id}/${resource}/`);
    for (const [key, value] of Object.entries(params)) first.searchParams.set(key, value);
    const rows: Record<string, unknown>[] = [];
    for (let url: URL | undefined = first; url && rows.length < max;) {
      const page = await this.send(id, 'GET', url.href);
      if (!object(page) || !Array.isArray(page.results) || !page.results.every(object)) throw new AdportError('PROVIDER_ERROR', 'Unexpected PostHog list shape.');
      rows.push(...page.results);
      if (page.next == null) break;
      let link: URL | undefined;
      try { link = typeof page.next === 'string' ? new URL(page.next, first) : undefined; } catch { link = undefined; }
      // Only the query string is taken from `next`: the request stays on the configured host, project and resource.
      if (!link || !link.pathname.endsWith(`/api/projects/${id}/${resource}/`))
        throw new AdportError('PROVIDER_ERROR', 'PostHog returned an unexpected pagination link.');
      url = new URL(first.href);
      url.search = link.search;
    }
    return rows.slice(0, max);
  }

  /** Runs one HogQL query in the selected project. User input is passed only as placeholder values. */
  async query(projectId: string, query: string, values: Record<string, HogQLValue>, name: string): Promise<HogQLResult> {
    const id = this.project(projectId);
    const data = await this.send(id, 'POST', `${this.host}/api/projects/${id}/query/`,
      { query: { kind: 'HogQLQuery', query, values }, name }, 120_000);
    if (!object(data) || !Array.isArray(data.results) || !Array.isArray(data.columns) || !data.results.every(Array.isArray)
      || !data.columns.every(c => typeof c === 'string')) throw new AdportError('PROVIDER_ERROR', 'Unexpected PostHog query response shape.');
    return { columns: data.columns, results: data.results as unknown[][] };
  }
}

function classify(status: number, body: unknown, projectId: string): AdportError {
  const code = object(body) && typeof body.code === 'string' ? body.code : undefined;
  // PostHog answers some unauthenticated requests with 403 and an authentication code.
  if (status === 401 || code === 'not_authenticated' || code === 'authentication_failed') return new AdportError('NOT_CONNECTED', 'PostHog rejected the credentials. Reconnect PostHog to renew access.', { status });
  if (status === 403) return new AdportError('PROVIDER_ERROR', `PostHog denied access to project ${projectId}: the key lacks a required read scope or access to this project.`, { status, reason: 'access_denied' });
  if (status === 404) return new AdportError('PROVIDER_ERROR', `PostHog has no project ${projectId} for these credentials.`, { status, reason: 'not_found' });
  if (status === 429) return new AdportError('PROVIDER_ERROR', code === 'api_queries_budget_exceeded'
    ? 'PostHog’s hourly query budget for these credentials is spent. Retry after the reset.' : 'PostHog rate-limited the request. Retry later.', { status, reason: 'rate_limited' });
  if (status === 400) return new AdportError('PROVIDER_ERROR', 'PostHog rejected the query.', { status, reason: 'query', ...(code ? { code } : {}) });
  return new AdportError('PROVIDER_ERROR', `PostHog read failed (HTTP ${status}).`, { status });
}
