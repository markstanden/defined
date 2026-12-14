// Tests for lib/coverage.mts: the percentage formatter shared by the coverage
// steps. Pure, so no fixtures or runner are needed.
// Run: node --test runtime/lib/coverage.test.mts

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
    formatPercent,
    normaliseCoveragePath,
    runScopedCommand,
} from "./coverage.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

// Why use assertion-in-loop here: the rows are one behaviour — a round ratio
// keeps one decimal — and the row's ratio rides the assertion message, so a
// failure names the failing row.
test("formatPercent keeps a round percentage at one decimal", () => {
    // Arrange
    const ROUND_RATIOS = [
        { numerator: 70, denominator: 100, expected: "70.0" },
        { numerator: 0, denominator: 100, expected: "0.0" },
        { numerator: 100, denominator: 100, expected: "100.0" },
    ];

    for (const { numerator, denominator, expected } of ROUND_RATIOS) {
        // Act
        const shown = formatPercent({ numerator, denominator });

        // Assert
        assert.equal(shown, expected, `${numerator}/${denominator}`);
    }
});

// Why use assertion-in-loop here: the rows are one behaviour — a ratio just
// under the next minimum floors instead of rounding up — and the row's ratio
// rides the assertion message, so a failure names the failing row.
test("formatPercent floors at four decimals instead of rounding up", () => {
    // Arrange — each ratio is just under a value a rounding formatter would
    // print as meeting the next minimum.
    const FLOORED_RATIOS = [
        { numerator: 1, denominator: 3, expected: "33.3333" },
        { numerator: 899_999, denominator: 1_000_000, expected: "89.9999" },
        { numerator: 724, denominator: 2500, expected: "28.96" },
    ];

    for (const { numerator, denominator, expected } of FLOORED_RATIOS) {
        // Act
        const shown = formatPercent({ numerator, denominator });

        // Assert
        assert.equal(shown, expected, `${numerator}/${denominator}`);
    }
});

test("formatPercent accepts BigInt scaled-decimal counters", () => {
    // Arrange — a Cobertura rate 0.29 is the exact pair 29n / 100n.
    const numerator = 29n;
    const denominator = 100n;

    // Act
    const shown = formatPercent({ numerator, denominator });

    // Assert
    assert.equal(shown, "29.0");
});

test("formatPercent treats a zero denominator as zero percent", () => {
    // Arrange
    const numerator = 0;
    const denominator = 0;

    // Act
    const shown = formatPercent({ numerator, denominator });

    // Assert
    assert.equal(shown, "0.0");
});

test("runScopedCommand names an empty failure as possibly consumed output", async () => {
    // Arrange
    const root = await makeTempDir("coverage-empty-");
    const runner = (async () => ({
        status: 1,
        stdout: "",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /no diagnostics captured/u);
});

test("runScopedCommand points an empty failure at a visible reporter", async () => {
    // Arrange — the reporter swallowed the test output.
    const root = await makeTempDir("coverage-empty-hint-");
    const runner = (async () => ({
        status: 1,
        stdout: "",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /Node: add --test-reporter=spec/u);
});

test("runScopedCommand leaves a failure with output unblamed", async () => {
    // Arrange — real diagnostics, not a swallowed stream.
    const root = await makeTempDir("coverage-output-");
    const runner = (async () => ({
        status: 1,
        stdout: "boom",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /boom/u);
    assert.doesNotMatch(outcome.failure ?? "", /may have consumed them/u);
});

test("runScopedCommand treats whitespace-only output as empty", async () => {
    // Arrange — a reporter that emitted only spacing.
    const root = await makeTempDir("coverage-space-");
    const runner = (async () => ({
        status: 1,
        stdout: "\n",
        stderr: " \t",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /Node: add --test-reporter=spec/u);
});

// Why use assertion-in-loop here: the rows are one behaviour — normalising a
// report path to repo-relative — and the row rides the assertion message.
test("normaliseCoveragePath maps every report path shape to repo-relative", () => {
    // Arrange
    const CASES = [
        { path: "src/a.mts", root: "src", expected: "src/a.mts" },
        { path: "./src/a.mts", root: "src", expected: "src/a.mts" },
        { path: "a.mts", root: "src", expected: "src/a.mts" },
        { path: "file:///repo/src/a.mts", root: "src", expected: "src/a.mts" },
        { path: "/repo/src/a.mts", root: "src", expected: "src/a.mts" },
        { path: "a.mts", root: "", expected: "a.mts" },
    ];

    for (const { path, root, expected } of CASES) {
        // Act
        const normalised = normaliseCoveragePath({
            path,
            root: "/repo",
            coverageRoot: root,
        });

        // Assert
        assert.equal(normalised, expected, `${path} @ root ${root}`);
    }
});
