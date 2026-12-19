// Tests for the census run over this repo: the regex trial kept the detectors
// report-only, so nothing in the gate would notice a new unescaped
// interpolation until a human ran tools/regex-trial/census.sh. This is the one
// runnable check: every fragment that interpolates without the shared escaper
// is a documented table, so a new site fails here.
//
// The tree is walked rather than read from git: a no-fix pass runs the suite
// without a usable git context, so a `git ls-files` query fails there and the
// lcov reporter swallows the failure. A deterministic walk is the same
// population without the dependency.
// Run: node --test runtime/core/regex-trial/self-audit.test.mts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { test } from "node:test";

import { regexDensity } from "../../../standards/regex-density.mjs";
import { analyseRegexSites } from "./census.mts";
import { analyseDetectors } from "./detectors.mts";

/** The repo root: this file sits at `runtime/core/regex-trial/`. */
const ROOT = resolve(import.meta.dirname, "../../..");

/** Score one pattern with the house density rule. */
const density = (pattern: string) => regexDensity(pattern).total;

/** The extensions the census reads. */
const SOURCE = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

/** Directories holding dependencies or generated output, never sources. */
const SKIP = new Set([
    "node_modules",
    ".git",
    "coverage",
    "dist",
    "build",
    ".mutation-testing",
]);

/** Codepoint order; never `localeCompare`, whose answer depends on the host. */
function byText(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    return left > right ? 1 : 0;
}

/** Every source file under `dir`, as a repo-relative path, in sorted order. */
function sourceFiles(dir = ROOT, prefix = ""): string[] {
    const entries = readdirSync(dir, { withFileTypes: true }).sort(
        (left, right) => byText(left.name, right.name),
    );
    return entries.flatMap((entry) => {
        const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
            return SKIP.has(entry.name)
                ? []
                : sourceFiles(join(dir, entry.name), path);
        }
        return SOURCE.has(extname(entry.name)) ? [path] : [];
    });
}

/**
 * The documented exemptions, as `path` and the interpolated expression text.
 *
 * Each is a fact about the fragment, not an allowlist of names: two are
 * compiled pattern source, one is data whose character has no regex meaning,
 * and one is the falsification row that proves an unescaped pattern matches a
 * different candidate.
 */
const EXEMPT: ReadonlyArray<readonly [string, string]> = [
    ["runtime/core/glob.mts", "source"],
    ["runtime/steps/naming.mts", "SEGMENT, SEGMENT, SEGMENT"],
    ["runtime/steps/workflow.mts", "String.fromCharCode(0x1b)"],
    ["runtime/steps/workflow.property.test.mts", "literal"],
];

/** Every unescaped interpolation, as `path` and the fragment text. */
function unescapedFindings(): string[] {
    const found = sourceFiles().flatMap((path) => {
        const text = readFileSync(join(ROOT, path), "utf8");
        return analyseDetectors(
            analyseRegexSites({ path, text, density }),
        ).filter((finding) => finding.rule === "unescaped-interpolation");
    });
    return found
        .map(({ path, evidence }) => `${path}\t${evidence}`)
        .sort(byText);
}

test("every unescaped interpolation is a documented exemption", () => {
    // Arrange — a new site is the failure this test exists for.
    const expected = EXEMPT.map(
        ([path, evidence]) => `${path}\t${evidence}`,
    ).sort(byText);

    // Act
    const actual = unescapedFindings();

    // Assert — escape the new site, or add it here with the reason it is a fact.
    assert.deepEqual(actual, expected);
});
