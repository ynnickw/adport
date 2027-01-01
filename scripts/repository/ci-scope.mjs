import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function docsOnly(files) {
  return files.length > 0 && files.every(file =>
    /^(?:README|CONTRIBUTING|\.github\/(?:CODE_OF_CONDUCT|SUPPORT))\.md$/.test(file)
    || /^docs\/.+\.md$/.test(file));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Compare the PR merge commit to its base. Include both paths of renames.
  const files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD', '--'],
    { encoding: 'utf8' }).split('\0').filter(Boolean);
  console.log('docs_only=' + docsOnly(files));
}
