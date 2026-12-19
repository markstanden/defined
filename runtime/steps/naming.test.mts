// Tests for steps/naming.mts: workflow-filename grammar + consumer rules.
// Runner injected; no host binaries needed.
// Run: node --test runtime/steps/naming.test.mts

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { afterEach, test } from "node:test";

import {
    isValidWorkflowName,
    runNamingStep,
    workflowNameViolations,
} from "./naming.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import { baseCtx, cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import type { CommandResult } from "../../lib/proc.mts";

afterEach(cleanupTempDirs);

type RunInput = { cmd: string; args: string[]; cwd?: string };

/** Records full runner input and maps each shell command to an outcome. */
function recordingRunner(
    outcomes: Record<string, { status: number; out?: string }> = {},
): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: RunInput[];
} {
    const calls: RunInput[] = [];
    const runner = (async (input: RunInput) => {
        calls.push(input);
        const command = input.args[1] ?? input.cmd;
        const outcome = outcomes[command] ?? { status: 0 };
        return {
            status: outcome.status,
            stdout: outcome.out ?? "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

// Why use assertion-in-loop here: both lists express one behaviour — valid
// names are accepted, invalid names are rejected — and the message names the row.
test("isValidWorkflowName enforces <namespace>--<verb>[--<target>]", () => {
    // Arrange
    for (const name of [
        "defined--verify.yml",
        "defined--publish.yml",
        "team--build--web.yml",
        "my-ns--run-tests.yaml",
    ]) {
        // Act & Assert
        assert.ok(isValidWorkflowName({ name }), `${name} should be valid`);
    }

    // Arrange
    for (const name of [
        "ci.yml",
        "defined-verify.yml",
        "Defined--verify.yml",
        "defined--.yml",
        "defined--verify.sh",
        "defined__verify.yml",
    ]) {
        // Act & Assert
        assert.ok(!isValidWorkflowName({ name }), `${name} should be invalid`);
    }
});

test("workflowNameViolations names only the offending workflow files", () => {
    // Act & Assert
    assert.deepEqual(
        workflowNameViolations({
            files: [
                ".github/workflows/defined--verify.yml",
                ".github/workflows/ci.yml",
                "a.sh",
            ],
        }),
        [".github/workflows/ci.yml"],
    );
});

test("runNamingStep skips when there are no workflows and no rules", async () => {
    // Arrange
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: baseCtx,
        trackedFiles: ["a.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("runNamingStep fails on a workflow filename that breaks the grammar", async () => {
    // Arrange
    const { runner } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: baseCtx,
        trackedFiles: [".github/workflows/ci.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /\.github\/workflows\/ci\.yml/u);
    assert.match(result.notice ?? "", /<namespace>--<verb>/u);
});

test("runNamingStep passes when workflow names follow the grammar", async () => {
    // Arrange
    const { runner } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: baseCtx,
        trackedFiles: [
            ".github/workflows/defined--verify.yml",
            ".github/workflows/defined--test.yml",
        ],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("fix mode without an autofix skips (nothing to repair, #65)", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({ naming: { command: "check-names.sh" } })}\n`,
    );
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: [],
        runner,
    });

    // Assert
    // A rules command is verification, not a mutation: repair runs no commands.
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("fix mode runs the autofix only, never the rules command (repair-only, #65)", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({
            naming: { command: "check-names.sh", fix: "fix-names.sh" },
        })}\n`,
    );
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: [],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((c) => c.args[1]),
        ["fix-names.sh"],
    );
});

test("a failing consumer autofix command fails the step", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-fix-fail-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({
            naming: { command: "check-names.sh", fix: "fix-names.sh" },
        })}\n`,
    );
    const { runner } = recordingRunner({
        "fix-names.sh": { status: 1, out: "bad fix" },
    });
    const notes: string[] = [];

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: [],
        runner,
        process: {
            writeStderrLine: ({ line }) => {
                notes.push(line);
            },
        },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        `naming: autofix failed: exit 1 (working root ${root}) — failing command: fix-names.sh`,
    );
    assert.deepEqual(notes, ["defined: command output tail:", "bad fix"]);
});

test("a failing consumer rules command fails the step", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({ naming: { command: "check-names.sh" } })}\n`,
    );
    const { runner } = recordingRunner({
        "check-names.sh": { status: 1, out: "bad name: fooBar" },
    });
    const notes: string[] = [];

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: [],
        runner,
        process: {
            writeStderrLine: ({ line }) => {
                notes.push(line);
            },
        },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        `naming: rules failed: exit 1 (working root ${root}) — failing command: check-names.sh`,
    );
    assert.doesNotMatch(result.notice ?? "", /bad name/u);
    assert.deepEqual(notes, [
        "defined: command output tail:",
        "bad name: fooBar",
    ]);
});

test("no-fix runs the consumer rules in a scratch copy, never the repo", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({ naming: { command: "check-names.sh" } })}\n`,
    );
    await writeFile(`${root}/a.sh`, "#!/usr/bin/env bash\n");
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNamingStep({
            ctx: { ...baseCtx, repoRoot: root, mode: "no-fix", scratch },
            trackedFiles: ["a.sh"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.ok(scratch.dir !== null);
        assert.equal(calls[0]!.cwd, scratch.dir);
        assert.notEqual(calls[0]!.cwd, root);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier runs the workflow grammar but skips the consumer naming.command", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-static-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({ naming: { command: "check-names.sh" } })}\n`,
    );
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, staticTier: true },
        trackedFiles: [".github/workflows/defined--verify.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls.length, 0);
});

test("staticTier still fails a workflow filename that breaks the grammar", async () => {
    // Arrange
    const root = await makeTempDir("quality-naming-static-bad-");
    await writeFile(
        `${root}/.defined.json`,
        `${JSON.stringify({ naming: { command: "check-names.sh" } })}\n`,
    );
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNamingStep({
        ctx: { ...baseCtx, repoRoot: root, staticTier: true },
        trackedFiles: [".github/workflows/ci.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /\.github\/workflows\/ci\.yml/u);
    assert.equal(calls.length, 0);
});
