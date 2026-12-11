// runtime/lib/regex-escape.mts — escape a value for a constructed RegExp.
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

/** Every character with a meaning in a regex pattern. */
const META = /[.*+?^${}()|[\]\\]/gu;

/** Escape a value so a RegExp built from it matches the value literally. */
export function escapeRegex(value: string): string {
    return value.replace(META, String.raw`\$&`);
}
