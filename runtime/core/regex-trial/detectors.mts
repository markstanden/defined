// core/regex-trial/detectors.mts — the R1–R4 candidates, report-only.
//
// Each detector judges census records, never source text: the census has
// already parsed the file, so a detector is a pure decision over facts. The
// trial runs these report-only; none of them gates anything until the operator
// adopts a rule after the P3 comparison.
//
// Public surface:
//   analyseDetectors(sites) — every candidate finding, in site order.
//
// R1 `unescaped-interpolation`: an interpolated RegExp constructor whose
// interpolated expression is not passed through the shared escaper. A template
// span and a whole non-template argument (a concatenation, a variable) are
// judged alike; a hand-rolled replace is still a finding: the point is one
// tested escaper, not any local patch.
//
// R2 (regex outside a grammar home) is a measurement, not a finding: the census
// already reports `named`, and shipping inline counts come from the summary.
//
// R3 `word-alternation`: a literal whose group holds four or more literal-word
// branches and which is used for membership (`.test`). That grammar is a list
// in disguise; a `Set` or table is testable one entry per row. The detector
// sees the call site only: a list bound to a constant and tested elsewhere
// reads as `usage: "other"`, so a zero finding count is not proof of absence.
//
// R4 `multi-capture-extraction`: a literal with two or more capture groups used
// to extract rather than to test. Each extra field is another decision in one
// literal; the finding is a review lead, not a verdict — a fixed wire format
// (an lcov `DA` line, a YAML field) can be clearer as a two-group literal, and
// P1's hand classification is what settled it.

import type { RegexSite } from "./census.mts";

/** The candidate rule ids this module reports. */
export type DetectorRule =
    "unescaped-interpolation" | "word-alternation" | "multi-capture-extraction";

/** One report-only candidate finding. */
export interface DetectorFinding {
    /** Which candidate rule fired. */
    readonly rule: DetectorRule;
    /** Repo-relative file path. */
    readonly path: string;
    /** 1-based line of the site. */
    readonly line: number;
    /** The fact that made the rule fire. */
    readonly evidence: string;
}

/** A shared escaper call — an export of `regex-escape.mts`; a hand-rolled
 * replace or boundary is still a finding. */
const ESCAPE_CALL =
    /^\s*(?:(?:escape|sanitize)\w*regex\w*|\w*regex(?:escape|sanitize)\w*|identifierPattern)\s*\(/iu;

/** The fewest literal-word branches a group needs to be a list in disguise. */
const WORD_LIST_MIN = 4;

/** One literal-word branch. */
const WORD = /^[A-Za-z_]\w*$/u;

/** A group's own prefix (`?:`, `?=`, `?<name>`, …), stripped before splitting. */
const GROUP_PREFIX = /^\?(?:[:=!]|<[^>]*>)/u;

/** Judge every census site; findings keep site order. */
export function analyseDetectors(
    sites: readonly RegexSite[],
): DetectorFinding[] {
    return sites.flatMap((site) => findingsFor(site));
}

/** The findings one site earns. */
function findingsFor(site: RegexSite): DetectorFinding[] {
    const findings: DetectorFinding[] = [];
    if (site.form === "constructor" && site.interpolated) {
        const unescaped = site.fragments.filter(
            (fragment) => !ESCAPE_CALL.test(fragment),
        );
        if (unescaped.length > 0) {
            findings.push(
                finding(site, "unescaped-interpolation", unescaped.join(", ")),
            );
        }
    }
    if (site.form === "literal" && site.usage === "test") {
        const words = wordAlternatives(site.pattern);
        if (words !== null) {
            findings.push(finding(site, "word-alternation", words.join("|")));
        }
    }
    if (
        site.form === "literal" &&
        site.usage === "extract" &&
        site.captures >= 2
    ) {
        findings.push(
            finding(
                site,
                "multi-capture-extraction",
                `${site.captures} captures`,
            ),
        );
    }
    return findings;
}

/** Build one finding from the site's location and the rule's evidence. */
function finding(
    site: RegexSite,
    rule: DetectorRule,
    evidence: string,
): DetectorFinding {
    return { rule, path: site.path, line: site.line, evidence };
}

/** The widest four-or-more all-word group's branches, or null. */
function wordAlternatives(pattern: string): string[] | null {
    let best: string[] | null = null;
    for (const body of groupBodies(pattern)) {
        const branches = splitAlternatives(body.replace(GROUP_PREFIX, ""));
        const isList =
            branches.length >= WORD_LIST_MIN &&
            branches.every((branch) => WORD.test(branch));
        if (isList && (best === null || branches.length > best.length)) {
            best = branches;
        }
    }
    return best;
}

/** Escape/class scan state shared by the pattern scanners. */
interface ScanCursor {
    readonly inClass: boolean;
    readonly escaped: boolean;
}

/** The cursor after skipping one character, or null when it is not skipped. */
function skippedCursor(
    pattern: string,
    index: number,
    cursor: ScanCursor,
): ScanCursor | null {
    if (cursor.escaped) {
        return { inClass: cursor.inClass, escaped: false };
    }
    const character = pattern[index];
    if (cursor.inClass) {
        return character === "]" ? { inClass: false, escaped: false } : cursor;
    }
    if (character === "\\") {
        return { inClass: false, escaped: true };
    }
    if (character === "[") {
        return { inClass: true, escaped: false };
    }
    return null;
}

/** Every parenthesised group body in the pattern, innermost included. */
function groupBodies(pattern: string): string[] {
    const bodies: string[] = [];
    let cursor: ScanCursor = { inClass: false, escaped: false };
    for (let index = 0; index < pattern.length; index += 1) {
        const skipped = skippedCursor(pattern, index, cursor);
        if (skipped !== null) {
            cursor = skipped;
            continue;
        }
        if (pattern[index] !== "(") {
            continue;
        }
        const close = matchingParen(pattern, index);
        if (close !== -1) {
            bodies.push(pattern.slice(index + 1, close));
        }
    }
    return bodies;
}

/** The index of the `)` matching the `(` at `open`, or -1. */
function matchingParen(pattern: string, open: number): number {
    let cursor: ScanCursor = { inClass: false, escaped: false };
    let depth = 0;
    for (let index = open; index < pattern.length; index += 1) {
        const skipped = skippedCursor(pattern, index, cursor);
        if (skipped !== null) {
            cursor = skipped;
            continue;
        }
        if (pattern[index] === "(") {
            depth += 1;
        } else if (pattern[index] === ")" && (depth -= 1) === 0) {
            return index;
        }
    }
    return -1;
}

/** Split a group body on its top-level alternations. */
function splitAlternatives(body: string): string[] {
    const branches: string[] = [];
    let cursor: ScanCursor = { inClass: false, escaped: false };
    let depth = 0;
    let start = 0;
    for (let index = 0; index < body.length; index += 1) {
        const skipped = skippedCursor(body, index, cursor);
        if (skipped !== null) {
            cursor = skipped;
            continue;
        }
        const character = body[index];
        if (character === "(") {
            depth += 1;
        } else if (character === ")") {
            depth -= 1;
        } else if (character === "|" && depth === 0) {
            branches.push(body.slice(start, index));
            start = index + 1;
        }
    }
    branches.push(body.slice(start));
    return branches;
}
