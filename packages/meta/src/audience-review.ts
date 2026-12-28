import { AdportError, asRecord as object, type ReviewField } from '@adport/core';
import { canWorkLater, text, type MetaGraphClient, type Row } from './client.js';

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const readable = (value: string): string => { const words = value.replaceAll('_', ' ').toLowerCase(); return words.charAt(0).toUpperCase() + words.slice(1); };

export const DETAILED = ['interests', 'behaviors', 'life_events', 'family_statuses', 'relationship_statuses', 'industries', 'income', 'education_statuses', 'education_schools', 'education_majors', 'college_years', 'work_employers', 'work_positions'];
const PLACES = ['regions', 'cities', 'zips', 'geo_markets', 'neighborhoods', 'subcities', 'metro_areas', 'electoral_districts'];
const PLATFORMS: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', messenger: 'Messenger', audience_network: 'Audience Network', threads: 'Threads', whatsapp: 'WhatsApp' };
const USUAL_LOCATIONS = ['frequently_in', 'home', 'recent'];
const idOf = (item: unknown) => text(object(item).key) || text(object(item).id) || text(item);

const isAudiences = (key: string) => key.endsWith('custom_audiences');

/** The places in an audience that hold interests and other conditions. */
const specsOf = (audience: Row): Row[] => [...list(audience.flexible_spec), audience, audience.exclusions].map(object);
const detailedOf = (audience: Row): Array<{ type: string; id: string }> => specsOf(audience).flatMap(spec => DETAILED.flatMap(type => list(spec[type]).map(item => ({ type, id: idOf(item) }))));

export function unavailableNotice({ unavailable }: AudienceNames, targeting: Row): string[] {
  const gone = new Set(detailedOf(targeting).flatMap(({ type, id }) => unavailable.get(`${type}:${id}`) ?? []));
  return gone.size ? [`Meta no longer offers ${[...gone].join(', ')} for targeting. Look for a replacement with meta_search_targeting.`] : [];
}

/** What Meta calls the IDs in an audience. An ID that is missing here is shown as an ID. */
interface AudienceNames { names: Map<string, string>; unavailable: Map<string, string> }

/**
 * Looks IDs up at Meta, so an approval never relies on names an assistant supplied. Checked live on 2026-12-23: targetingvalidation,
 * adgeolocationmeta and adlocale. A name that Meta does not have or refuses to give never stops a change. Applying compares the names with
 * the approved ones, so a lookup that can work again on the next try must not turn them into IDs.
 */
export async function audienceNames(client: MetaGraphClient, account: string, audiences: readonly Row[]): Promise<AudienceNames> {
  const names = new Map<string, string>(), unavailable = new Map<string, string>();
  const all = (read: (audience: Row) => unknown[]) => [...new Set(audiences.flatMap(audience => read(audience).map(idOf)).filter(Boolean))];
  const detailed = [...new Map(audiences.flatMap(detailedOf).map(item => [`${item.type}:${item.id}`, item] as const)).values()].filter(item => item.id);
  const geo = PLACES.flatMap(place => { const ids = all(audience => [audience.geo_locations, audience.excluded_geo_locations].flatMap(where => list(object(where)[place]))); return ids.length ? [[place, ids] as const] : []; });
  const groups = all(audience => specsOf(audience).flatMap(spec => Object.keys(spec).filter(isAudiences).flatMap(key => list(spec[key])))).filter(id => /^\d+$/.test(id)).slice(0, 10);
  const lookups: Array<() => Promise<void>> = [];
  if (detailed.length) lookups.push(async () => {
    const { data } = await client.get<{ data?: Row[] }>(`act_${account}/targetingvalidation`, { targeting_list: JSON.stringify(detailed) });
    for (const row of list(data).map(object)) {
      if (row.valid === false) unavailable.set(`${text(row.type)}:${text(row.id)}`, text(row.name) || text(row.id));
      if (text(row.name)) names.set(`${text(row.type)}:${text(row.id)}`, text(row.name).trim());
    }
  });
  if (geo.length) lookups.push(async () => {
    const { data } = await client.get<{ data?: Row }>('search', { type: 'adgeolocationmeta', ...Object.fromEntries(geo.map(([place, ids]) => [place, JSON.stringify(ids)])) });
    for (const [place] of geo) for (const [id, row] of Object.entries(object(object(data)[place]))) {
      const found = object(row), parts = [text(found.name), place === 'cities' && text(found.region) !== text(found.name) ? text(found.region) : '', text(found.country_name)];
      if (parts[0]) names.set(`${place}:${id}`, parts.filter(Boolean).join(', '));
    }
  });
  if (all(audience => list(audience.locales)).length) lookups.push(async () => {
    for (const row of await client.getPaged<Row>('search', { type: 'adlocale', limit: '200' }, 500)) names.set(`locales:${text(row.key)}`, text(row.name));
  });
  for (const id of groups) lookups.push(async () => {
    const row = await client.get<Row>(id, { fields: 'id,name' });
    if (text(row.name)) names.set(`audience:${id}`, text(row.name));
  });
  const results = await Promise.allSettled(lookups.map(run => run()));
  if (results.some(result => result.status === 'rejected' && canWorkLater(result.reason))) throw new AdportError('PROVIDER_ERROR', 'Meta did not answer when Adport asked for the names in this audience. Nothing was changed. Try again in a few minutes.');
  return { names, unavailable };
}

/** A targeting object in words, one row per question a person asks. Settings without words of their own are listed as they are, never left out. */
export function describeAudience(targeting: Row, { names }: AudienceNames): ReviewField[] {
  const { geo_locations, excluded_geo_locations, age_min, age_max, age_range, genders, locales, flexible_spec, exclusions, custom_audiences, excluded_custom_audiences,
    publisher_platforms, device_platforms, user_os, user_device, targeting_automation, ...rest } = targeting;
  const fields: ReviewField[] = [], add = (label: string, after: string) => { if (after) fields.push({ label, after }); };
  const named = (kind: string, item: unknown) => names.get(`${kind}:${idOf(item)}`) ?? (text(object(item).name) ? `${text(object(item).name)} (${idOf(item)})` : `ID ${idOf(item)}`);
  const conditions = (value: unknown) => {
    const spec = object(value), detailed = DETAILED.flatMap(type => list(spec[type]).map(item => named(type, item)));
    const others = Object.entries(spec).filter(([key]) => !DETAILED.includes(key)).flatMap(([key, given]) => {
      const kind = isAudiences(key) ? 'audience' : key, items = (Array.isArray(given) ? given : [given]).map(item => idOf(item) ? named(kind, item) : JSON.stringify(item));
      return items.length ? [`${readable(key)}: ${items.join(' or ')}`] : [];
    });
    return [...detailed, ...others].join(' or ');
  };

  add('Locations', places(geo_locations, named) || 'Not limited');
  add('Excluded locations', places(excluded_geo_locations, named));
  const youngest = Number(age_min ?? 18), oldest = Number(age_max ?? 65), suggested = list(age_range).map(Number);
  add('Age', ages(youngest, oldest));
  if (suggested.length === 2 && (suggested[0] !== youngest || suggested[1] !== oldest)) add('Suggested age', ages(suggested[0]!, suggested[1]!));
  const chosen = new Set(list(genders).map(Number));
  add('Gender', chosen.size === 1 && chosen.has(1) ? 'Men' : chosen.size === 1 && chosen.has(2) ? 'Women' : 'All');
  add('Languages', list(locales).map(item => named('locales', item)).join(', '));
  const own = Object.fromEntries(DETAILED.filter(type => rest[type] !== undefined).map(type => [type, rest[type]]));
  add('Interests and behaviors', [...list(flexible_spec), own].map(conditions).filter(Boolean).join('; and also '));
  add('Excluded interests and behaviors', conditions(exclusions));
  add('Custom audiences', list(custom_audiences).map(item => named('audience', item)).join(' or '));
  add('Excluded audiences', list(excluded_custom_audiences).map(item => named('audience', item)).join(', '));
  const positions = (platform: string) => list(rest[`${platform}_positions`]).map(item => readable(text(item)).toLowerCase()).join(', ');
  add('Placements', list(publisher_platforms).map(item => { const platform = text(item), where = positions(platform); return `${PLATFORMS[platform] ?? readable(platform)}${where ? ` (${where})` : ''}`; }).join(', ') || 'Chosen by Meta');
  add('Devices', [...list(device_platforms).map(item => readable(text(item))), ...list(user_os).map(text), ...list(user_device).map(text)].join(', '));
  const { advantage_audience, ...automation } = object(targeting_automation);
  add('Advantage+ audience', advantage_audience === undefined ? 'Meta decides' : Number(advantage_audience) ? 'On' : 'Off');

  const other: Row = { ...rest, ...automation };
  for (const type of DETAILED) delete other[type];
  for (const platform of list(publisher_platforms)) delete other[`${text(platform)}_positions`];
  const types = list(object(geo_locations).location_types).map(text);
  if (types.some(type => !USUAL_LOCATIONS.includes(type)) || types.length && !types.includes('home')) other.location_types = types;
  for (const [key, value] of Object.entries(other)) if (value !== undefined) add(readable(key), typeof value === 'string' ? readable(value) : Array.isArray(value) && value.every(item => typeof item !== 'object') ? value.join(', ') : JSON.stringify(value));
  return fields;
}

/** Only what differs, with the old value next to the new one. */
export function compareAudiences(before: ReviewField[], after: ReviewField[]): ReviewField[] {
  const labels = [...new Set([...after, ...before].map(field => field.label))], value = (fields: ReviewField[], label: string) => fields.find(field => field.label === label)?.after ?? 'None';
  return labels.map(label => ({ label, before: value(before, label), after: value(after, label) })).filter(field => field.before !== field.after);
}

const ages = (from: number, to: number) => to >= 65 ? `${from} and older` : `${from} to ${to}`;
const country = (code: string) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code; } catch { return code; } };

function places(value: unknown, named: (kind: string, item: unknown) => string): string {
  const { countries, location_types: _shownWhenUnusual, ...rest } = object(value);
  const radius = (item: Row) => item.radius === undefined ? '' : ` (${text(item.radius)} ${text(item.distance_unit) || 'mile'} radius)`;
  return [...list(countries).map(code => country(text(code))), ...Object.entries(rest).flatMap(([kind, items]) => (Array.isArray(items) ? items : [items]).map(item => {
    const where = object(item);
    if (PLACES.includes(kind)) return `${named(kind, item)}${radius(where)}`;
    if (kind === 'custom_locations' && where.latitude !== undefined) return `${text(where.address_string) || text(where.name) || `${text(where.latitude)}, ${text(where.longitude)}`}${radius(where)}`;
    return `${readable(kind)}: ${typeof item === 'object' ? text(where.name) || JSON.stringify(item) : text(item)}`;
  }))].join(', ');
}
