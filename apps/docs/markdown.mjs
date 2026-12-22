import { posix } from 'node:path';
import { Marked } from 'marked';
import { icon } from './icons.mjs';

export const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
export const plainText = html => html.replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]).replace(/\s+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim();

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

/** Splits a file into its title and body. `split` lists the H2 sections published on their own; `section` selects one of them. */
export function readTokens(markdown, { section, split = [] } = {}) {
  const tokens = lexer.lexer(markdown);
  const id = slugger();
  for (const token of tokens) if (token.type === 'heading') token.id = id(headingText(token));
  let title;
  let current;
  const kept = [];
  for (const token of tokens) {
    if (token.type === 'heading' && token.depth === 1 && !title) { title = token; continue; }
    if (token.type === 'heading' && token.depth <= 2) current = headingText(token);
    if (section ? current === section : !split.includes(current)) kept.push(token);
  }
  if (!section) return { title: title && headingText(title), rootId: title?.id, tokens: kept };
  const [head, ...body] = kept;
  if (!head) throw new Error(`Section not found: ${section}`);
  return { title: section, rootId: head.id, tokens: body.map(token => token.type === 'heading' ? { ...token, depth: token.depth - 1 } : token) };
}

export function render(tokens, resolveLink) {
  const headings = [];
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
      code({ text, lang }) {
        return `<div class="code"><pre tabindex="0"><code${lang ? ` data-language="${escapeHtml(lang.split(/\s/)[0])}"` : ''}>${escapeHtml(text)}\n</code></pre><button type="button" class="copy" hidden aria-label="Copy code">${icon('copy')}</button></div>\n`;
      },
      // Raw HTML is never passed through. Placeholders such as <id> stay readable.
      html({ text }) { return /^\s*<!--/.test(text) ? '' : escapeHtml(text); },
    },
  });
  const html = marked.parser(tokens).replace(/<table>/g, '<div class="table" tabindex="0"><table>').replace(/<\/table>/g, '</table></div>');
  return { html, headings };
}

/** Resolves a link in `source` to a page of the site, or to the file on GitHub when it is not published. */
export function linkResolver({ source, pages, aliases, repository }) {
  return href => {
    if (/^(https?:|mailto:)/i.test(href)) return href;
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return null;
    const [path, anchor = ''] = href.split('#');
    const file = path ? posix.normalize(posix.join(posix.dirname(source), decodeURIComponent(path))) : source;
    if (aliases[`${file}#${anchor}`]) return aliases[`${file}#${anchor}`];
    const candidates = pages.filter(page => page.source === file);
    if (!candidates.length) {
      if (aliases[file]) return aliases[file];
      return `${repository}/blob/main/${file}${anchor ? `#${anchor}` : ''}`;
    }
    const main = candidates.find(page => !page.section) ?? candidates[0];
    if (!anchor) return `/${main.slug}`;
    const root = candidates.find(page => page.rootId === anchor);
    if (root) return `/${root.slug}`;
    const owner = candidates.find(page => page.tokens.some(token => token.id === anchor));
    if (!owner) throw new Error(`${source}: no heading for ${href}`);
    return `/${owner.slug}#${anchor}`;
  };
}
