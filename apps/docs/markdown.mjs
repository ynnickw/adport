import { posix } from 'node:path';
import { Marked } from 'marked';
import { icon } from './icons.mjs';

export const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
export const plainText = html => html.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]).replace(/\s+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim();

// Same rule as GitHub, so anchors written for the repository also work here.
function slugger() {
  const seen = new Map();
  return text => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}-${count}` : base;
  };
}

const lexer = new Marked({ gfm: true });
const headingText = token => plainText(lexer.parseInline(token.text));

/** Splits a file into its title and body. */
export function readTokens(markdown) {
  const tokens = lexer.lexer(markdown);
  const id = slugger();
  for (const token of tokens) if (token.type === 'heading') token.id = id(headingText(token));
  const title = tokens.find(token => token.type === 'heading' && token.depth === 1);
  return { title: title && headingText(title), rootId: title?.id, tokens: tokens.filter(token => token !== title) };
}

const blocks = new Set(['tabs', 'accordion', 'cards']);
const directive = token => token.type === 'html' && token.raw.trim().match(/^<!--\s*(\/?)([a-z]+)\s*-->$/);

/** Groups the tokens between `<!-- tabs -->` and `<!-- /tabs -->` (also `accordion` and `cards`) into one block. */
function group(tokens, name) {
  const result = [];
  while (tokens.length) {
    const token = tokens.shift();
    const match = directive(token);
    if (!match || !blocks.has(match[2])) { result.push(token); continue; }
    if (match[1]) {
      if (match[2] !== name) throw new Error(`Unexpected <!-- /${match[2]} -->`);
      return result;
    }
    result.push({ type: 'block', name: match[2], tokens: group(tokens, match[2]) });
  }
  if (name) throw new Error(`Missing <!-- /${name} -->`);
  return result;
}

/** Splits the content of a block at its headings. */
function sections({ name, tokens }) {
  const content = tokens.filter(token => token.type !== 'space');
  const [first] = content;
  if (first?.type !== 'heading') throw new Error(`<!-- ${name} --> must start with a heading`);
  const parts = [];
  for (const token of content) {
    if (token.type === 'heading' && token.depth === first.depth) parts.push({ heading: token, tokens: [] });
    else parts.at(-1).tokens.push(token);
  }
  return parts;
}

const callouts = { note: ['info', 'Note'], tip: ['lightbulb', 'Tip'], important: ['info', 'Important'], warning: ['warning', 'Warning'], caution: ['warning', 'Caution'] };
const languages = { sh: 'Terminal', bash: 'Terminal', json: 'JSON', jsonl: 'JSON Lines', yaml: 'YAML', ts: 'TypeScript', js: 'JavaScript', sql: 'SQL' };
const rules = {
  sh: /(?<comment>(?:^|\s)#.*$)|(?<string>'[^']*'|"[^"]*")|(?<flag>\s--?[a-z][\w-]*)|(?<name>^\s*(?:\$ )?[a-z][\w./-]*)|(?<value><[^>\n]+>|\$\{?[A-Z_]+\}?)/gm,
  json: /(?<name>"[^"\n]*"(?=\s*:))|(?<string>"[^"\n]*")|(?<value>\b(?:true|false|null|-?\d[\d.]*)\b)/g,
  yaml: /(?<comment>#.*$)|(?<name>^\s*-?\s*[\w-]+(?=:))|(?<string>'[^']*'|"[^"]*")|(?<value>\b(?:true|false|null|\d[\d.]*)\b)/gm,
};
rules.bash = rules.sh;

function highlight(text, lang) {
  if (!rules[lang]) return escapeHtml(text);
  let html = '';
  let end = 0;
  for (const match of text.matchAll(rules[lang])) {
    const [kind] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    html += `${escapeHtml(text.slice(end, match.index))}<span class="t-${kind}">${escapeHtml(match[0])}</span>`;
    end = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(end));
}

export const copyButton = subject => `<button type="button" class="copy" hidden aria-label="Copy ${subject}">${icon('copy')}<span>Copy</span></button>`;
/** Text to send to an assistant. */
export const promptBlock = text => `<div class="prompt">${icon('chat-circle-text')}<p>${escapeHtml(text)}</p>${copyButton('prompt')}</div>\n`;

export function render(tokens, resolveLink) {
  const headings = [];
  let steps = false;
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens: inline, depth, id }) {
        const html = this.parser.parseInline(inline);
        if (!id) return `<h${depth}>${html}</h${depth}>\n`;
        headings.push({ id, depth, text: plainText(html) });
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${html}</a></h${depth}>\n`;
      },
      link({ href, title, tokens: inline }) {
        const text = this.parser.parseInline(inline);
        const target = resolveLink(href);
        if (!target) return text;
        return `<a href="${escapeHtml(target)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${text}</a>`;
      },
      image({ text }) { return escapeHtml(text); },
      code({ text, lang: info = '' }) {
        const lang = info.split(/\s/)[0];
        if (lang === 'prompt') return promptBlock(text);
        const title = languages[lang] ?? '';
        return `<div class="code"><div class="code-head">${title ? `<span>${title}</span>` : ''}${copyButton('code')}</div><pre tabindex="0"><code${lang ? ` data-language="${escapeHtml(lang)}"` : ''}>${highlight(text, lang)}\n</code></pre></div>\n`;
      },
      list({ ordered, start, items }) {
        const className = steps && ordered ? ' class="steps"' : '';
        steps = false;
        const tag = ordered ? 'ol' : 'ul';
        return `<${tag}${className}${ordered && start !== 1 ? ` start="${start}"` : ''}>\n${items.map(item => this.listitem(item)).join('')}</${tag}>\n`;
      },
      blockquote({ tokens: quoted, text }) {
        const kind = text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
        if (!kind) return `<blockquote>\n${this.parser.parse(quoted)}</blockquote>\n`;
        const name = kind[1].toLowerCase();
        const [symbol, label] = callouts[name];
        return `<aside class="callout ${name}" aria-label="${label}">${icon(symbol)}<div>${this.parser.parse(lexer.lexer(text.slice(kind[0].length)))}</div></aside>\n`;
      },
      // Raw HTML is never passed through. Placeholders such as <id> stay readable.
      html({ text }) { return /^\s*<!--/.test(text) ? '' : escapeHtml(text); },
    },
  });
  const inline = token => plainText(marked.parseInline(token.text));

  // Headings inside tabs and accordions stay out of "On this page": the block already lists them.
  const quiet = run => { const count = headings.length; const html = run(); headings.length = count; return html; };
  const views = {
    tabs(block) {
      const parts = sections(block);
      const buttons = parts.map(({ heading }, at) => `<button type="button" role="tab" id="tab-${heading.id}" aria-controls="panel-${heading.id}" aria-selected="${!at}"${at ? ' tabindex="-1"' : ''}>${escapeHtml(inline(heading))}</button>`).join('');
      const panels = parts.map(({ heading, tokens: body }, at) => `<div role="tabpanel" id="panel-${heading.id}" aria-labelledby="tab-${heading.id}"${at ? ' hidden="until-found"' : ''}>\n<h${heading.depth} id="${heading.id}" class="tab-title">${escapeHtml(inline(heading))}</h${heading.depth}>\n${quiet(() => walk(body))}</div>`).join('\n');
      return `<div class="tabs"><div role="tablist">${buttons}</div>\n${panels}</div>\n`;
    },
    accordion(block) {
      return `<div class="accordion">${sections(block).map(({ heading, tokens: body }) => `<details><summary><h${heading.depth} id="${heading.id}">${marked.parseInline(heading.text)}</h${heading.depth}>${icon('caret-right')}</summary><div>${quiet(() => walk(body))}</div></details>`).join('\n')}</div>\n`;
    },
    cards({ tokens: content }) {
      const items = content.filter(token => token.type === 'list').flatMap(list => list.items);
      return `<ul class="cards">${items.map(item => {
        const [, label, href, text] = item.text.match(/^\[([^\]]+)\]\(([^)]+)\)(?::\s*(.*))?$/s) ?? [];
        if (!href) throw new Error(`A card must look like "[Title](link): text": ${item.text}`);
        return linkCard({ href: resolveLink(href), label, text });
      }).join('')}</ul>\n`;
    },
  };
  const walk = list => {
    let html = '';
    for (const token of group([...list])) {
      if (token.type === 'block') { html += views[token.name](token); continue; }
      steps = token.type === 'list' && token.ordered;
      html += marked.parser([token]);
      steps = false;
    }
    return html;
  };
  const html = walk(tokens).replace(/<table>/g, '<div class="table" tabindex="0"><table>').replace(/<\/table>/g, '</table></div>');
  return { html, headings };
}

export const linkCard = ({ href, label, text, symbol = '' }) => `<li><a href="${escapeHtml(href)}">${symbol}<span><strong>${escapeHtml(label)}</strong>${text ? `<span>${escapeHtml(text)}</span>` : ''}</span></a></li>`;

/** The Markdown a reader copies: without layout comments, and with links that work outside the repository. */
export function plainMarkdown(markdown, resolveLink, origin) {
  return markdown.replace(/^<!--\s*\/?(?:tabs|accordion|cards)\s*-->\n+/gm, '').split(/(^```[\s\S]*?^```$)/m).map((part, at) => at % 2 ? part : part.replace(/\]\(([^)\s]+)\)/g, (link, href) => {
    const target = resolveLink(href);
    return target ? `](${target.startsWith('/') ? origin : ''}${target})` : link;
  })).join('');
}

/** Resolves a link in `source` to a page of the site, or to the file on GitHub when it is not published. */
export function linkResolver({ source, pages, aliases, repository }) {
  return href => {
    if (/^(https?:|mailto:)/i.test(href)) return href;
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return null;
    const [path, anchor = ''] = href.split('#');
    const file = path ? posix.normalize(posix.join(posix.dirname(source), decodeURIComponent(path))) : source;
    if (aliases[`${file}#${anchor}`]) return aliases[`${file}#${anchor}`];
    const page = pages.find(item => item.source === file);
    if (!page) return aliases[file] ?? `${repository}/blob/main/${file}${anchor ? `#${anchor}` : ''}`;
    if (!anchor || anchor === page.rootId) return `/${page.slug}`;
    if (!page.tokens.some(token => token.id === anchor)) throw new Error(`${source}: no heading for ${href}`);
    return `/${page.slug}#${anchor}`;
  };
}
