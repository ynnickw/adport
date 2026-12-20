// Read a consented PostHog JSON export locally. Never print identifiers.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const day = 86400000;
const date = time => new Date(time).toISOString().slice(0, 10);
const categories = ['read', 'report', 'audit', 'write_preview', 'write_apply'];

export function retention(events, asOf = Date.now()) {
  const users = new Map(), weeks = new Map(), failures = new Map(), projects = new Map();
  let retries = 0, failed = 0;
  const rows = events.map(e => ({ ...e, time: Date.parse(e.timestamp) })).filter(e => e.time <= asOf).sort((a,b) => a.time - b.time);
  for (const { time, event, distinct_id: user, properties: p } of rows) {
    if (!user || !p?.project_key || !p.organization_key || p.environment !== 'production') continue;
    const project = p.project_key;
    if (event === 'adport_agent_connected') {
      projects.set(project, { ...projects.get(project), connected: time });
      continue;
    }
    if (!categories.includes(p.category) || !['mcp','api','dashboard'].includes(p.surface)) continue;
    const key = JSON.stringify([user, project, p.surface, p.category]);
    if (event === 'adport_tool_failed') { failures.set(key, time); failed++; continue; }
    if (event !== 'adport_tool_completed' || (p.category === 'report' && p.has_rows !== true)) continue;
    if (time - failures.get(key) <= 30*60000) retries++;
    failures.delete(key);
    const state = users.get(user) ?? { days: new Set(), categories: new Map() };
    users.set(user, state);
    state.days.add(date(time));
    if (!state.categories.has(p.category)) state.categories.set(p.category, new Set());
    state.categories.get(p.category).add(date(time));
    if (p.category === 'report') state.firstReport ??= time;
    const workspace = projects.get(project) ?? {};
    projects.set(project, workspace);
    workspace.active = time;
    if (p.category === 'write_preview') workspace.preview ??= time;
    if (p.category === 'write_apply' && workspace.preview < time) workspace.followed = true;
    const monday = date(time - ((new Date(time).getUTCDay() + 6) % 7)*day);
    if (!weeks.has(monday)) weeks.set(monday, new Set());
    weeks.get(monday).add(p.organization_key);
  }
  const people = [...users.values()], scopes = [...projects.values()];
  return {
    activeUsers: people.length, usersWithReport: people.filter(u => u.firstReport !== undefined).length,
    secondActiveDay: people.filter(u => u.days.size > 1).length,
    repeatUsersByCategory: Object.fromEntries(categories.map(c => [c, people.filter(u => u.categories.get(c)?.size > 1).length])),
    weeklyActiveOrganizations: Object.fromEntries([...weeks].map(([week, orgs]) => [week, orgs.size])),
    projectsWithPreview: scopes.filter(p => p.preview).length,
    projectsWithSubsequentApply: scopes.filter(p => p.followed).length,
    connectedProjectsInactiveSevenDays: scopes.filter(p => p.connected && p.connected <= asOf - 7*day && (!p.active || p.active < asOf - 7*day)).length,
    failedCalls: failed, sameCategoryRecoveryWithin30Minutes: retries,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  console.log(JSON.stringify(retention(Array.isArray(input) ? input : input.results), null, 2));
}
