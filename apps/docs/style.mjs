// Checks that a documentation page is easy to scan. The rules are explained in docs/maintainers/writing-docs.md.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { plainText, readTokens, render } from './markdown.mjs';

const words = text => text.split(/\s+/).filter(Boolean).length;
const MAX_SUMMARY = 35;
const MAX_PARAGRAPH = 75;
const MAX_CELL = 45;

export function styleProblems(markdown) {
  const { title, tokens } = readTokens(markdown);
  const [summary, ...rest] = tokens.filter(token => token.type !== 'space');
  const problems = [];
  if (!title) problems.push('no title');
  if (summary?.type !== 'paragraph') return [...problems, 'the first block must be a one-paragraph summary'];
  if (words(summary.text) > MAX_SUMMARY || summary.text.includes('`')) problems.push(`the summary must have at most ${MAX_SUMMARY} words and no code`);
  const { html } = render(rest, href => href);
  for (const [kind, limit, pattern] of [['paragraph', MAX_PARAGRAPH, /<p>(.*?)<\/p>/gs], ['list item', MAX_PARAGRAPH, /<li>([^<]*(?:<(?!\/?(?:li|p|ul|ol|div)\b)[^<]*)*)/g], ['table cell', MAX_CELL, /<td[^>]*>(.*?)<\/td>/gs]]) {
    for (const [, part] of html.matchAll(pattern)) {
      const text = plainText(part);
      if (words(text) > limit) problems.push(`${kind} with ${words(text)} words (limit ${limit}): "${text.slice(0, 70)}..."`);
    }
  }
  if (markdown.includes(String.fromCodePoint(0x2014))) problems.push('contains an em dash');
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = false;
  for (const file of process.argv.slice(2)) {
    let problems;
    try { problems = styleProblems(readFileSync(file, 'utf8')); } catch (error) { problems = [error.message]; }
    if (problems.length) { failed = true; console.log(`${file}\n  ${problems.join('\n  ')}`); }
  }
  if (failed) process.exit(1);
  console.log('All pages follow the writing rules.');
}
