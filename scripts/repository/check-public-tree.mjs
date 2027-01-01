import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const output = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
);
const files = output.split('\0').filter(Boolean);

const forbiddenPath = [
  { test: file => /^(apps\/cloud\/public\/review|docs\/maintainers\/connectors\/(archive|submission))\//.test(file), reason: 'marketplace review material' },
  { test: (file) => /^(output|tmp|artifacts)\//.test(file) || /(^|\/)\.data\//.test(file), reason: 'local runtime or generated data' },
  { test: (file) => /\.tgz$/.test(file), reason: 'packed npm artifact' },
  { test: (file) => /^(?:\.agents|\.claude|\.codex)\//.test(file) || ['.mcp.json', 'AGENTS.md', 'skills-lock.json'].includes(file), reason: 'personal agent configuration' },
  { test: (file) => file === 'private' || file.startsWith('private/'), reason: 'private workspace material' },
  { test: (file) => /(^|\/)\.env($|\.)/.test(file) && !/\.example$/.test(file), reason: 'environment file' },
  { test: (file) => /(^|\/)(credentials|tokens?)\.json$/i.test(file), reason: 'credential/token store' },
  { test: (file) => /\.(pem|p8|p12|key|keystore)$/i.test(file), reason: 'private key or keystore' },
  { test: (file) => /(^|\/)\.DS_Store$/.test(file), reason: 'OS metadata' },
];

const emDash = String.fromCodePoint(0x2014);
const encodedEmDash = /&(?:mdash;|#(?:0*8212|x0*2014);?)|\\(?:u(?:2014|\{0*2014\})|0{0,2}2014(?![0-9a-f]))|[%]e2%80%94/i;
const violations = [];
for (const file of files) {
  for (const rule of forbiddenPath) {
    if (rule.test(file)) violations.push(`${file} (${rule.reason})`);
  }

  let stat;
  try {
    stat = statSync(file);
  } catch {
    continue;
  }
  if (!stat.isFile()) continue;
  const bytes = readFileSync(file);
  const content = bytes.toString('utf8');
  if (!bytes.includes(0) && (content.includes(emDash) || encodedEmDash.test(content))) {
    violations.push(`${file} (em dash)`);
  }
  if (/-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----/.test(content)) {
    violations.push(`${file} (embedded private key material)`);
  }
}

if (violations.length > 0) {
  console.error('Public-tree check failed. Resolve these violations before publishing:');
  for (const violation of [...new Set(violations)].sort()) console.error(`  - ${violation}`);
  process.exit(1);
}

console.log(`Public-tree check passed (${files.length} tracked or publishable files inspected).`);
