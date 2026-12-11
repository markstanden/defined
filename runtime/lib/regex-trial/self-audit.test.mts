// Tests for the census run over this repo: the regex trial kept the detectors
// report-only, so nothing in the gate would notice a new unescaped
// interpolation until a human ran tools/regex-trial/census.sh. This is the one
// runnable check: every fragment that interpolates without the shared escaper
// is a documented table, so a new site fails here.
// Run: node --test runtime/lib/regex-trial/self-audit.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { analyseRegexSites } from "./census.mts";
import { analyseDetectors } from "./detectors.mts";

/** The repo root: this file sits at `runtime/lib/regex-trial/`. */
const ROOT = resolve(import.meta.dirname, "../../..");

/** The tracked sources the census reads, in git order. */
function trackedSources(): string[] {
    return execFileSync(
        "git",
        [
            "ls-files",
            "-z",
            "--",
            "*.ts",
            "*.mts",
            "*.cts",
            "*.js",
            "*.mjs",
            "*.cjs",
        ],
        { cwd: ROOT, encoding: "utf8" },
    )
        .split("\0")
        .filter((path) => path !== "");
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
    ["runtime/lib/glob.mts", "source"],
    ["runtime/steps/naming.mts", "SEGMENT, SEGMENT, SEGMENT"],
    ["runtime/steps/workflow.mts", "String.fromCharCode(0x1b)"],
    ["runtime/steps/workflow.property.test.mts", "literal"],
];

/** Every unescaped interpolation, as `path` and the fragment text. */
function unescapedFindings(): string[] {
    const found = trackedSources().flatMap((path) => {
        const text = readFileSync(join(ROOT, path), "utf8");
        return analyseDetectors(analyseRegexSites({ path, text })).filter(
            (finding) => finding.rule === "unescaped-interpolation",
        );
    });
    return found
        .map(({ path, evidence }) => `${path}\t${evidence}`)
        .sort((left, right) => left.localeCompare(right));
}

test("every unescaped interpolation is a documented exemption", () => {
    // Arrange — a new site is the failure this test exists for.
    const expected = EXEMPT.map(
        ([path, evidence]) => `${path}\t${evidence}`,
    ).sort((left, right) => left.localeCompare(right));

    // Act
    const actual = unescapedFindings();

    // Assert — escape the new site, or add it here with the reason it is a fact.
    assert.deepEqual(actual, expected);
});
