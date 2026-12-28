// Plain words for text that platforms and tools write for machines. Shared by the
// server-rendered approvals and the client-side review queue, so it imports nothing.

const ACRONYMS = new Set(['id', 'url', 'cta', 'cpc', 'cpm', 'cpa', 'cpv', 'cpt', 'cpl', 'cpi', 'ctr', 'roas', 'troas', 'ocpm', 'utm', 'uet', 'gtm', 'capi', 'sku', 'gtin', 'api', 'html', 'csv', 'sha', 'vast', 'cbo', 'sdk', 'uuid', 'http', 'https', 'usd', 'eur', 'gbp', 'us', 'uk', 'eu', 'bc', 'idfa', 'aaid']);
const SPELLING: Record<string, string> = { ios: 'iOS', iphone: 'iPhone', ipad: 'iPad', android: 'Android', wifi: 'Wi-Fi', youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', instagram: 'Instagram', google: 'Google', appstore: 'App Store', skadnetwork: 'SKAdNetwork' };
const word = (value: string) => {
  const lower = value.toLowerCase(), singular = lower.replace(/s$/, '');
  if (Object.hasOwn(SPELLING, lower)) return SPELLING[lower]!;
  if (ACRONYMS.has(lower)) return lower.toUpperCase();
  return lower.endsWith('s') && ACRONYMS.has(singular) ? `${singular.toUpperCase()}s` : lower;
};
const capital = (value: string) => /^i[A-Z]/.test(value) ? value : value.charAt(0).toUpperCase() + value.slice(1);

/** `LEARN_MORE` as "Learn more". */
export const sentence = (value: string) => capital(value.replace(/^OUTCOME_/, '').split(/[_\s]+/).filter(Boolean).map(word).join(' '));

const STATUS: Record<string, string> = { DISABLE: 'Paused', DISABLED: 'Paused', PAUSED: 'Paused', PAUSE: 'Paused', INACTIVE: 'Paused', ENABLE: 'Active', ENABLED: 'Active', ACTIVE: 'Active' };
/** A serving status in the same words for every platform. */
export const statusLabel = (value: string) => STATUS[value.toUpperCase()] ?? sentence(value);

/** Rewrites only what stands outside quotes: names and ad text stay as people wrote them. */
export function outsideQuotes(value: string, rewrite: (part: string) => string): string {
  return value.split(/("[^"]*"|“[^”]*”|https?:\/\/\S+)/).map((part, index) => index % 2 ? part : rewrite(part)).join('');
}

const plural = (value: string) => value
  .replace(/\b(\d+) ([a-z][\w +-]*?)\(s\)/gi, (_, count: string, noun: string) => `${count} ${count === '1' ? noun : noun.replace(/y$/, 'ie') + 's'}`)
  .replace(/\(s\)/g, 's').replace(/(?<![\d.,+−-])1 ((?:[a-z-]+ ){0,2}?(?:item|row|keyword|conversion|adjustment|addition|removal|update|campaign|product|record|identifier))s\b/g, '1 $1');

const PLATFORM = 'apple|ebay|google|gravity|gtm|linkedin|meta|microsoft|openai|pinterest|reddit|snapchat|spotify|tiktok|x';
const TOOL = `(?:${PLATFORM})_[a-z_]+`;
const changeWith = new RegExp(`\\b(?:Change|Set) (it|them) with ${TOOL}`, 'g'), createWith = new RegExp(` with (?:${PLATFORM})_create_[a-z_]+`, 'g'), useTool = new RegExp(`; (?:then )?use ${TOOL}[^.;]*`, 'g'), fromTool = new RegExp(` from ${TOOL}| \\(${TOOL}\\)`, 'g');
const toolName = new RegExp(`^${TOOL}$`), namesTool = new RegExp(`\\b${TOOL}`);
/** A plan's own sentence without platform constants, tool names or plural stubs. */
export function readableText(value: string): string {
  return capital(outsideQuotes(plural(value.replace(/^[!+~-]\s*/, '')), part => part
    .replace(changeWith, 'Ask your assistant to change $1').replace(createWith, '').replace(useTool, '').replace(fromTool, '')
    .replace(/\b([A-Za-z][\w]*)\[(\d+)\]\.?/g, (_, name: string, index: string) => `${name} ${Number(index) + 1} `)
    .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, token => sentence(token).toLowerCase())
    .replace(/\b(?:PAUSED|DISABLED?|ENABLED?|ACTIVE)\b/g, token => statusLabel(token).toLowerCase())
    .replace(/(?<![\w:])[a-z]{2,}(?:[A-Z][a-z]+)+\b/g, token => token.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`))
    .replace(/(?<![/\w])[a-z]+(?:_[a-z0-9]+)+\b(?!\/)/g, token => toolName.test(token) ? token : token.split('_').map(word).join(' '))
    .replace(/(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?Z?/g, '$1')).trim());
}

// Notes for people who automate platforms: how a write is checked, retried and read back, and which tool comes next.
const technical = /\b(?:nativ\w*|atomic\w*|read-?back|re-?read|replay\w*|retr(?:y|ied|ies)|hash(?:es)?|fingerprints?|payload|endpoint|validate_?only|mutations?|preview is local|local preview|local plans|rechecked|API|REST|omitted fields|omit event|dry[- ]run|signed)\b/i;
const aftercare = /\b(?:receipts?|reconcil\w*)\b/i;
const consequence = /\b(?:delet\w*|permanent\w*|undo\w*|irreversible|restor\w*|remov\w*|spen[dt]\w*|budgets?|bids?|status(?:es)?|serving|deliver\w*|affect\w*|charg\w*|publish\w*|activat\w*|paus\w*|stops?|start\w*|expir\w*|lose|lost|people|cannot|must|either|adjust|copies|before it goes to)\b/i;
/** Notes that a reviewer decides by, and the technical ones. Each sentence stays in one of the two. */
export function splitNotes(notes: string[]): { notes: string[]; technical: string[] } {
  const result = { notes: [] as string[], technical: [] as string[] };
  for (const note of notes) {
    const parts = note.split(/(?<=[.!?])\s+(?=[A-Z])/), isTechnical = (part: string) => technical.test(part) && !consequence.test(part) || aftercare.test(part) || namesTool.test(readableText(part));
    for (const [key, texts] of [['notes', parts.filter(part => !isTechnical(part))], ['technical', parts.filter(isTechnical)]] as const) if (texts.length) result[key].push(texts.join(' '));
  }
  return { ...result, notes: result.notes.map(note => outsideQuotes(note, part => part.replace(/\ba native (?=[aeiou])/g, 'an ').replace(/\bNative ([a-z])/g, (_, first: string) => first.toUpperCase()).replace(/\bnative /g, ''))) };
}

/** One plan sentence in plain words. Each caller decides what happens to the amounts in it. */
function plainWords(summary: string, amounts: (part: string) => string): string {
  // A name without quotes follows a colon or a dot. Only the words before it are ours to rewrite.
  const end = summary.replace(/"[^"]*"|“[^”]*”/g, name => '_'.repeat(name.length)).search(/: | · /), types = (value: string) => outsideQuotes(value, part => part.replace(/\b[A-Z]{5,}\b/g, token => Object.hasOwn(STATUS, token) ? statusLabel(token).toLowerCase() : word(token)));
  return readableText(outsideQuotes(end < 0 ? types(summary) : types(summary.slice(0, end)) + summary.slice(end), part => amounts(part)
    .replace(/ status (?:\w+|\?) → (\w+)/, (_, next: string) => ` to ${statusLabel(next).toLowerCase()}`).replace(/ → (?=(?:PAUSED|DISABLED?|ENABLED?|ACTIVE)\b)/gi, ' to ')));
}

/** The heading of one proposed change. Amounts and the starting status have their own place below it. */
export const readableSummary = (summary: string) => plainWords(summary, part => part
  .replace(/ \((?:PAUSED|DISABLED?|paused|Paused)\)/g, '').replace(/ \(outcome /i, ' (').replace(/, (?:PAUSED|paused)\)/, ')').replace(/ · batch [0-9a-f]{16,}/i, '')
  .replace(/, (?:daily budget|bid) [\d.]+(?: [A-Za-z]{3,6})?$/, '').replace(/ (?:[\d.]+|\(unset\)|\?|undefined) → [\d.]+(?: (?:minor units|[A-Za-z]{3,6}))?(?: \([^()]*\))?$/, '').replace(/ \([^()]*\d+ micros\)$/, ''));

const amount = (micros: string) => new Intl.NumberFormat('en', { maximumFractionDigits: 6 }).format(Number(micros) / 1e6);
/** The same sentence in the history, where nothing else shows the amounts. */
export function readableRecord(summary: string): string {
  const [, outcome = '', change = ''] = /^((?:Declined|Not applied|Change \d+ of \d+ was not (?:applied|confirmed)|\d+ of \d+ changes applied): )?(.*)$/s.exec(summary)!;
  return outcome + plainWords(change, part => part.replace(/ \(BUDGET_MODE_(DAY|TOTAL)\)/g, (_, period: string) => period === 'DAY' ? ' (daily)' : ' (total)')
    .replace(/(\d+) → (?=\d+ micros\b)/g, (_, before: string) => `${amount(before)} → `).replace(/(\d+) micros\b/g, (_, micros: string) => amount(micros))
    .replace(/ minor units\b/g, ' (in the smallest currency unit)')
    .replace(/(?:\(unset\)|\?|undefined) → (?=\d)/g, 'none → '));
}
