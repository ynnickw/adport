import { createHash } from 'node:crypto';
import { AdportError, csvDelimiter, csvRows } from '@adport/core';
import { z } from 'zod';

/**
 * Personal data Meta can match with accounts. Rules follow Meta's customer file guide and customer information parameters,
 * checked on 2026-12-23. Date of birth and gender are left out on purpose: they add little to a match.
 */
export const PERSON_KEYS = ['email', 'phone', 'first_name', 'last_name', 'city', 'state', 'zip', 'country', 'external_id'] as const;
export type PersonKey = typeof PERSON_KEYS[number];
export const PERSON_LABELS: Record<PersonKey, string> = { email: 'email', phone: 'phone', first_name: 'first name', last_name: 'last name', city: 'city', state: 'state', zip: 'postal code', country: 'country', external_id: 'customer ID' };

const HASHED = /^[a-f0-9]{64}$/;
const letters = (value: string) => value.replace(/[^\p{L}\p{M}]/gu, '');

function phone(value: string, countryCode: string | undefined): string | undefined {
  // Excel turns long numbers into 4.9E+12, which has lost its last digits.
  if (/\de[+-]?\d/i.test(value)) return undefined;
  const international = /^\s*(?:\+|00)/.test(value), national = /^\s*\(?0(?!0)/.test(value);
  let digits = value.replace(/\(0\)/g, '').replace(/\D/g, '').replace(/^0+/, '');
  if (!international && countryCode && !(digits.startsWith(countryCode) && !national && digits.length >= countryCode.length + 9)) digits = countryCode + digits;
  else if (national) return undefined;
  return digits.length >= 8 && digits.length <= 15 ? digits : undefined;
}

let countries: Map<string, string> | undefined;
function country(value: string): string | undefined {
  if (!countries) {
    const alphabet = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], names = ['en', 'de'].map(language => new Intl.DisplayNames([language], { type: 'region', fallback: 'none' }));
    countries = new Map([['usa', 'us'], ['unitedstatesofamerica', 'us'], ['uk', 'gb']]);
    for (const code of alphabet.flatMap(first => alphabet.map(second => first + second))) {
      // Old codes such as FX carry the name of the country that replaced them.
      if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
      for (const name of [code, ...names.map(list => list.of(code))]) if (name && names[0]!.of(code)) countries.set(letters(name.toLowerCase()), code.toLowerCase());
    }
  }
  return countries.get(letters(value));
}

/** The form Meta hashes, or nothing when the value cannot be used. */
export function normalized(key: PersonKey, raw: string, countryCode?: string): string | undefined {
  const value = raw.normalize('NFC').trim().toLowerCase();
  if (!value) return undefined;
  switch (key) {
    case 'email': return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;.]+$/.test(value) ? value : undefined;
    case 'phone': return phone(value, countryCode);
    case 'country': return country(value);
    case 'zip': return (/^\d{5}-\d{4}$/.test(value) ? value.slice(0, 5) : value.replace(/[\s-]/g, '')) || undefined;
    case 'external_id': return raw.trim();
    default: return letters(value) || undefined;
  }
}

/** Values that already are SHA-256 stay as they are, so hashing twice cannot happen. */
export function hashed(key: PersonKey, raw: string, countryCode?: string): string | undefined {
  const given = raw.trim().toLowerCase();
  if (HASHED.test(given)) return given;
  const value = normalized(key, raw, countryCode);
  return value === undefined ? undefined : createHash('sha256').update(value).digest('hex');
}

const PROBLEMS: Partial<Record<PersonKey, string>> = { email: 'This is not an email address', phone: 'Phone numbers need their country code, such as +49 170 1234567', country: 'Use a two-letter country code, such as DE' };
const field = (key: PersonKey) => z.string().min(1).max(320).transform((value, context) => {
  const result = hashed(key, value);
  if (result === undefined) { context.addIssue({ code: 'custom', message: PROBLEMS[key] ?? 'This value cannot be used' }); return z.NEVER; }
  return result;
}).optional();
/** Hashed while the request is read, so neither a preview nor a stored approval contains the plain values. */
export const personFields = {
  email: field('email'), phone: field('phone').describe('With country code'), first_name: field('first_name'), last_name: field('last_name'), city: field('city'),
  state: field('state').describe('Two letters for the US'), zip: field('zip'), country: field('country').describe('Two letters'), external_id: field('external_id').describe('Your own customer ID'),
};
export type Person = Partial<Record<PersonKey, string>>;

const HEADERS: Record<PersonKey, readonly string[]> = {
  email: ['email', 'emailaddress', 'mail', 'em', 'emailsha256', 'hashedemail', 'emailadresse'], phone: ['phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cellphone', 'telephone', 'tel', 'ph', 'phonesha256', 'hashedphone', 'telefon', 'telefonnummer', 'handy', 'handynummer', 'mobil'],
  first_name: ['firstname', 'givenname', 'fn', 'vorname'], last_name: ['lastname', 'surname', 'familyname', 'ln', 'nachname'], city: ['city', 'town', 'ct', 'stadt', 'ort'], state: ['state', 'province', 'provincecode', 'st', 'bundesland'],
  zip: ['zip', 'zipcode', 'postalcode', 'postcode', 'zp', 'plz', 'postleitzahl'], country: ['country', 'countrycode', 'land'], external_id: ['externalid', 'externid', 'customerid', 'userid', 'kundennummer', 'kundennr', 'kundenid'],
};
const plain = (header: string) => header.normalize('NFKD').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');

export interface Table<K extends string> { rows: string[][]; columns: Map<K, number>; unused: string[] }
/** Finds known columns by their header. `chosen` names a column that has an unusual one. */
export function readTable<K extends string>(bytes: Uint8Array, headers: Record<K, readonly string[]>, chosen: Partial<Record<K, string>> = {}): Table<K> {
  const [header = [], ...rows] = [...csvRows(bytes, { delimiter: csvDelimiter(bytes) })];
  if (header.length === 1 && 'email' in headers && normalized('email', header[0]!)) return { rows: [header, ...rows], columns: new Map([['email' as K, 0]]), unused: [] };
  const columns = new Map<K, number>(), names = header.map(plain), keys = Object.keys(headers) as K[];
  for (const [key, name] of Object.entries(chosen) as Array<[K, string]>) {
    const index = header.findIndex(value => value.trim() === name.trim());
    if (index < 0) throw new AdportError('INVALID_INPUT', `The file has no column "${name}". It has: ${header.join(', ')}.`);
    columns.set(key, index);
  }
  const taken = new Set(columns.values());
  for (const strip of [/^/, /^(?:customer|kunden?|billing|defaultaddress|contact)/]) names.forEach((name, index) => {
    const key = taken.has(index) ? undefined : keys.find(item => !columns.has(item) && headers[item].includes(name.replace(strip, '')));
    if (key) { columns.set(key, index); taken.add(index); }
  });
  return { rows, columns, unused: header.filter((_, index) => !taken.has(index)) };
}
export const PERSON_HEADERS = HEADERS;

export const fileFields = {
  media_id: z.uuid().optional().describe('CSV from the media library'),
  file_path: z.string().min(1).optional().describe('Absolute path of a local CSV. Command line only'),
  expected_sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional().describe('SHA-256 of the file, from media_list or media_inspect_file'),
};
export const countryCodeField = z.string().regex(/^[1-9]\d{0,2}$/).optional().describe('For phone numbers in a file without a country code, such as 49');
export const fromFile = (value: { media_id?: string; file_path?: string }) => Boolean(value.media_id || value.file_path);

/** Counts, sorted by how many rows they concern. */
export const reasons = (skipped: Map<string, number>): string => [...skipped].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${count.toLocaleString('en')} ${reason}`).join(', ');
export const count = (tally: Map<string, number>, key: string, by = 1): void => { tally.set(key, (tally.get(key) ?? 0) + by); };
