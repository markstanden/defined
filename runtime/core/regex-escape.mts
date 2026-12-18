// runtime/core/regex-escape.mts — escape a value for a constructed RegExp.
//
// A name interpolated into a constructed pattern is data, not grammar: an
// identifier may contain `$`, and a captured name can contain any metacharacter
// the source allows. The one tested escaper lives here so every call site uses
// the same definition; the regex *pattern* fragments that are already grammar
// (glob source, a shared segment) are deliberately not escaped. The contract is
// `new RegExp(...)`: `/` is not escaped, so a regex *literal* context needs its
// own handling.
//
// Public surface:
//   escapeRegex(value) — the value with every regex metacharacter escaped, so
//   `new RegExp(escapeRegex(value))` matches the value literally.
//   identifierPattern(value) — the value escaped and wrapped in identifier
//   boundaries, for a name that must match whole (`$` is an identifier
//   character but not a word character, so `\b` cannot be used).

/** Every character with a meaning in a regex pattern. */
const META = /[.*+?^${}()|[\]\\]/gu;

/** Escape a value so a RegExp built from it matches the value literally. */
export function escapeRegex(value: string): string {
    return value.replace(META, String.raw`\$&`);
}

/**
 * A pattern fragment matching `value` as a whole identifier: escaped, with an
 * identifier boundary on each side.
 *
 * `\b` is wrong here: a JavaScript and TypeScript identifier may start or end
 * with `$`, which is not a word character, so `\b$name\b` can never match. The
 * lookarounds treat `$` as part of the identifier, and still allow the name
 * after punctuation (`repo.name`), so a member call reads as a call.
 */
export function identifierPattern(value: string): string {
    return String.raw`(?<![\w$])${escapeRegex(value)}(?![\w$])`;
}
