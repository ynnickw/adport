import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const VERSION = '1.0';
// The agreement is made with the owner, so the owner does not sign it.
const OWNER = 'ynnickw';

/** Names everyone in a pull request who still has to sign. `people` are GitHub users; null is a commit without a linked account. */
export function missingSignatures(people, signatures) {
  const signed = new Set(signatures
    .filter(({ name, date, version }) => name?.trim() && /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') && version === VERSION)
    .map(({ github }) => github?.toLowerCase()));
  const missing = people
    .filter((user) => !user || (user.type !== 'Bot' && user.login !== OWNER && !signed.has(user.login.toLowerCase())))
    .map((user) => user?.login ?? 'a commit author without a linked GitHub account');
  return [...new Set(missing)];
}

/** The person who opened a pull request and all its commit authors. `get` reads a route below the pull request. */
export async function pullRequestPeople(get) {
  const pull = await get('');
  const people = [];
  for (let page = 1, commits; page === 1 || commits.length === 100; page++) {
    commits = await get(`/commits?per_page=100&page=${page}`);
    people.push(...commits.map(({ author }) => author));
  }
  // GitHub lists at most 250 commits of a pull request.
  if (people.length < pull.commits) throw new Error(`Only ${people.length} of ${pull.commits} commits could be checked. Split the pull request or squash its commits.`);
  return [pull.user, ...people];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY, GITHUB_TOKEN, PR_NUMBER } = process.env;
  const get = async (route) => {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}${route}`, { headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub returned ${response.status} for pull request ${PR_NUMBER}.`);
    return response.json();
  };
  const missing = missingSignatures(await pullRequestPeople(get), JSON.parse(readFileSync('.github/cla-signatures.json', 'utf8')));
  if (missing.length) throw new Error(`Missing Contributor License Agreement signature for: ${missing.join(', ')}. See CLA.md.`);
  console.log('Contributor License Agreement check passed.');
}
