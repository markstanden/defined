// Tests for steps/typecheck.mts: the root tsconfig is checked by the image's
// TypeScript. Runner injected, so no host binary is needed here.
// Run: node --test runtime/steps/typecheck.test.mts

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { parseTypecheckDiagnostics, runTypecheckStep } from "./typecheck.mts";
import { cleanupTempDirs, makeTempDir, recordingRunner } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

async function repoWithConfig(config: Record<string, unknown> = {}): Promise<string> {
    const root = await makeTempDir("quality-typecheck-");
    await writeFile(join(root, ".defined.json"), `${JSON.stringify(config)}\n`);
    return root;
}

const TSC_ARGS = [
    "tsc",
    "-p",
    "tsconfig.json",
    "--noEmit",
    "--pretty",
    "false",
    "--incremental",
    "false",
    "--noErrorTruncation",
];

test("runTypecheckStep skips when no root tsconfig is tracked", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.deepEqual(calls, []);
});

test("runTypecheckStep skips when .defined.json disables it", async () => {
    // Arrange
    const repoRoot = await repoWithConfig({ typecheck: { disable: true } });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["tsconfig.json", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.deepEqual(calls, []);
});

test("runTypecheckStep defers to verification in the repair pass", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["tsconfig.json", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.deepEqual(calls, []);
});

test("runTypecheckStep runs tsc with the house arguments in the working root", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const workingRoot = await makeTempDir("quality-typecheck-work-");
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot, scratch: { dir: workingRoot } },
        trackedFiles: ["tsconfig.json", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        { cmd: calls[0]?.cmd, args: calls[0]?.args, cwd: calls[0]?.cwd },
        {
            cmd: "tsc",
            args: TSC_ARGS.slice(1),
            cwd: workingRoot,
        },
    );
});

test("no-fix with repoWritable typechecks in the repo, not a scratch copy", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTypecheckStep({
        ctx: {
            mode: "no-fix",
            repoRoot,
            scratch: { dir: null },
            repoWritable: true,
        },
        trackedFiles: ["tsconfig.json", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]?.cwd, repoRoot);
});

test("runTypecheckStep reports a diagnostic as a structured finding", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner } = recordingRunner({
        tsc: {
            status: 1,
            stdout: "src/a.mts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n",
        },
    });

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["tsconfig.json", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/a.mts",
            line: 3,
            column: 7,
            rule: "TS2322",
            message: "Type 'string' is not assignable to type 'number'.",
        },
    ]);
});

test("runTypecheckStep reports a tsconfig diagnostic as a configuration error", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner } = recordingRunner({
        tsc: {
            status: 1,
            stdout: "tsconfig.json(4,5): error TS5023: Unknown compiler option 'notAnOption'.\n",
        },
    });

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["tsconfig.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.equal(result.errors?.[0]?.kind, "execution");
    assert.match(result.notice ?? "", /TS5023/u);
});

test("runTypecheckStep errors when tsc fails without naming a diagnostic", async () => {
    // Arrange
    const repoRoot = await repoWithConfig();
    const { runner } = recordingRunner({
        tsc: { status: 2, stderr: "tsc exploded\n" },
    });

    // Act
    const result = await runTypecheckStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["tsconfig.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /tsc exploded/u);
});

test("parseTypecheckDiagnostics ignores noise and keeps every finding", () => {
    // Arrange
    const output = [
        "",
        "src/a.mts(1,1): error TS2304: Cannot find name 'x'.",
        "not a diagnostic",
        "src/b.mts(2,3): error TS2322: Type 'a(b,c)' is not assignable.",
        "",
    ].join("\n");

    // Act
    const findings = parseTypecheckDiagnostics({
        output,
        workingRoot: "/repo",
    });

    // Assert
    assert.deepEqual(
        findings.map((f) => [f.file, f.line, f.column, f.rule]),
        [
            ["src/a.mts", 1, 1, "TS2304"],
            ["src/b.mts", 2, 3, "TS2322"],
        ],
    );
    assert.equal(
        findings[1]?.message,
        "Type 'a(b,c)' is not assignable.",
        "a parenthesis inside the message is not a location",
    );
});

test("parseTypecheckDiagnostics makes an absolute path repo-relative", () => {
    // Arrange
    const output =
        "/repo/src/a.mts(5,2): error TS7006: Parameter 'v' implicitly has an 'any' type.\n";

    // Act
    const findings = parseTypecheckDiagnostics({
        output,
        workingRoot: "/repo",
    });

    // Assert
    assert.equal(findings[0]?.file, "src/a.mts");
});
