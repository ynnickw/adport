import { AdportError, providerFailure, reviewWrite, type ReviewField, type WriteOperation, type WritePreview, type WriteReview } from '@adport/core';
import { z } from 'zod';
import type { LinkedInAdsClient } from './client.js';
import { targetingSchema } from './schemas.js';

export type Targeting = z.infer<typeof targetingSchema>;
type Facets = Targeting['include']['and'][number]['or'];
const LABELS: Record<string, string> = {
  profileLocations: 'Permanent locations', audienceMatchingSegments: 'Audiences', dynamicSegments: 'Retargeting audiences', staffCountRanges: 'Company sizes',
  employers: 'Companies', titles: 'Job titles', ageRanges: 'Ages', growthRate: 'Company growth rate (%)', interfaceLocales: 'Languages',
};
const last = (urn: string) => /^urn:li:[A-Za-z]+:(.+)$/.exec(urn)?.[1] ?? urn;
const facetLabel = (facet: string) => { const key = last(facet), text = LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
// The finder names these kinds. LinkedIn takes at most 100 of them in one request.
const NAMED = /^urn:li:(?:(?:geo|industry|seniority|title|function|organization|skill|degree|fieldOfStudy):[1-9]\d*|staffCountRange:\(\d+,\d+\))$/, LIMIT = 100;
const entities = z.object({ elements: z.array(z.object({ urn: z.string(), name: z.string().optional() })) });

/** The bound of a range that is open at this end. */
const OPEN = 2_147_483_647;
/** What a person reads when LinkedIn gives no name. */
function plainName(urn: string): string {
  const value = last(urn), range = /^\((-?\d+), ?(-?\d+)\)$/.exec(value);
  if (range) return Number(range[2]) >= OPEN ? `${range[1]}+` : Number(range[1]) <= -OPEN ? `Up to ${range[2]}` : `${range[1]}–${range[2]}`;
  if (/^urn:li:interfaceLocale:[a-z]{2}_[A-Z]{2}$/.test(urn)) return new Intl.DisplayNames('en', { type: 'language' }).of(value.replace('_', '-')) ?? value;
  return /^[A-Z]{3,}$/.test(value) ? value.charAt(0) + value.slice(1).toLowerCase() : /^\d+$/.test(value) ? `ID ${value}` : value;
}

const clauses = ({ include, exclude }: Targeting): Array<{ label: string; urns: string[] }> => {
  const rows: Array<{ label: string; urns: string[] }> = [], used = new Map<string, number>();
  const add = (label: string, urns: string[]) => {
    const earlier = used.get(label) ?? 0; used.set(label, earlier + 1);
    rows.push({ label: earlier ? `${label} (also required${earlier > 1 ? ` ${earlier}` : ''})` : label, urns });
  };
  // Facets of one clause are alternatives. Every clause has to match.
  for (const { or } of include.and) add(Object.keys(or).map((facet, index) => index ? facetLabel(facet).toLowerCase() : facetLabel(facet)).join(' or '), Object.values(or).flat());
  for (const [facet, urns] of Object.entries(exclude?.or ?? {} as Facets)) add(`Excluded ${facetLabel(facet).toLowerCase()}`, urns);
  return rows;
};

/** Applying compares the names with the approved ones, so a lookup that can work again on the next try must not turn them into IDs.
 * A rate limit of LinkedIn lasts until the end of the day, so it counts as a refusal. */
function noNames(error: unknown): [] {
  if (error instanceof AdportError && providerFailure(error) !== 'temporary') return [];
  throw new AdportError('PROVIDER_ERROR', 'LinkedIn did not answer when Adport asked for the names of the targeting values. Nothing was changed. Try again in a few minutes.');
}

/** The review of a write with targeting, in the names that LinkedIn shows instead of its URNs.
 * A name that LinkedIn does not have or refuses to give never blocks the preview. */
export async function targetingReview(client: LinkedInAdsClient, op: WriteOperation, preview: WritePreview, { before, after }: { before?: Targeting; after: Targeting }, audiences: Record<string, string> = {}): Promise<WriteReview> {
  const rows = clauses(after), old = before ? clauses(before) : [], wanted = [...new Set([...rows, ...old].flatMap(row => row.urns))].filter(urn => NAMED.test(urn)).slice(0, LIMIT);
  const found = wanted.length ? await client.get('adTargetingEntities', entities, { q: 'urns', queryVersion: 'QUERY_USES_URNS', fetchType: 'SINGLE_NODE', urns: wanted }).then(value => value.elements, noNames) : [];
  const names = new Map([...Object.entries(audiences), ...found.flatMap(({ urn, name }) => name ? [[urn, name] as const] : [])]),
    // Applying compares these values with the approved ones, so their order must not depend on LinkedIn.
    shown = (urns: string[]) => urns.map(urn => names.get(urn) ?? plainName(urn)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const same = (first: string[] | undefined, second: string[] | undefined) => JSON.stringify([...first ?? []].sort()) === JSON.stringify([...second ?? []].sort());
  const fields = before ? [...new Set([...old, ...rows].map(row => row.label))].flatMap((label): ReviewField[] => {
    const previous = old.find(row => row.label === label)?.urns, next = rows.find(row => row.label === label)?.urns;
    return same(previous, next) ? [] : [{ label, before: previous ? shown(previous) : 'None', after: next ? shown(next) : 'None' }];
  }) : [];
  const review = reviewWrite(op, preview), isRaw = (field: ReviewField) => /^targeting criteria\b/i.test(field.label), at = review.fields.findIndex(isRaw), rest = review.fields.filter(field => !isRaw(field));
  rest.splice(at < 0 ? rest.length : at, 0, ...(fields.length ? fields : rows.map(({ label, urns }) => ({ label, after: shown(urns) }))));
  return { ...review, fields: rest };
}
