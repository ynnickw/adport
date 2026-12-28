import { createHash } from 'node:crypto';
import { z } from 'zod';
import { csvDelimiter, csvRows } from './csv.js';
import { AdportError } from './errors.js';
import { isInternational, phoneDigits } from './phone.js';

/**
 * Personal data an ad platform can match with accounts. The basic form follows Meta's customer file guide and customer information
 * parameters, checked on 2026-12-23. Other platforms start from it. Date of birth and gender are left out on purpose: they add little to a match.
 */
export const PERSON_KEYS = ['email', 'phone', 'first_name', 'last_name', 'city', 'state', 'zip', 'country', 'external_id'] as const;
export type PersonKey = typeof PERSON_KEYS[number];
/** Lists can also name people by the ID of their phone, by their account or by their work. */
export const LIST_KEYS = [...PERSON_KEYS, 'mobile_ad_id', 'x_handle', 'company', 'job_title'] as const;
export type ListKey = typeof LIST_KEYS[number];
export const PERSON_LABELS: Record<ListKey, string> = { email: 'email', phone: 'phone', first_name: 'first name', last_name: 'last name', city: 'city', state: 'state', zip: 'postal code', country: 'country', external_id: 'customer ID', mobile_ad_id: 'advertising ID', x_handle: 'X username', company: 'company', job_title: 'job title' };

const HASHED = /^[a-f0-9]{64}$/;
const letters = (value: string) => value.replace(/[^\p{L}\p{M}]/gu, '');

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

/** One spelling for the same value, or nothing when it cannot be used. */
export function normalized(key: ListKey, raw: string, countryCode?: string): string | undefined {
  const value = raw.normalize('NFC').trim().toLowerCase();
  if (!value) return undefined;
  switch (key) {
    case 'email': return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;.]+$/.test(value) ? value : undefined;
    case 'phone': return phoneDigits(value, countryCode);
    case 'country': return country(value);
    case 'zip': return (/^\d{5}-\d{4}$/.test(value) ? value.slice(0, 5) : value.replace(/[\s-]/g, '')) || undefined;
    case 'external_id': return raw.trim();
    case 'mobile_ad_id': return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value) && !/^[0-]+$/.test(value) ? value : undefined;
    case 'x_handle': return value.match(/^(?:(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/|@)?([a-z0-9_]{1,15})\/?$/)?.[1];
    case 'company': case 'job_title': return value.replace(/\s+/g, ' ');
    default: return letters(value) || undefined;
  }
}

export const isHash = (value: string): boolean => HASHED.test(value.trim().toLowerCase());
/** Values that already are SHA-256 stay as they are, so hashing twice cannot happen. `spelling` is the form one platform wants. */
export function hashed(key: ListKey, raw: string, countryCode?: string, spelling: (value: string) => string | undefined = value => value): string | undefined {
  if (isHash(raw)) return raw.trim().toLowerCase();
  const value = normalized(key, raw, countryCode), spelled = value === undefined ? undefined : spelling(value);
  return spelled === undefined ? undefined : createHash('sha256').update(spelled).digest('hex');
}

const PROBLEMS: Partial<Record<ListKey, string>> = { email: 'This is not an email address', phone: 'Phone numbers need their country code, such as +49 170 1234567', country: 'Use a two-letter country code, such as DE', mobile_ad_id: 'This is not an advertising ID', x_handle: 'This is not an X username' };
export const personProblem = (key: ListKey): string => PROBLEMS[key] ?? 'This value cannot be used';
/** Hashed while the request is read, so neither a preview nor a stored approval contains the plain value. */
export const personField = (key: PersonKey, spelling?: (value: string) => string) => z.string().min(1).max(320).transform((value, context) => {
  const result = hashed(key, value, undefined, spelling);
  if (result === undefined) { context.addIssue({ code: 'custom', message: personProblem(key) }); return z.NEVER; }
  return result;
}).optional();
export const personFields = {
  email: personField('email'), phone: personField('phone').describe('With country code'), first_name: personField('first_name'), last_name: personField('last_name'), city: personField('city'),
  state: personField('state').describe('Two letters for the US'), zip: personField('zip'), country: personField('country').describe('Two letters'), external_id: personField('external_id').describe('Your own customer ID'),
};
export type Person = Partial<Record<PersonKey, string>>;

export const PERSON_HEADERS: Record<PersonKey, readonly string[]> = {
  email: ['email', 'emailaddress', 'mail', 'em', 'emailsha256', 'hashedemail', 'emailadresse'], phone: ['phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cellphone', 'telephone', 'tel', 'ph', 'phonesha256', 'hashedphone', 'telefon', 'telefonnummer', 'handy', 'handynummer', 'mobil'],
  first_name: ['firstname', 'givenname', 'fn', 'vorname'], last_name: ['lastname', 'surname', 'familyname', 'ln', 'nachname'], city: ['city', 'town', 'ct', 'stadt', 'ort'], state: ['state', 'province', 'provincecode', 'st', 'bundesland'],
  zip: ['zip', 'zipcode', 'postalcode', 'postcode', 'zp', 'plz', 'postleitzahl'], country: ['country', 'countrycode', 'land'], external_id: ['externalid', 'externid', 'customerid', 'userid', 'kundennummer', 'kundennr', 'kundenid'],
};
export const LIST_HEADERS: Record<ListKey, readonly string[]> = {
  ...PERSON_HEADERS, mobile_ad_id: ['mobileadid', 'mobileadvertiserid', 'madid', 'maid', 'idfa', 'gaid', 'aaid', 'advertisingid', 'maidsha256', 'mobileadidsha256'],
  x_handle: ['xhandle', 'xusername', 'twitter', 'twitterhandle', 'twitterusername'],
  company: ['company', 'companyname', 'employer', 'employeecompany', 'organization', 'organisation', 'firma', 'unternehmen', 'arbeitgeber'], job_title: ['jobtitle', 'title', 'position', 'occupation', 'jobtitel', 'berufsbezeichnung'],
};
const plain = (header: string) => header.normalize('NFKD').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');

const MONTH = /^\s*(?:20\d\d[-/.](?:0?[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])[-/.]20\d\d)\s*$/;
/** An email address, a hash, an advertising ID, or something that starts like a phone number, date or amount. Only a month can also name a column. */
const isData = (cell: string) => Boolean(normalized('email', cell) || normalized('mobile_ad_id', cell)) || isHash(cell)
  || /^\s*[^\s\p{L}]/u.test(cell) && cell.replace(/\D/g, '').length >= 6 && !/\p{L}{4}/u.test(cell) && !MONTH.test(cell);

export interface Table<K extends string> { rows: string[][]; columns: Map<K, number>; unused: string[] }
/** Finds known columns by their header. `chosen` names a column that has an unusual one. */
export function readTable<K extends string>(bytes: Uint8Array, headers: Record<K, readonly string[]>, chosen: Partial<Record<K, string>> = {}): Table<K> {
  const [header = [], ...rows] = [...csvRows(bytes, { delimiter: csvDelimiter(bytes) })];
  if (header.length === 1 && 'email' in headers && normalized('email', header[0]!)) return { rows: [header, ...rows], columns: new Map([['email' as K, 0]]), unused: [] };
  // Messages and previews name the columns, so the first person in the file must not pass for them.
  if (header.some(isData)) throw new AdportError('INVALID_INPUT', 'The first row of the file contains data. Add a header row that names each column, such as Email or Date.');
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

/** Says how phone numbers without + or 00 are read, because a missing country code does not show in the hashes. */
export function phoneNotices(table: Table<string>, countryCode?: string): string[] {
  const column = table.columns.get('phone');
  if (column === undefined || countryCode) return [];
  const bare = table.rows.filter(cells => cells[column] && !isHash(cells[column]) && !isInternational(cells[column]) && normalized('phone', cells[column])).length;
  return bare ? [`${showNumber(bare)} phone number${bare === 1 ? ' has' : 's have'} no + or 00 in front. Adport reads the first digits as the country code. If ${bare === 1 ? 'it has' : 'they have'} none, pass phone_country_code.`] : [];
}

export const fileFields = {
  media_id: z.uuid().optional().describe('CSV from the media library'),
  file_path: z.string().min(1).optional().describe('Absolute path of a local CSV. Command line only'),
  expected_sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional().describe('SHA-256 of the file, from media_list or media_inspect_file'),
};
export const countryCodeField = z.string().regex(/^[1-9]\d{0,2}$/).optional().describe('For phone numbers in a file without a country code, such as 49');
export const fromFile = (value: { media_id?: string; file_path?: string }) => Boolean(value.media_id || value.file_path);

/** Counts, sorted by how many rows they concern. */
export const reasons = (skipped: Map<string, number>): string => [...skipped].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${count.toLocaleString('en')} ${reason}`).join(', ');
export const showNumber = (value: number): string => value.toLocaleString('en');
export const count = (tally: Map<string, number>, key: string, by = 1): void => { tally.set(key, (tally.get(key) ?? 0) + by); };
