"""Generate a standalone, searchable documentation site with Python 3 and Pandoc 3."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from html import escape, unescape
from subprocess import check_output
from urllib.parse import urlsplit
import json, posixpath, re

here = Path(__file__).resolve().parent
root = here.parents[1]
out = root / 'output/docs'
out.mkdir(parents=True, exist_ok=True)
repo = 'https://github.com/ynnickw/adport/blob/main/'
paths = [Path('docs/README.md'), Path('docs/self-hosting.md'), Path('docs/cloud/weekly-review.md')]
paths += sorted(p.relative_to(root) for p in (root/'docs').rglob('*.md')
                if p.parent.name in ('docs', 'providers', 'cloud'))
paths += [Path('CONTRIBUTING.md'), Path('SECURITY.md'), Path('ROADMAP.md')]
pages = {str(p): 'index.html' if p.name == 'README.md' and p.parent.name == 'docs'
         else str(p.with_suffix('.html')).replace('/', '--') for p in paths}
assert len(pages) == len(set(pages.values()))

def render(path):
    def link(match):
        key, raw = match.groups()
        url = urlsplit(unescape(raw))
        if url.scheme or url.netloc or not url.path:
            return match.group(0) if url.scheme in ('', 'https', 'http', 'mailto') else ''
        target = posixpath.normpath(posixpath.join(posixpath.dirname(path), url.path))
        href = pages.get(target, repo + target)
        return key + '="' + escape(href + ('#' + url.fragment if url.fragment else '')) + '"'
    body = check_output(['pandoc', '--from=gfm-raw_html', '--to=html5', '--wrap=none', str(root/path)], text=True)
    body = re.sub(r'(href|src)="([^"]*)"', link, body)
    title = re.search(r'<h1[^>]*>(.*?)</h1>', body)
    plain = lambda s: ' '.join(unescape(re.sub('<[^>]+>', ' ', s)).split())
    return path, plain(title[1]) if title else Path(path).stem, plain(body), body

with ThreadPoolExecutor(max_workers=4) as pool:
    docs = list(pool.map(render, pages))
index = [{'name': title, 'text': text.lower(), 'url': pages[p]} for p,title,text,_ in docs]
(out/'search.js').write_text('const guides = ' + json.dumps(index) + ';\n' + (here/'search.js').read_text())
style = (here/'style.css').read_text()
groups = {'Start here': [], 'Platforms': [], 'Cloud': [], 'Community': []}
for path, title, _, _ in docs:
    group = 'Platforms' if path.startswith('docs/providers/') else 'Cloud' if path.startswith('docs/cloud/') else 'Start here' if path.startswith('docs/') else 'Community'
    groups[group].append((path, title))
for path, title, _, body in docs:
    nav = ''
    for group, items in groups.items():
        nav += '<h2>'+group+'</h2>'
        for p, label in items:
            current = ' aria-current="page"' if p == path else ''
            nav += f'<a href="{pages[p]}"{current}>{escape(label)}</a>'
    page = f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{escape(title)} · Adport Docs</title><style>{style}</style>
<header><a href="index.html"><b>adport<span>.</span></b> Docs</a><a href="https://github.com/ynnickw/adport">GitHub ↗</a></header>
<main><aside><input aria-label="Search guides" type="search" placeholder="Search guides…"><div id="results" aria-live="polite"></div>
<details open><summary>Browse guides</summary><nav>{nav}</nav></details></aside>
<article>{body}<footer><a href="{repo+path}">View source on GitHub ↗</a></footer></article></main><script src="search.js"></script></html>"""
    (out/pages[path]).write_text(page)
print(f'Built {len(pages)} guides in {out}')
