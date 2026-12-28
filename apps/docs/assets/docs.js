const $ = (selector, scope = document) => scope.querySelector(selector);

const menu = $('.menu');
const sidebar = $('#site-sidebar');
const setMenu = open => {
  document.body.classList.toggle('menu-open', open);
  menu.setAttribute('aria-expanded', String(open));
};
menu.hidden = false;
menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('menu-open')) { setMenu(false); menu.focus(); }
});
const current = $('[aria-current="page"]', sidebar);
if (current && current.offsetTop > sidebar.clientHeight * 0.7) sidebar.scrollTop = current.offsetTop - sidebar.clientHeight / 3;

function copyButton(button, read) {
  const label = $('span', button);
  const before = label.textContent;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(await read()); } catch { return; }
    button.classList.add('copied');
    label.textContent = 'Copied';
    setTimeout(() => { button.classList.remove('copied'); label.textContent = before; }, 1600);
  });
}
for (const button of document.querySelectorAll('.copy')) copyButton(button, () => $('code, p', button.closest('.code, .prompt')).textContent.trimEnd());
for (const button of document.querySelectorAll('.copy-page')) copyButton(button, async () => {
  const response = await fetch(button.dataset.source);
  if (!response.ok) throw new Error(String(response.status));
  return response.text();
});

// A chosen tab, such as "Adport Cloud", is also chosen in every other set of tabs that offers it.
const tabSets = [...document.querySelectorAll('.tabs')].map(set => [...set.querySelectorAll('[role="tab"]')]);
const panelOf = tab => document.getElementById(tab.getAttribute('aria-controls'));
const showTab = tab => {
  for (const other of tab.parentElement.children) {
    const chosen = other === tab;
    other.setAttribute('aria-selected', String(chosen));
    other.tabIndex = chosen ? 0 : -1;
    if (chosen) panelOf(other).removeAttribute('hidden');
    else panelOf(other).setAttribute('hidden', 'until-found');
  }
};
const showLabel = label => { for (const tabs of tabSets) { const tab = tabs.find(item => item.textContent === label); if (tab) showTab(tab); } };
const chooseTab = tab => {
  const before = tab.getBoundingClientRect().top;
  showLabel(tab.textContent);
  scrollBy({ top: tab.getBoundingClientRect().top - before, behavior: 'instant' });
  try { localStorage.setItem('tab', tab.textContent); } catch { /* Storage can be blocked. */ }
};
for (const tabs of tabSets) {
  for (const [at, tab] of tabs.entries()) {
    tab.addEventListener('click', () => chooseTab(tab));
    tab.addEventListener('keydown', event => {
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = tabs.at(next % tabs.length);
      chooseTab(target);
      target.focus();
    });
    panelOf(tab).addEventListener('beforematch', () => showTab(tab));
  }
}
try { const saved = localStorage.getItem('tab'); if (saved) showLabel(saved); } catch { /* Storage can be blocked. */ }

// A link to a heading inside a closed tab or section opens it first.
const reveal = () => {
  let id;
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
  const target = document.getElementById(id);
  if (!target) return;
  const panel = target.closest('[role="tabpanel"]');
  const section = target.closest('details');
  if (panel) showTab(document.getElementById(panel.getAttribute('aria-labelledby')));
  if (section) section.open = true;
  if (panel || section) (target.classList.contains('tab-title') ? panel.parentElement : target).scrollIntoView();
};
addEventListener('hashchange', reveal);
reveal();

const tocLinks = new Map([...document.querySelectorAll('.toc a')].map(link => [decodeURIComponent(link.hash.slice(1)), link]));
if (tocLinks.size) {
  const headings = [...tocLinks.keys()].map(id => document.getElementById(id)).filter(Boolean);
  const mark = () => {
    const passed = headings.filter(heading => heading.getBoundingClientRect().top < 150);
    const active = scrollY + innerHeight >= document.documentElement.scrollHeight - 2 && scrollY > 0 ? headings.at(-1) : passed.at(-1);
    for (const [id, link] of tocLinks) link.toggleAttribute('data-active', id === active?.id);
  };
  addEventListener('scroll', mark, { passive: true });
  mark();
}

const search = $('.search');
const input = $('#site-search');
const panel = $('.results');
const list = $('#site-results');
const status = $('[role="status"]', panel);
let index;
let selected = -1;
search.hidden = false;

const load = () => index ??= fetch('/search.json')
  .then(response => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
  .then(entries => entries.map(entry => ({ ...entry, fields: [entry.page, entry.heading, entry.group, entry.text].map(value => value.toLowerCase()) })))
  .catch(error => { index = undefined; throw error; });

const wordsOf = text => text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);

function score(entry, words) {
  const [page, heading, group, text] = entry.fields;
  let total = 0;
  for (const word of words) {
    const starts = value => wordsOf(value).some(part => part.startsWith(word));
    let points = 0;
    if (heading ? starts(heading) : starts(page)) points = 12;
    else if (starts(page)) points = 5;
    else if (group.includes(word)) points = 3;
    if (text.includes(word)) points += 2;
    if (!points) return 0;
    total += points;
  }
  return total + (heading ? 0 : 2);
}

function excerpt(entry, words) {
  const text = entry.text;
  const at = Math.min(...words.map(word => entry.fields[3].indexOf(word)).filter(position => position >= 0));
  if (!Number.isFinite(at) || at < 60) return text.slice(0, 130) + (text.length > 130 ? '…' : '');
  const start = text.indexOf(' ', at - 45) + 1;
  return `…${text.slice(start, start + 130)}…`;
}

function highlight(element, text, words) {
  const pattern = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  for (const [position, part] of text.split(pattern).entries()) {
    if (position % 2) element.append(Object.assign(document.createElement('mark'), { textContent: part }));
    else element.append(part);
  }
  return element;
}

function close() {
  panel.hidden = true;
  selected = -1;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
}

function select(next) {
  const options = [...list.children];
  if (!options.length) return;
  selected = (next + options.length) % options.length;
  options.forEach((option, position) => option.setAttribute('aria-selected', String(position === selected)));
  options[selected].scrollIntoView({ block: 'nearest' });
  input.setAttribute('aria-activedescendant', options[selected].id);
}

async function update() {
  const query = input.value.trim();
  const words = wordsOf(query);
  if (!words.length) { list.replaceChildren(); return close(); }
  let entries;
  try { entries = await load(); } catch {
    list.replaceChildren();
    status.textContent = 'Search could not load. Check your connection and try again.';
    panel.hidden = false;
    return;
  }
  if (query !== input.value.trim()) return;
  const perPage = new Map();
  const found = entries.map(entry => ({ entry, points: score(entry, words) })).filter(result => result.points)
    .sort((a, b) => b.points - a.points)
    .filter(({ entry }) => { const count = perPage.get(entry.page) ?? 0; perPage.set(entry.page, count + 1); return count < 3; })
    .slice(0, 12);
  list.replaceChildren(...found.map(({ entry }, position) => {
    const option = Object.assign(document.createElement('li'), { id: `site-result-${position}` });
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    const link = Object.assign(document.createElement('a'), { href: entry.url, tabIndex: -1 });
    link.append(
      highlight(document.createElement('strong'), entry.heading || entry.page, words),
      Object.assign(document.createElement('small'), { textContent: entry.heading ? entry.page : entry.group }),
      highlight(document.createElement('span'), excerpt(entry, words), words),
    );
    link.addEventListener('click', () => { close(); input.blur(); });
    option.append(link);
    return option;
  }));
  status.textContent = found.length ? '' : `No results for “${query}”.`;
  panel.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (found.length) select(0);
}

input.addEventListener('focus', () => { load().catch(() => {}); if (input.value.trim()) update(); });
input.addEventListener('input', update);
input.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown') { event.preventDefault(); select(selected + 1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); select(selected - 1); }
  else if (event.key === 'Enter') { event.preventDefault(); list.children[selected]?.firstElementChild.click(); }
  else if (event.key === 'Escape') { close(); input.blur(); }
});
document.addEventListener('pointerdown', event => { if (!search.contains(event.target)) close(); });
search.addEventListener('focusout', event => { if (!search.contains(event.relatedTarget)) setTimeout(() => { if (!search.contains(document.activeElement)) close(); }, 150); });
document.addEventListener('keydown', event => {
  const typing = event.target.closest?.('input, textarea, select, [contenteditable]');
  const shortcut = (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing) || (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey));
  if (!shortcut) return;
  event.preventDefault();
  input.focus();
  input.select();
});
