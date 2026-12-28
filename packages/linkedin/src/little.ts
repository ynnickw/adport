/**
 * Post commentary uses LinkedIn's "little" text format: reserved characters need
 * a backslash, and LinkedIn returns hashtags as templates.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */
const RESERVED = String.raw`[|{}@[\]()<>#\\*_~]`;
const MENTION = String.raw`@(?:\[(?<name>(?:(?!@\[).)+?)\])?\((?<urn>urn:li:[A-Za-z]+:[\w-]+)\)`;
const TEMPLATE = String.raw`\{hashtag\|\\?(?<sign>[#＃])\|(?<tag>(?:\\.|[^\\{}|])+)\}`;
// "#1" and "page#section" are plain text, not hashtags.
const HASHTAG = String.raw`(?<![\p{L}\p{N}_/?&=])(?<typedSign>[#＃])(?<typedTag>(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+)`;

const ESCAPE = new RegExp(RESERVED, 'gu');
const UNESCAPE = new RegExp(String.raw`\\(${RESERVED})`, 'gu');
const TYPED = new RegExp(`${MENTION}|${TEMPLATE}|${HASHTAG}|${RESERVED}`, 'gu');
const NATIVE = new RegExp(String.raw`\\(?<escaped>${RESERVED})|${MENTION}|${TEMPLATE}`, 'gu');

const escape = (text: string) => text.replace(ESCAPE, String.raw`\$&`);
const unescape = (text: string) => text.replace(UNESCAPE, '$1');
const groups = (args: unknown[]) => args.at(-1) as Record<string, string | undefined>;

/** Text as a person writes it, with optional mention or hashtag markup, to the form LinkedIn expects. */
export function encodeCommentary(text: string): string {
  return text.replace(TYPED, (match, ...args) => {
    const { name, urn, sign, tag, typedSign, typedTag } = groups(args);
    if (urn) return `@${name ? `[${escape(unescape(name))}]` : ''}(${urn})`;
    if (sign && tag) return `{hashtag|${escape(sign)}|${escape(unescape(tag))}}`;
    if (typedSign && typedTag) return `{hashtag|${escape(typedSign)}|${escape(typedTag)}}`;
    return `\\${match}`;
  });
}

/** Commentary from LinkedIn to the text a person reads and edits. Mentions keep their markup. */
export function decodeCommentary(commentary: string): string {
  return commentary.replace(NATIVE, (_match, ...args) => {
    const { escaped, name, urn, sign, tag } = groups(args);
    if (urn) return `@${name ? `[${unescape(name)}]` : ''}(${urn})`;
    return escaped ?? `${sign}${unescape(tag!)}`;
  });
}
