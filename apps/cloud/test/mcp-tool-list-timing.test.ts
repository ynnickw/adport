import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeToolList } from '@/lib/mcp/tool-list-timing';

const request = (path = '/mcp') => new Request(`https://adport.test${path}?secret=private-value`, { method: 'POST', headers: { authorization: 'Bearer private-value' }, body: '{}' });
const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(call => JSON.parse(call[0] as string));
let info: ReturnType<typeof vi.spyOn>, warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('tool list timing', () => {
  it('logs each step and the size once the client took everything, and leaves the answer unchanged', async () => {
    const timing = timeToolList(request('/mcp/claude'), Date.now());
    await vi.advanceTimersByTimeAsync(200);
    timing.build();
    await vi.advanceTimersByTimeAsync(300);
    const text = JSON.stringify({ result: { tools: [{ description: 'private-value ü' }] } });
    const response = timing.send(new Response(text, { status: 200, headers: { 'content-type': 'application/json', 'x-kept': 'yes' } }));
    const reader = response.body!.getReader(), first = await reader.read();
    expect(info).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect((await reader.read()).done).toBe(true);
    expect(new TextDecoder().decode(first.value)).toBe(text);
    expect([response.status, response.headers.get('content-type'), response.headers.get('x-kept')]).toEqual([200, 'application/json', 'yes']);
    expect(lines(info)).toEqual([expect.objectContaining({ event: 'mcp_tool_list_sent', path: '/mcp/claude', status: 200, totalMs: 900, setupMs: 200, buildMs: 300, sendMs: 400, bytes: new TextEncoder().encode(text).byteLength })]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).not.toHaveBeenCalled();
    expect(JSON.stringify(info.mock.calls)).not.toContain('private-value');
  });

  it('shows where a list hangs before the client gives up', async () => {
    const timing = timeToolList(request(), Date.now());
    timing.build();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(lines(warn)).toEqual([expect.objectContaining({ event: 'mcp_tool_list_slow', path: '/mcp', step: 'build', totalMs: 10_000, bytes: 0 })]);
    await vi.advanceTimersByTimeAsync(5_000);
    await timing.send(new Response('done')).text();
    expect(lines(info)).toEqual([expect.objectContaining({ event: 'mcp_tool_list_sent', totalMs: 15_000, buildMs: 15_000 })]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('tells a client that left from a list that was sent', async () => {
    const cancelled = vi.fn();
    const timing = timeToolList(request(), Date.now());
    timing.build();
    const source = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(10)); }, cancel: cancelled });
    const reader = timing.send(new Response(source)).body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(lines(info)).toEqual([expect.objectContaining({ event: 'mcp_tool_list_cancelled', step: 'send', bytes: 10 })]);
  });

  it('logs a failure once, also when it happens while sending', async () => {
    const setup = timeToolList(request(), Date.now());
    setup.failed(); setup.failed();
    const timing = timeToolList(request(), Date.now());
    timing.build();
    await expect(timing.send(new Response(new ReadableStream({ pull() { throw new Error('private-value'); } }))).text()).rejects.toThrow();
    expect(lines(info).map(line => [line.event, line.step])).toEqual([['mcp_tool_list_failed', 'setup'], ['mcp_tool_list_failed', 'send']]);
    expect(JSON.stringify(info.mock.calls)).not.toContain('private-value');
  });
});
