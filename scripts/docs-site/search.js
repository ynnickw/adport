const search = document.querySelector('input');
const results = document.getElementById('results');
const menu = document.querySelector('details');
if (matchMedia('(max-width: 760px)').matches) menu.open = false;
search.addEventListener('input', () => {
  const query = search.value.toLowerCase().trim();
  results.replaceChildren();
  menu.hidden = Boolean(query);
  if (!query) return;
  const matches = guides.filter(g => query.split(/\s+/).every(word => g.text.includes(word)));
  matches.sort((a,b) => Number(b.name.toLowerCase().includes(query)) - Number(a.name.toLowerCase().includes(query)));
  if (!matches.length) results.textContent = 'No matching guides';
  for (const guide of matches) {
    const link = document.createElement('a');
    link.href = guide.url;
    link.textContent = guide.name;
    results.append(link);
  }
});
document.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
