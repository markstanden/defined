// Tests for lib/scoped-command.mts: the shared commands run in the right
// working root and keep failure output out of the report.
// Run: node --test runtime/lib/scoped-command.test.mts

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { CommandResult } from "../../lib/proc.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import { runScopedCommand } from "./scoped-command.mts";

afterEach(cleanupTempDirs);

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

/** Captures the stderr lines a failed command's bounded output reports. */
function recordingProcess(): {
    process: { writeStderrLine: (input: { line: string }) => void };
    lines: string[];
} {
    const lines: string[] = [];
    return {
        process: {
            writeStderrLine: ({ line }) => {
                lines.push(line);
            },
        },
        lines,
    };
}

test("runScopedCommand returns the working root and no failure for a passing command", async () => {
    // Arrange
    const root = await makeTempDir("coverage-command-pass-");
    const { runner, calls } = scriptedRunner([passResult({ stdout: "ok" })]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage --check",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.deepEqual(outcome, {
        workingRoot: root,
        failure: null,
        output: null,
    });
    assert.deepEqual(lines, []);
});

test("runScopedCommand names an empty failure as possibly consumed output", async () => {
    // Arrange
    const root = await makeTempDir("coverage-empty-");
    const { runner } = scriptedRunner([failureResult({})]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(
        outcome.failure,
        `exit 1: no output (working root ${root}) — failing command: coverage — no diagnostics captured; a coverage reporter may have consumed them`,
    );
    assert.equal(outcome.output, null);
    assert.deepEqual(lines, []);
});

test("runScopedCommand keeps output out of the failure summary", async () => {
    // Arrange
    const root = await makeTempDir("coverage-command-");
    const { runner } = scriptedRunner([failureResult({ stdout: "boom" })]);
    const { process } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage --check",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(
        outcome.failure,
        `exit 1 (working root ${root}) — failing command: coverage --check`,
    );
    assert.equal(outcome.output, "boom");
});

test("runScopedCommand writes non-empty failure output to stderr as a bounded tail", async () => {
    // Arrange
    const root = await makeTempDir("coverage-command-stderr-");
    const { runner } = scriptedRunner([failureResult({ stdout: "boom" })]);
    const { process, lines } = recordingProcess();

    // Act
    await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage --check",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.deepEqual(lines, ["defined: command output tail:", "boom"]);
});

test("runScopedCommand filters a failing-tests block out of a long report message", async () => {
    // Arrange
    const root = await makeTempDir("coverage-failing-block-");
    const passing = Array.from(
        { length: 100 },
        (_, index) => `✔ passes ${index + 1}`,
    );
    const stdout = [
        ...passing,
        "✖ failing tests:",
        "test at a.test.mts:1",
        "AssertionError: Expected 1 to equal 2",
    ].join("\n");
    const { runner } = scriptedRunner([failureResult({ stdout })]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(
        outcome.failure,
        `exit 1 (working root ${root}) — failing command: node --test a.test.mts`,
    );
    assert.doesNotMatch(outcome.failure ?? "", /✔ passes/u);
    assert.deepEqual(lines, [
        "defined: command output tail:",
        "✖ failing tests:",
        "test at a.test.mts:1",
        "AssertionError: Expected 1 to equal 2",
    ]);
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
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command,
        runner,
        target: "repo",
        process,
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
    assert.equal(
        outcome.failure,
        `exit 1: no output (working root ${root}) — failing command: ${command} — no diagnostics captured; a coverage reporter may have consumed them`,
    );
    assert.doesNotMatch(outcome.failure ?? "", /fails here/u);
    assert.deepEqual(lines, [
        "defined: diagnostic rerun:",
        "✖ fails here",
        "AssertionError: Expected 1 to equal 2",
    ]);
});

test("runScopedCommand keeps the original failure when the diagnostic rerun passes", async () => {
    // Arrange
    const root = await makeTempDir("coverage-diagnostic-pass-");
    const { runner } = scriptedRunner([
        failureResult({}),
        passResult({ stdout: "all tests passed" }),
    ]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.match(outcome.failure ?? "", /^exit 1: no output/u);
    assert.doesNotMatch(outcome.failure ?? "", /all tests passed/u);
    assert.deepEqual(lines, ["defined: diagnostic rerun:", "all tests passed"]);
});

test("runScopedCommand writes an empty diagnostic rerun as no output", async () => {
    // Arrange
    const root = await makeTempDir("coverage-diagnostic-empty-");
    const { runner } = scriptedRunner([failureResult({}), failureResult({})]);
    const { process, lines } = recordingProcess();

    // Act
    await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.deepEqual(lines, ["defined: diagnostic rerun:", "no output"]);
});

test("runScopedCommand leaves a failure with output unblamed", async () => {
    // Arrange — real diagnostics, not a swallowed stream.
    const root = await makeTempDir("coverage-output-");
    const { runner, calls } = scriptedRunner([
        failureResult({ stdout: "boom" }),
    ]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "node --test a.test.mts",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(calls.length, 1, "non-empty output is never rerun");
    assert.equal(
        outcome.failure,
        `exit 1 (working root ${root}) — failing command: node --test a.test.mts`,
    );
    assert.doesNotMatch(outcome.failure ?? "", /boom/u);
    assert.doesNotMatch(outcome.failure ?? "", /may have consumed them/u);
    assert.doesNotMatch(outcome.failure ?? "", /diagnostic rerun/u);
    assert.deepEqual(lines, ["defined: command output tail:", "boom"]);
});

test("runScopedCommand keeps the truncation label on a failure summary", async () => {
    // Arrange
    const root = await makeTempDir("coverage-truncated-");
    const { runner } = scriptedRunner([
        failureResult({ stdout: "boom", truncated: true }),
    ]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(
        outcome.failure,
        `exit 1 (output truncated) (working root ${root}) — failing command: coverage`,
    );
    assert.deepEqual(lines, ["defined: command output tail:", "boom"]);
});

test("runScopedCommand does not rerun a non-node empty failure", async () => {
    // Arrange — a reporter that emitted only spacing.
    const root = await makeTempDir("coverage-space-");
    const { runner, calls } = scriptedRunner([
        failureResult({ stdout: "\n", stderr: " \t" }),
    ]);
    const { process, lines } = recordingProcess();

    // Act
    const outcome = await runScopedCommand({
        mode: "no-fix",
        repoRoot: root,
        trackedFiles: [],
        command: "coverage",
        runner,
        target: "repo",
        process,
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.match(outcome.failure ?? "", /no diagnostics captured/u);
    assert.doesNotMatch(outcome.failure ?? "", /diagnostic rerun/u);
    assert.deepEqual(lines, []);
});
