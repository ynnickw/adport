type FetchCall = { url: string; init: RequestInit };
type FakeRoute = { match: (url: string, body: string, method: string) => boolean; reply: unknown; status?: number };

/** Answers with the first matching route. A function reply runs per call and may return a full Response. */
export function fakeFetch(routes: FakeRoute[]) {
  const calls: FetchCall[] = [];
  const impl = async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const body = String(init.body ?? '');
    const method = init.method ?? 'GET';
    calls.push({ url, init });
    const route = routes.find((r) => r.match(url, body, method));
    if (!route) throw new Error(`Unmatched fetch: ${method} ${url}\n${body}`);
    const { reply } = route; // Read once: paging tests count calls in a getter.
    const value: unknown = typeof reply === 'function' ? reply() : reply;
    return value instanceof Response ? value : new Response(JSON.stringify(value), { status: route.status ?? 200 });
  };
  return { impl: impl as unknown as typeof fetch, calls };
}
