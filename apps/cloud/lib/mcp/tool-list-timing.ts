type Step = 'setup' | 'build' | 'send';

/** Claude Code gives up on a tool list after 30 seconds, so a hanging one must show up in the logs before that. */
const SLOW_MS = 10_000;
let usedInstance = false;

/**
 * Logs how long one tools/list request took and how large its answer was. The log has no account, project or tool names.
 * setup: sign-in, catalog and project. build: creating the answer. send: until the last byte was taken.
 */
export function timeToolList(request: Request, startedAt: number) {
  const path = new URL(request.url).pathname.endsWith('/claude') ? '/mcp/claude' : '/mcp';
  const firstOnInstance = !usedInstance;
  usedInstance = true;
  const took: Partial<Record<Step, number>> = {};
  let step: Step = 'setup', stepStartedAt = startedAt, bytes = 0, finished = false, status: number | undefined;
  const endStep = () => { const now = Date.now(); took[step] = now - stepStartedAt; stepStartedAt = now; };
  const line = (event: string) => JSON.stringify({ event, path, firstOnInstance, step, status, totalMs: Date.now() - startedAt, setupMs: took.setup, buildMs: took.build, sendMs: took.send, bytes });
  const slow = setTimeout(() => console.warn(line('mcp_tool_list_slow')), Math.max(0, startedAt + SLOW_MS - Date.now()));
  const finish = (outcome: 'sent' | 'cancelled' | 'failed') => {
    if (finished) return;
    finished = true;
    clearTimeout(slow);
    endStep();
    console.info(line(`mcp_tool_list_${outcome}`));
  };
  return {
    build() { endStep(); step = 'build'; },
    failed() { finish('failed'); },
    send(response: Response): Response {
      endStep();
      step = 'send';
      status = response.status;
      if (!response.body) { finish('sent'); return response; }
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) { finish('sent'); controller.close(); return; }
            bytes += chunk.value.byteLength;
            controller.enqueue(chunk.value);
          } catch (error) { finish('failed'); throw error; }
        },
        cancel(reason) {
          finish('cancelled');
          // Cancelling a cloned body can wait for its other reader, so never await it.
          void reader.cancel(reason).catch(() => {});
        },
      // Without a buffer, the last read happens only after the client took everything before it.
      }, { highWaterMark: 0 });
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
  };
}
