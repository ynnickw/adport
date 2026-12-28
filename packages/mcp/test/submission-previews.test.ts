import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { expect, it, onTestFinished } from 'vitest';

const packageFile = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

it('prepares submission previews from the card that hosts receive', async () => {
  onTestFinished(() => rmSync(packageFile('.submission-previews'), { recursive: true, force: true }));
  execFileSync(process.execPath, [packageFile('scripts/render-submission-previews.mjs'), '--prepare-only']);
  const dom = new JSDOM(readFileSync(packageFile('.submission-previews/accounts-widget.html'), 'utf8'), { runScripts: 'dangerously' });
  onTestFinished(() => dom.window.close());
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data: {
    jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: {
      accounts: [{ provider: 'google', id: '1', name: 'Northwind EU', status: 'ENABLED' }], _adport: { tool: 'accounts_list', view: 'accounts' },
    } },
  } }));
  expect(dom.window.document.querySelector('main')?.textContent).toContain('Northwind EU');
});
