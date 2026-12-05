// Property laws for escapeRegexPath: the escaped pattern matches its literal
// and no other candidate, and the canary proves the clause can fail. The
// literal examples stay in workflow.test.mts.

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { escapeRegexPath } from "./workflow.mts";

const METACHARS = [
    ".",
    "*",
    "+",
    "?",
    "^",
    "$",
    "{",
    "}",
    "(",
    ")",
    "|",
    "[",
    "]",
    "\\",
    "/",
    "a",
    "B",
    "0",
    "é",
    "\n",
    "\t",
    "\u0000",
    "\u00a0",
];
/** The documented path domain: zero to forty characters drawn from the regex metacharacter set, so every escaping case is reachable. */
const escapedPathArbitrary = fc
    .array(fc.constantFrom(...METACHARS), { maxLength: 40 })
    .map((chars) => chars.join(""));
/** The documented pair domain: two independently escaped paths, so one can be the pattern that must not match the other. */
const escapedPathPair = fc.tuple(escapedPathArbitrary, escapedPathArbitrary);

/** Builds the anchored regex for one escaped path. */
type PatternFor = (literal: string) => RegExp;

const escapedPathPattern: PatternFor = (literal) =>
    new RegExp(`^${escapeRegexPath(literal)}$`, "u");

/**
 * Whether a pattern built by `patternFor` matches the literal itself and no
 * other candidate. Both halves can fail independently: an over-escaped pattern
 * still rejects candidates but stops matching its own path.
 */
function hasMatchedExactlyItsLiteral({
    patternFor,
    expected,
    candidate,
}: {
    patternFor: PatternFor;
    expected: string;
    candidate: string;
}): boolean {
    const pattern = patternFor(expected);
    return (
        pattern.test(expected) &&
        pattern.test(candidate) === (candidate === expected)
    );
}

/** For any escaped path, the pattern matches that literal and no other generated candidate. */
test("escapeRegexPath_ForAnyEscapedPath_MatchesExactlyItsLiteral", () => {
    // The property walks the metacharacter long tail the three literal cases
    // in workflow.test.mts cannot enumerate.
    // Act & Assert
    fc.assert(
        fc.property(escapedPathPair, ([expected, candidate]) => {
            // Act
            const matches = hasMatchedExactlyItsLiteral({
                patternFor: escapedPathPattern,
                expected,
                candidate,
            });

            // Assert
            return matches;
        }),
        { seed: PROPERTY_SEED },
    );
});

test("escapedPathArbitrary_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(escapedPathArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((sample) => sample === ""),
        true,
        "the empty path is reached",
    );
    const reached = [...new Set(samples.join(""))].sort();
    assert.deepEqual(reached, [...new Set(METACHARS)].sort());
});

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

/** An over-escaped pattern: the literal's `+` becomes a literal backslash run. */
const overEscapedPattern: PatternFor = (literal) =>
    new RegExp(`^${escapeRegexPath(literal).replace(/\+/gu, "\\+")}$`, "u");

/** An unescaped pattern: the literal is read as regex source. */
const unescapedPattern: PatternFor = (literal) =>
    new RegExp(`^${literal}$`, "u");

const ESCAPE_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real escape matches its literal",
        expected: true,
        judge: () =>
            hasMatchedExactlyItsLiteral({
                patternFor: escapedPathPattern,
                expected: "a+b",
                candidate: "a+b",
            }),
    },
    {
        because: "an over-escaped pattern stops matching its own literal",
        expected: false,
        judge: () =>
            hasMatchedExactlyItsLiteral({
                patternFor: overEscapedPattern,
                expected: "a+b",
                candidate: "a+b",
            }),
    },
    {
        because: "an under-escaped pattern matches a different candidate",
        expected: false,
        judge: () =>
            hasMatchedExactlyItsLiteral({
                patternFor: unescapedPattern,
                expected: "a+b",
                candidate: "aab",
            }),
    },
];

test("escapeRegexPath_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = ESCAPE_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
