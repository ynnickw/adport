/**
 * How many digits a phone number has after its country code. Usual lengths of landlines and mobiles in Google's libphonenumber
 * metadata, read on 2026-12-28.
 */
const LENGTHS: Record<string, string> = {
  '5': '247 290 500 682', '5-7': '676 677 678 688 690', '5-8': '686', '5-10': '358', '5-9': '352',
  '6': '298 299 672 681 687', '6-7': '597', '6-8': '53', '6-9': '252 359 376 508', '6-10': '95 378 685 880', '6-11': '39', '6-13': '43 49',
  '7': '238 239 246 248 269 291 297 501 592 673 674 679 680 683 691 692 960', '7-8': '230 241 267 372 507 599 670 675 961 975', '7-9': '46 220 231 254 265 354 423 595 967', '7-10': '243 353 381', '7-11': '86', '7-12': '62',
  '8': '45 47 65 216 222 223 226 227 228 232 235 236 253 257 266 268 350 356 357 370 371 373 374 382 386 389 502 503 504 505 506 509 591 598 689 852 853 965 968 973 974 993',
  '8-9': '32 36 51 66 213 224 250 258 264 355 377 383 385 387 593 855 886 962 963 970 971 972', '8-10': '20 60 63 64 82 850 856 964 976 977',
  '9': '27 31 33 34 40 41 48 56 61 93 94 211 212 218 221 233 237 240 242 244 245 249 251 255 256 260 261 262 263 351 375 380 420 421 590 594 596 966 992 994 995 996 998',
  '9-10': '44 81 84 92', '10': '1 7 30 52 57 58 90 91 98 225 229 234', '10-11': '54 55',
};
const DIGITS = new Map(Object.entries(LENGTHS).flatMap(([length, codes]) => {
  const [shortest, longest = shortest] = length.split('-').map(Number);
  return codes.split(' ').map(code => [code, [shortest!, longest!]] as const);
}));
/** What people dial before a number inside their country, where that is not 0. */
const PREFIXES: Record<string, RegExp> = { 7: /^8/, 36: /^06/, 370: /^[08]/, 375: /^8?0/, 993: /^8/ };
/** Here the 0 is part of the number and stays after the country code. */
const KEEPS_ZERO = new Set(['39', '225', '229', '242', '378']);

/** Whether the digits can be a number of this country, written without country code and dialling prefix. */
function fits(countryCode: string, digits: string): boolean {
  // Italian landlines start with 0 and mobiles with 3. Many mobiles look as if they had the country code.
  if (countryCode === '39') return /^(?:0\d{5,10}|3\d{8,9})$/.test(digits);
  const [shortest, longest] = DIGITS.get(countryCode) ?? [1, 0];
  return digits.length >= shortest && digits.length <= longest && (KEEPS_ZERO.has(countryCode) || !digits.startsWith('0'));
}

/** Splits off the country code. People often leave the 0 in, as in +49 (0)170. */
function split(digits: string): [countryCode: string, number: string] | undefined {
  const code = [1, 2, 3].map(length => digits.slice(0, length)).find(start => DIGITS.has(start));
  return code === undefined ? undefined : [code, KEEPS_ZERO.has(code) ? digits.slice(code.length) : digits.slice(code.length).replace(/^0/, '')];
}

export const isInternational = (value: string): boolean => /^\s*\(?(?:\+|00)/.test(value);

/** The digits of a phone number with its country code, or nothing when they are not clear. */
export function phoneDigits(value: string, countryCode?: string): string | undefined {
  // Excel turns long numbers into 4.9E+12, which has lost its last digits.
  if (/\de[+-]?\d/i.test(value)) return undefined;
  const digits = value.replace(/\D/g, '');
  if (isInternational(value)) {
    const plain = digits.replace(/^00/, ''), full = split(plain)?.join('') ?? plain;
    return full.length >= 8 && full.length <= 15 ? full : undefined;
  }
  const [code, number] = split(digits) ?? [], full = code && fits(code, number!) ? code + number : undefined;
  // A number in brackets at the start is an area code.
  if (!countryCode) return /^\s*\(/.test(value) ? undefined : full;
  if (fits(countryCode, digits)) {
    // Both readings are possible. A long number has its country code, and a short one stays unclear.
    if (code === countryCode && full) return digits.length >= code.length + 9 ? full : undefined;
    return countryCode + digits;
  }
  const national = digits.replace(PREFIXES[countryCode] ?? /^0/, '');
  return national !== digits && fits(countryCode, national) ? countryCode + national : code === countryCode ? full : undefined;
}
