// Tests for lib/coverage.mts: the percentage formatter shared by the coverage
// steps. Pure, so no fixtures or runner are needed.
// Run: node --test runtime/lib/coverage.test.mts

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { CommandResult } from "../../lib/proc.mts";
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

interface RecordedRunnerCall {
    cmd: string;
    args: string[];
    cwd?: string;
}

/** A failure result with optional streams and truncation. */
function failureResult({
    stdout = "",
    stderr = "",
    truncated = false,
}: {
    stdout?: string;
    stderr?: string;
    truncated?: boolean;
}): CommandResult {
    return {
        status: 1,
        stdout,
        stderr,
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated,
    };
}

/** A pass result carrying the supplied visible output. */
function passResult({ stdout }: { stdout: string }): CommandResult {
    return {
        status: 0,
        stdout,
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

/** Recording runner that replays one result per call, then the last result. */
function scriptedRunner(outcomes: CommandResult[]): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: RecordedRunnerCall[];
} {
    const calls: RecordedRunnerCall[] = [];
    const runner = (async (input: RecordedRunnerCall) => {
        calls.push(input);
        const outcome =
            outcomes[Math.min(calls.length - 1, outcomes.length - 1)];
        assert.ok(outcome, "a scripted runner needs at least one outcome");
        return outcome;
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

test("runScopedCommand names an empty failure as possibly consumed output", async () => {
    // Arrange
    const root = await makeTempDir("coverage-empty-");
    const { runner } = scriptedRunner([failureResult({})]);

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
    assert.match(outcome.failure ?? "", /failing command: coverage/u);
});

test("runScopedCommand includes the failing command when output exists", async () => {
    // Arrange
    const root = await makeTempDir("coverage-command-");
    const { runner } = scriptedRunner([failureResult({ stdout: "boom" })]);

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage --check",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /boom/u);
    assert.match(outcome.failure ?? "", /failing command: coverage --check/u);
});

test("runScopedCommand reruns an empty node --test failure with a visible reporter", async () => {
    // Arrange
    const root = await makeTempDir("coverage-node-failure-");
    const command = "mkdir -p coverage && node --test 'cli/*.test.mts'";
    const { runner, calls } = scriptedRunner([
        failureResult({}),
        failureResult({
            stdout: "✖ fails here\nAssertionError: Expected 1 to equal 2",
        }),
    ]);

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command,
        runner,
        target: "repo",
    });

    // Assert
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], {
        cmd: "sh",
        args: [
            "-c",
            "mkdir -p coverage && node --test --test-reporter=spec --test-reporter-destination=stdout 'cli/*.test.mts'",
        ],
        cwd: root,
    });
    assert.match(outcome.failure ?? "", /exit 1: no output/u);
    assert.match(
        outcome.failure ?? "",
        /failing command: mkdir -p coverage && node --test 'cli\/\*\.test\.mts'/u,
    );
    assert.match(outcome.failure ?? "", /diagnostic rerun:/u);
    assert.match(outcome.failure ?? "", /✖ fails here/u);
    assert.match(
        outcome.failure ?? "",
        /AssertionError: Expected 1 to equal 2/u,
    );
});

test("runScopedCommand keeps the original failure when the diagnostic rerun passes", async () => {
    // Arrange
    const root = await makeTempDir("coverage-diagnostic-pass-");
    const { runner } = scriptedRunner([
        failureResult({}),
        passResult({ stdout: "all tests passed" }),
    ]);

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
    });

    // Assert
    assert.match(outcome.failure ?? "", /^exit 1: no output/u);
    assert.match(outcome.failure ?? "", /diagnostic rerun: all tests passed/u);
});

test("runScopedCommand leaves a failure with output unblamed", async () => {
    // Arrange — real diagnostics, not a swallowed stream.
    const root = await makeTempDir("coverage-output-");
    const { runner, calls } = scriptedRunner([
        failureResult({ stdout: "boom" }),
    ]);

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
    });

    // Assert
    assert.equal(calls.length, 1, "non-empty output is never rerun");
    assert.match(outcome.failure ?? "", /boom/u);
    assert.doesNotMatch(outcome.failure ?? "", /may have consumed them/u);
    assert.doesNotMatch(outcome.failure ?? "", /diagnostic rerun/u);
});

test("runScopedCommand keeps the truncation label on a failure detail", async () => {
    // Arrange
    const root = await makeTempDir("coverage-truncated-");
    const { runner } = scriptedRunner([
        failureResult({ stdout: "boom", truncated: true }),
    ]);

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
    assert.match(outcome.failure ?? "", /exit 1 \(output truncated\): boom/u);
});

test("runScopedCommand does not rerun a non-node empty failure", async () => {
    // Arrange — a reporter that emitted only spacing.
    const root = await makeTempDir("coverage-space-");
    const { runner, calls } = scriptedRunner([
        failureResult({ stdout: "\n", stderr: " \t" }),
    ]);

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
    assert.equal(calls.length, 1);
    assert.match(outcome.failure ?? "", /no diagnostics captured/u);
    assert.doesNotMatch(outcome.failure ?? "", /diagnostic rerun/u);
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
