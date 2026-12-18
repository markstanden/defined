// core/glob.mts — the one documented glob dialect for consumer selectors.
//
// Selectors are repo-relative and anchored: `*` matches one path segment, `**`
// matches zero or more whole segments, and `?` matches one non-separator
// character. A selector can never match outside the git inventory it is applied
// to, so selection never widens the gate's scope.
//
// The dialect is shared by every consumer-declared selector (`scope.include`,
// `purity.pureModules`) so one documented grammar governs the whole config.

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/gu;

/** True when a selector carries glob syntax rather than naming one exact path. */
export function isGlob(selector: string): boolean {
    return selector.includes("*") || selector.includes("?");
}

/** One glob token's regex source and how many characters past it to skip. */
interface GlobToken {
    readonly source: string;
    readonly skip: number;
}

/** Compile the single-star and double-star tokens starting at `index`. */
function starToken(selector: string, index: number): GlobToken {
    if (selector[index + 1] !== "*") {
        return { source: "[^/]*", skip: 0 };
    }
    if (selector[index + 2] === "/") {
        return { source: "(?:[^/]+/)*", skip: 2 };
    }
    return { source: ".*", skip: 1 };
}

/** The regex source and skip for the character at `index`. */
function globToken(selector: string, index: number): GlobToken {
    const char = selector[index]!;
    if (char === "*") {
        return starToken(selector, index);
    }
    if (char === "?") {
        return { source: "[^/]", skip: 0 };
    }
    return { source: char.replace(REGEX_SPECIAL, String.raw`\$&`), skip: 0 };
}

/** Compile a documented glob into an anchored regular expression. */
export function globToRegExp(selector: string): RegExp {
    let source = "";
    let index = 0;
    while (index < selector.length) {
        const token = globToken(selector, index);
        source += token.source;
        index += token.skip + 1;
    }
    // `source` is the compiled pattern (grammar), not data: do not escape it.
    return new RegExp(`^${source}$`, "u");
}

/**
 * True when the repo-relative `file` matches `selector`. An exact selector
 * compares literally; anything carrying glob syntax is compiled and anchored.
 */
export function matchesGlob({
    selector,
    file,
}: {
    selector: string;
    file: string;
}): boolean {
    return globMatcher(selector)(file);
}

/**
 * Compile one selector once for many files: the reusable form of
 * `matchesGlob`, for callers that match a selector against a whole inventory.
 */
export function globMatcher(selector: string): (file: string) => boolean {
    if (!isGlob(selector)) {
        return (file) => selector === file;
    }
    const regex = globToRegExp(selector);
    return (file) => regex.test(file);
}
