// Tests for steps/eslint.mts: house/repo flat-config linting.
// Runner injected, so no host binaries are needed here.
// Run: node --test runtime/steps/eslint.test.mts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { eslintCacheIdentity, filterEslintFiles, runEslintStep, shellQuote } from "./eslint.mts";
import {
    applyBaseCommit,
    applyBaseFiles,
    applyBaseTreeDir,
    resetBaseCommit,
    resetBaseFiles,
    resetBaseTreeDir,
} from "../core/base-session.mts";
import { ESLINT_EXAMPLE_NAME } from "../core/eslint-config.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import { baseCtx, cleanupTempDirs, makeTempDir, recordingRunner } from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(() => {
    resetBaseCommit();
    resetBaseFiles();
    resetBaseTreeDir();
});

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
    for (const [rel, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, rel)), { recursive: true });
        await writeFile(join(root, rel), content);
    }
}

function houseConfigPath(): string {
    return join(import.meta.dirname, "..", "..", "standards", "eslint.config.mjs");
}

test("filterEslintFiles keeps lintable extensions and drops the rest", () => {
    // Act & Assert
    assert.deepEqual(
        filterEslintFiles({
            files: ["src/a.ts", "b.mts", "c.jsx", "d.json", "e.sh", "f.md", "g.css"],
        }),
        ["src/a.ts", "b.mts", "c.jsx"],
    );
});

test("shellQuote wraps the argument and escapes embedded quotes for sh -c", () => {
    // Act
    const actual = [
        shellQuote({ arg: "plain.ts" }),
        // Each ' becomes close-quote, \' and reopen: the classic sed dance.
        shellQuote({ arg: "it's.ts" }),
        shellQuote({ arg: "a'b'c.ts" }),
    ];

    // Assert
    assert.equal(actual[0], "'plain.ts'");
    assert.equal(actual[1], `'it'\\''s.ts'`);
    assert.equal(actual[2], `'a'\\''b'\\''c.ts'`);
});

test("runEslintStep skips when nothing is lintable", async () => {
    // Arrange
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: baseCtx,
        trackedFiles: ["a.json", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("runEslintStep skips when .defined.json disables it", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-off-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "disable": true } }\n',
        "a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("house config runs the baked config from the scratch root", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-house-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        const call = calls[0]!;
        assert.equal(call.cmd, "eslint");
        assert.equal(call.args[0], "--config");
        assert.match(call.args[1]!, /standards\/eslint\.config\.mjs$/u);
        assert.equal(call.args[2], "--format");
        assert.equal(call.args[3], "json");
        assert.equal(call.args[4], "--no-warn-ignored");
        assert.equal(call.args[5], "--concurrency");
        assert.equal(call.args[6], "auto");
        assert.deepEqual(call.args.slice(7), ["src/a.ts"]);
        // No-fix lints the scratch copy, never the read-only checkout.
        assert.equal(call.cwd, scratch.dir);
        assert.notEqual(call.cwd, root);
        // No override declared: the house config keeps its own default.
        assert.equal(call.env?.DEFINED_ESLINT_COMPLEXITY_MAX, undefined);
        assert.equal(call.env?.DEFINED_ESLINT_COGNITIVE_MAX, undefined);
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix with repoWritable lints in the repo, not a scratch copy", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-repo-writable-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null as string | null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runEslintStep({
            ctx: {
                ...baseCtx,
                repoRoot: root,
                scratch,
                repoWritable: true,
            },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls[0]!.cwd, root);
        assert.equal(scratch.dir, null);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a complexityMax override reaches the house config as an env var", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cx-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "complexityMax": 12 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, "12");
    // An override declared without requireJsdoc must not invent one.
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_REQUIRE_JSDOC, undefined);
});

test("a requireJsdoc override reaches the house config as an env var", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-jsdoc-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "requireJsdoc": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_REQUIRE_JSDOC, "off");
    // complexityMax untouched when only requireJsdoc is declared.
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, undefined);
});

test("a recommended override reaches the house config as an env var", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-rec-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "recommended": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_RECOMMENDED, "off");
    // The other doors stay unset when only recommended is declared.
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, undefined);
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_REQUIRE_JSDOC, undefined);
});

test("a cognitiveComplexityMax override reaches the house config as an env var", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cc-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "cognitiveComplexityMax": 4 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COGNITIVE_MAX, "4");
    // The cyclomatic door stays untouched when only the cognitive one is set.
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, undefined);
});

test("cognitiveComplexityMax false drops the rule via the off sentinel", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cc-off-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "cognitiveComplexityMax": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COGNITIVE_MAX, "off");
});

test("a repo config never receives the cognitive override", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cc-repo-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{ "eslint": { "cognitiveComplexityMax": 7 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        calls[0]!.env?.DEFINED_ESLINT_COGNITIVE_MAX,
        undefined,
        "a repo-owned config governs itself",
    );
});

test("complexityMax false drops the rule via the off sentinel", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cx-off-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "complexityMax": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, "off");
});

test("a repo config never receives the complexity override", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cx-repo-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{ "eslint": { "complexityMax": 7 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX,
        undefined,
        "a repo-owned config governs itself",
    );
});

test("a repo config never receives the requireJsdoc override", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-jsdoc-repo-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{ "eslint": { "requireJsdoc": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root },
        trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        calls[0]!.env?.DEFINED_ESLINT_REQUIRE_JSDOC,
        undefined,
        "a repo-owned config governs itself",
    );
});

test("house config fix mode --fixes only and never re-checks (repair-only, #65)", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair mutation only: one eslint --fix. The lint check runs once in the
    // authoritative no-fix pass (#65).
    assert.deepEqual(
        calls.map((c) => (c.cmd !== "eslint" ? c.cmd : c.args[0])),
        ["--fix"],
    );
    assert.equal(calls[0]!.cwd, root);
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
});

test("fix mode skips eslint when every file has a cached clean verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-clean-");
    await writeTree(root, {
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = ["src/a.ts", "src/b.ts"];
    await runEslintStep({
        ctx,
        trackedFiles,
        runner: lintRunner(new Map()).runner,
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles,
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls, [], "all files cached clean: no eslint --fix");
});

test("fix mode repairs only files without a cached clean verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-dirty-");
    await writeTree(root, {
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = ["src/a.ts", "src/b.ts"];
    await runEslintStep({
        ctx,
        trackedFiles,
        runner: lintRunner(new Map([["src/b.ts", 2]])).runner,
    });
    const calls: string[][] = [];
    const runner = (async (input: { args: string[] }) => {
        calls.push(input.args.filter((arg) => arg.endsWith(".ts")));
        return {
            status: 0,
            stdout: "[]",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runEslintStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles,
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls, [["src/b.ts"]]);
});

test("runEslintStep fix mode caches the post-fix clean verdict so verification lints nothing", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-clean-write-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const scratch = { dir: null as string | null };
    const ctx = { ...baseCtx, repoRoot: root, scratch, cacheDir };
    const fixed = "export const a = 2;\n";
    const fixRunner = (async (input: { cwd?: string }) => {
        const cwd = input.cwd ?? root;
        await writeFile(join(cwd, "src/a.ts"), fixed);
        return {
            status: 0,
            stdout: JSON.stringify([{ filePath: join(cwd, "src/a.ts"), messages: [] }]),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;
    const { runner: verifyRunner, calls } = recordingRunner();
    const notes: string[] = [];
    try {
        await runEslintStep({
            ctx: { ...ctx, mode: "fix" },
            trackedFiles: ["src/a.ts"],
            runner: fixRunner,
        });

        // Act — verification sees the post-fix bytes, not the pre-fix ones
        const verify = await runEslintStep({
            ctx: { ...ctx, notify: (line) => notes.push(line) },
            trackedFiles: ["src/a.ts"],
            runner: verifyRunner,
        });

        // Assert
        assert.equal(verify.status, "pass");
        assert.deepEqual(calls, [], "a clean post-fix verdict is reused");
        assert.deepEqual(notes, ["defined: cache eslint hit=1 miss=0"]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("runEslintStep fix mode caches remaining findings so verification reports them without re-linting", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-findings-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const ctx = { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir };
    const report = JSON.stringify([
        {
            filePath: join(root, "src/a.ts"),
            messages: [
                {
                    ruleId: "house/test",
                    severity: 2,
                    line: 1,
                    column: 1,
                    message: "still broken",
                },
            ],
        },
    ]);
    const fixRunner = (async () => ({
        status: 1,
        stdout: report,
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;
    await runEslintStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner: fixRunner,
    });
    const { runner: verifyRunner, calls } = recordingRunner();

    // Act
    const verify = await runEslintStep({
        ctx,
        trackedFiles: ["src/a.ts"],
        runner: verifyRunner,
    });

    // Assert — verification fails from the cached finding, not a second lint
    assert.equal(verify.status, "fail");
    assert.equal(verify.errors?.[0]?.rule, "house/test");
    assert.equal(verify.errors?.[0]?.message, "still broken");
    assert.deepEqual(calls, []);
});

test("runEslintStep fix mode records no cache entry when the repaired file vanishes", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-vanished-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const ctx = { ...baseCtx, repoRoot: root, cacheDir };
    const fixRunner = (async (input: { cwd?: string }) => {
        const cwd = input.cwd ?? root;
        await rm(join(cwd, "src/a.ts"));
        return {
            status: 0,
            stdout: "[]",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const fix = await runEslintStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner: fixRunner,
    });

    // Assert — no hash means no entry and no manifest write
    assert.equal(fix.status, "pass");
    assert.equal(existsSync(join(cacheDir, "eslint.json")), false);
});

const uncacheableExitOneReports = [
    { scenario: "whose findings list is empty", stdout: "[]" },
    { scenario: "that is unparseable", stdout: "not json" },
];

for (const row of uncacheableExitOneReports) {
    test(`runEslintStep fix mode does not cache an exit-1 report ${row.scenario}`, async () => {
        // Arrange
        const root = await makeTempDir("quality-eslint-fix-cache-unusable-");
        await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
        const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
        const ctx = { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir };
        await runEslintStep({
            ctx: { ...ctx, mode: "fix" },
            trackedFiles: ["src/a.ts"],
            runner: failingRunner(row.stdout),
        });
        const { runner: verifyRunner, calls } = recordingRunner({
            eslint: { status: 1, stdout: row.stdout },
        });

        // Act
        const verify = await runEslintStep({
            ctx,
            trackedFiles: ["src/a.ts"],
            runner: verifyRunner,
        });

        // Assert — verification reruns instead of trusting the repair verdict
        assert.equal(calls.length, 1);
        assert.equal(verify.status, "fail");
    });
}

test("runEslintStep fix mode caches each repaired file's own verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-cache-mixed-");
    await writeTree(root, {
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-fix-cache-");
    const ctx = { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir };
    const report = JSON.stringify([
        {
            filePath: join(root, "src/b.ts"),
            messages: [
                {
                    ruleId: "house/test",
                    severity: 2,
                    line: 1,
                    column: 1,
                    message: "still broken",
                },
            ],
        },
    ]);
    const fixRunner = (async () => ({
        status: 1,
        stdout: report,
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;
    await runEslintStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["src/a.ts", "src/b.ts"],
        runner: fixRunner,
    });
    const { runner: verifyRunner, calls } = recordingRunner();
    const notes: string[] = [];

    // Act
    const verify = await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["src/a.ts", "src/b.ts"],
        runner: verifyRunner,
    });

    // Assert — only the dirty file's finding survives, both files come from cache
    assert.equal(verify.status, "fail");
    assert.deepEqual(
        verify.errors?.map((error) => error.file),
        ["src/b.ts"],
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(notes, ["defined: cache eslint hit=2 miss=0"]);
});

test("fix mode passes when --fix leaves unfixable findings (verification decides, #65)", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-left-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    // eslint --fix exits 1 when findings it cannot fix remain; that is not a
    // repair failure — the no-fix check reports it.
    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner("[]"),
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("a repo config runs through the repo's eslint and writes the house example", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-repo-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": "",
    });
    const notes: string[] = [];
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner,
        process: {
            writeStderrLine: ({ line }) => notes.push(line),
        },
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair runs the repo's own ESLint (sh -c) with --fix, never --config, and
    // no check pass (#65).
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, "sh");
    const command = calls[0]!.args[1]!;
    assert.match(command, /'eslint'/u);
    assert.match(command, /--fix/u);
    assert.doesNotMatch(command, /--config/u);
    assert.match(command, /'eslint\.config\.mjs'/u);
    // The sidecar is the baked house config, byte-for-byte.
    const example = await readFile(join(root, ESLINT_EXAMPLE_NAME), "utf8");
    assert.equal(example, await readFile(houseConfigPath(), "utf8"));
    // ...and it is excluded from the gate's git scope.
    const exclude = await readFile(join(root, ".git/info/exclude"), "utf8");
    assert.match(exclude, /eslint\.config\.defined\.mjs/u);
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /eslint\.config\.defined\.mjs/u);
});

test("repo config in no-fix writes no sidecar and does not notify", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-repo-check-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["eslint.config.mjs", "src/a.ts"],
            runner,
            process: {
                writeStderrLine: () => {
                    throw new Error("no-fix must not notify");
                },
            },
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(existsSync(join(scratch.dir!, ESLINT_EXAMPLE_NAME)), false);
        assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a seeded config runs through the repo's eslint with the env doors", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json":
            '{"version":"deadbeef","seed":["eslintConfig"],"eslint":{"complexityMax":12}}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const notes: string[] = [];
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
        process: {
            writeStderrLine: ({ line }) => notes.push(line),
        },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, "sh");
    const command = calls[0]!.args[1]!;
    assert.match(command, /'eslint'/u);
    assert.match(command, /'eslint\.config\.mjs'/u);
    assert.doesNotMatch(command, /--config/u);
    // The house doors reach the seeded run, so .defined.json still tunes it.
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, "12");
    // The seeded file is the house copy: no example sidecar is written.
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
    assert.deepEqual(notes, []);
});

test("a seeded config removes a stale house example", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-stale-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": `other\n${ESLINT_EXAMPLE_NAME}\n`,
    });
    await writeFile(join(root, ESLINT_EXAMPLE_NAME), "// stale example\n");
    const { runner } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
    const exclude = await readFile(join(root, ".git/info/exclude"), "utf8");
    assert.doesNotMatch(exclude, /eslint\.config\.defined\.mjs/u);
    assert.match(exclude, /other/u);
});

const SEEDED_BOOLEAN_SOURCE =
    "export function selects(flag: boolean): number {\n    if (flag) {\n        return 1;\n    }\n    return 0;\n}\n";

function seededBooleanReport(root: string): string {
    return JSON.stringify([
        {
            filePath: join(root, "src/a.ts"),
            messages: [
                {
                    ruleId: "house/no-boolean-flag",
                    severity: 2,
                    line: 2,
                    column: 11,
                    message: "boolean parameter selects behaviour",
                },
            ],
        },
    ]);
}

test("no-fix seeded config with a drifted config previews with the baked house config", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-drift-");
    await writeTree(root, {
        ".defined.json":
            '{"version":"deadbeef","seed":["eslintConfig"],"eslint":{"complexityMax":12}}\n',
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": SEEDED_BOOLEAN_SOURCE,
    });
    const { runner, calls } = recordingRunner({
        eslint: { status: 1, stdout: seededBooleanReport(root) },
    });

    // Act
    const result = await runEslintStep({
        ctx: {
            ...baseCtx,
            repoRoot: root,
            scratch: { dir: root },
            eslintSeedDriftFiles: ["eslint.config.mjs", "no-boolean-flag.mjs"],
        },
        trackedFiles: [".defined.json", "eslint.config.mjs", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "house/no-boolean-flag");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, "eslint");
    assert.match(calls[0]!.args[1] ?? "", /standards\/eslint\.config\.mjs$/u);
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, "12");
    assert.match(result.notice ?? "", /house config/u);
    assert.deepEqual(result.notices?.[0], {
        kind: "preview",
        message:
            "eslint: seed eslintConfig (eslint.config.mjs, no-boolean-flag.mjs) differs from the gate copy — previewed with the baked house config (run comply to restore)",
    });
});

test("no-fix seeded config with an absent config previews with the baked house config", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-absent-");
    await writeTree(root, {
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": SEEDED_BOOLEAN_SOURCE,
    });
    const { runner, calls } = recordingRunner({
        eslint: { status: 1, stdout: seededBooleanReport(root) },
    });

    // Act
    const result = await runEslintStep({
        ctx: {
            ...baseCtx,
            repoRoot: root,
            scratch: { dir: root },
            eslintSeedDriftFiles: ["eslint.config.mjs"],
        },
        trackedFiles: [".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "house/no-boolean-flag");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, "eslint");
    assert.match(calls[0]!.args[1] ?? "", /standards\/eslint\.config\.mjs$/u);
    assert.equal(result.notices?.[0]?.kind, "preview");
});

test("no-fix seeded config without drift runs the repo's ESLint and emits no preview notice", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-current-");
    await writeTree(root, {
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: {
            ...baseCtx,
            repoRoot: root,
            scratch: { dir: root },
            eslintSeedDriftFiles: [],
        },
        trackedFiles: [".defined.json", "eslint.config.mjs", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.cmd, "sh");
    assert.match(calls[0]!.args[1]!, /'eslint\.config\.mjs'/u);
    assert.equal(result.notices, undefined);
});

test("fix mode keeps the repo's ESLint for a drifted seeded config", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-fix-");
    await writeTree(root, {
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: {
            ...baseCtx,
            repoRoot: root,
            mode: "fix",
            eslintSeedDriftFiles: ["eslint.config.mjs"],
        },
        trackedFiles: [".defined.json", "eslint.config.mjs", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.cmd, "sh");
    assert.match(calls[0]!.args[1]!, /--fix/u);
    assert.equal(result.notices, undefined);
});

test("a second root config beside the seeded one is a policy error", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-conflict-");
    await writeTree(root, {
        "eslint.config.js": "export default [];\n",
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "no-fix" },
        trackedFiles: ["eslint.config.js", "eslint.config.mjs", ".defined.json", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.equal(calls.length, 0, "the conflict is decided before any run");
    assert.match(result.notice ?? "", /seed names eslintConfig/u);
    assert.match(result.notice ?? "", /eslint\.config\.js/u);
});

test("check mode reports each finding with its rule (verification pass)", async () => {
    // Arrange
    const dir = await makeTempDir("quality-eslint-findings-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const report = JSON.stringify([
        {
            filePath: join(dir, "src/a.ts"),
            messages: [
                {
                    ruleId: "regexp/no-super-linear-move",
                    severity: 2,
                    line: 3,
                },
            ],
        },
    ]);

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner(report),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 finding\(s\) \(house config\)/u);
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/a.ts",
            line: 3,
            column: 0,
            rule: "regexp/no-super-linear-move",
            message: "",
        },
    ]);
});

test("a finding keeps its column and message", async () => {
    // Arrange
    const dir = await makeTempDir("quality-eslint-column-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const report = JSON.stringify([
        {
            filePath: join(dir, "src/a.ts"),
            messages: [
                {
                    ruleId: "x/y",
                    severity: 2,
                    line: 3,
                    column: 7,
                    message: "boom",
                },
            ],
        },
    ]);

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner(report),
    });

    // Assert
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/a.ts",
            line: 3,
            column: 7,
            rule: "x/y",
            message: "boom",
        },
    ]);
});

test("two findings in one file are grouped and both reported", async () => {
    // Arrange — the cache path groups diagnostics per file, so a second
    // finding for the same file appends to that file's verdict.
    const root = await makeTempDir("quality-eslint-group-");
    await writeTree(root, { "a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-group-cache-");
    const runner = (async (options: { cwd?: string }) => ({
        status: 1,
        stdout: JSON.stringify([
            {
                filePath: join(options.cwd ?? "", "a.ts"),
                messages: [
                    { ruleId: "test/one", severity: 2, line: 1 },
                    { ruleId: "test/two", severity: 2, line: 2 },
                ],
            },
        ]),
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir },
        trackedFiles: ["a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => error.rule),
        ["test/one", "test/two"],
    );
});

test("a cached lint run reports an execution crash as an error", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cache-crash-");
    await writeTree(root, { "a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-cache-crash-dir-");
    const { runner } = recordingRunner({
        eslint: { status: 2, stderr: "boom" },
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir },
        trackedFiles: ["a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /config\/parse error/u);
});

test("a cached lint run fails when exit 1 carries no parseable findings", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cache-unparseable-");
    await writeTree(root, { "a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-cache-unparseable-dir-");
    const { runner } = recordingRunner({
        eslint: { status: 1, stdout: "not json", stderr: "eslint output" },
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir },
        trackedFiles: ["a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /lint failed/u);
});

test("exit 2 is a config/parse error, distinct from a finding", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-config-err-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const { runner } = recordingRunner({
        eslint: { status: 2, stderr: "boom" },
    });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "error");
        assert.match(result.notice ?? "", /config\/parse error \(house config\)/u);
        assert.doesNotMatch(result.notice ?? "", /finding\(s\)/u);
        assert.deepEqual(result.errors, [
            {
                kind: "execution",
                message: "eslint: config/parse error (house config): boom",
            },
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

function crashRunner(
    result: Partial<import("../../lib/proc.mts").CommandResult>,
): typeof import("../../lib/proc.mts").run {
    return (async () => ({
        status: 0,
        stdout: "",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
        ...result,
    })) as typeof import("../../lib/proc.mts").run;
}

test("a signalled eslint run reports the crash and the heap tail", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-oom-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = [
        "<--- Last few GCs --->",
        "[12345:0x1234] 90001 ms: Mark-Compact 4095.0 (4100.0) -> 4094.0 (4100.0) MB",
        "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
    ].join("\n");
    const runner = crashRunner({ status: null, signal: "SIGKILL", stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "error");
        const notice = result.notice ?? "";
        assert.match(notice, /crashed \(house config\)/u);
        assert.match(notice, /SIGKILL/u);
        assert.match(notice, /heap exhausted/u);
        assert.match(notice, /JavaScript heap out of memory/u);
        assert.doesNotMatch(notice, /config\/parse error/u);
        assert.ok(Buffer.byteLength(notice) < 500, `notice is ${notice.length}`);
    } finally {
        cleanupScratch(scratch);
    }
});

test("an abort exit with a heap tail is a crash, not a config error", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-abort-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const runner = crashRunner({
        status: 134,
        stderr: "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
    });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.equal(result.status, "error");
        assert.match(notice, /crashed \(house config\)/u);
        assert.match(notice, /heap exhausted/u);
        assert.doesNotMatch(notice, /config\/parse error/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a crashed eslint run keeps a bounded tail, not the first line", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-tail-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const filler = Array.from({ length: 40 }, (_, i) => `gc line ${i + 1} ${"x".repeat(200)}`);
    const stderr = [
        "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
        ...filler,
        "9: 0x7ce41a63ea76 [node]",
    ].join("\n");
    const runner = crashRunner({ status: null, signal: "SIGABRT", stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /JavaScript heap out of memory/u);
        assert.doesNotMatch(notice, /gc line 1\b/u);
        assert.match(notice, /\.\.\./u);
        assert.ok(Buffer.byteLength(notice) < 500);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a timed-out eslint run says it timed out", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-timeout-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const runner = crashRunner({ status: null, timedOut: true });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "error");
        const notice = result.notice ?? "";
        assert.match(notice, /crashed \(house config\): timed out/u);
        assert.doesNotMatch(notice, /config\/parse error/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a crashed fix pass reports the crash cause", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-crash-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const runner = crashRunner({
        status: null,
        signal: "SIGABRT",
        stderr: "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /fix failed \(house config\): crashed \(killed by SIGABRT, heap exhausted\)/u,
    );
});

test("a config error in the fix pass keeps the config label", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-fix-config-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const runner = crashRunner({ status: 2, stderr: "boom" });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /fix failed \(house config\): config\/parse error: boom/u);
});

test("a cancelled eslint run says it was cancelled", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cancelled-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const runner = crashRunner({ status: null, cancelled: true });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.match(result.notice ?? "", /crashed \(house config\): cancelled/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("an eslint run that never exited says so", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-noexit-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const runner = crashRunner({ status: null, stderr: "spawn ENOENT" });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /crashed \(house config\): did not exit/u);
        assert.match(notice, /spawn ENOENT/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a multibyte tail is bounded by bytes without splitting a character", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cjk-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = Array.from({ length: 40 }, (_, i) => `堆栈 ${i + 1} ${"字".repeat(80)}`).join(
        "\n",
    );
    const runner = crashRunner({ status: null, signal: "SIGKILL", stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.ok(Buffer.byteLength(notice) < 500);
        assert.doesNotMatch(notice, /\uFFFD/u);
        assert.match(notice, /字/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a missing config dependency names the package, not a stack tail", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-missing-dep-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const scratch = { dir: null };
    const stderr = [
        "Oops! Something went wrong! :(",
        "",
        "ESLint: 10.15.0",
        "",
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@eslint/js' imported from /repo/eslint.config.mjs",
        ...Array.from({ length: 12 }, (_, i) => `    at frame ${i + 1}`),
    ].join("\n");
    const runner = crashRunner({ status: 2, stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["eslint.config.mjs", ".defined.json", "src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /ERR_MODULE_NOT_FOUND/u);
        assert.match(notice, /@eslint\/js/u);
        assert.match(notice, /seed eslintConfig/u);
        assert.doesNotMatch(notice, /at frame 12/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a config crash names the error line above the stack", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-syntax-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = [
        "Oops! Something went wrong! :(",
        "",
        "ESLint: 10.15.0",
        "",
        "SyntaxError: Unexpected token ';'",
        ...Array.from({ length: 12 }, (_, i) => `    at frame ${i + 1}`),
    ].join("\n");
    const runner = crashRunner({ status: 2, stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /config\/parse error \(house config\)/u);
        assert.match(notice, /SyntaxError: Unexpected token ';'/u);
        assert.ok(Buffer.byteLength(notice) < 500);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a heap line outside the tail window is kept", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-anchor-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = [
        "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
        ...Array.from({ length: 8 }, (_, i) => `at frame ${i + 1}`),
    ].join("\n");
    const runner = crashRunner({ status: null, signal: "SIGABRT", stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /JavaScript heap out of memory/u);
        assert.match(notice, /at frame 8/u);
        assert.doesNotMatch(notice, /at frame 1\b/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("an over-long heap line still names the heap exhaustion", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-longheap-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const heap = `FATAL ERROR: ${"x".repeat(400)} JavaScript heap out of memory`;
    const runner = crashRunner({
        status: null,
        signal: "SIGABRT",
        stderr: heap,
    });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        const notice = result.notice ?? "";
        assert.match(notice, /heap exhausted/u);
        assert.match(notice, /JavaScript heap out of memory/u);
        assert.ok(Buffer.byteLength(notice) < 500);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a stale example is removed when the repo has no config", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-stale-");
    await writeTree(root, {
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": `other\n${ESLINT_EXAMPLE_NAME}\n`,
    });
    await writeFile(join(root, ESLINT_EXAMPLE_NAME), "// stale example\n");
    const { runner } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
    const exclude = await readFile(join(root, ".git/info/exclude"), "utf8");
    assert.doesNotMatch(exclude, /eslint\.config\.defined\.mjs/u);
    assert.match(exclude, /other/u);
});

function failingRunner(stdout: string): typeof import("../../lib/proc.mts").run {
    return (async () => ({
        status: 1,
        stdout,
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;
}

test("a finding without a rule id or line still counts", async () => {
    // Arrange
    const dir = await makeTempDir("quality-eslint-nofields-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const report = JSON.stringify([
        { filePath: join(dir, "src/a.ts"), messages: [{ severity: 2 }] },
    ]);

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner(report),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "parse error");
});

test("every finding is reported without truncation", async () => {
    // Arrange
    const dir = await makeTempDir("quality-eslint-many-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const messages = Array.from({ length: 7 }, (_, i) => ({
        ruleId: "regexp/x",
        severity: 2,
        line: i + 1,
    }));
    const report = JSON.stringify([{ filePath: join(dir, "src/a.ts"), messages }]);

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner(report),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /7 finding\(s\)/u);
    assert.equal(result.errors?.length, 7);
});

// Why use assertion-in-loop here: each malformed report is one row of the
// same fallback behaviour, and the assertion message names the failing row.
test("unparseable, empty, malformed and warning-only reports fall back", async () => {
    // Arrange
    const dir = await makeTempDir("quality-eslint-fallbacks-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const cases = [
        { stdout: "not json", re: /lint failed \(house config\): not json/u },
        { stdout: "", re: /lint failed \(house config\): no output/u },
        { stdout: "{}", re: /lint failed/u },
        {
            stdout: JSON.stringify([{ filePath: "x", messages: "no" }]),
            re: /lint failed/u,
        },
        {
            stdout: JSON.stringify([{ filePath: 1, messages: [] }]),
            re: /lint failed/u,
        },
        { stdout: JSON.stringify([null]), re: /lint failed/u },
        {
            stdout: JSON.stringify([
                {
                    filePath: "x",
                    messages: [{ severity: 1, ruleId: "w", line: 1 }],
                },
            ]),
            re: /lint failed/u,
        },
    ];
    for (const { stdout, re } of cases) {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
            trackedFiles: ["src/a.ts"],
            runner: failingRunner(stdout),
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.match(result.notice ?? "", re);
    }
});

test("the example is written without exclusion when there is no git dir", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-nogit-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const notes: string[] = [];
    const { runner } = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner,
        process: {
            writeStderrLine: ({ line }) => notes.push(line),
        },
    });

    // Assert
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), true);
    assert.doesNotMatch(notes[0]!, /git\/info\/exclude/u);
});

test("an existing exclude file without a trailing newline stays well formed", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-sep-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": "foo",
    });
    const { runner } = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner,
        process: { writeStderrLine: () => {} },
    });

    // Assert
    const exclude = await readFile(join(root, ".git/info/exclude"), "utf8");
    assert.equal(exclude, `foo\n${ESLINT_EXAMPLE_NAME}\n`);
});

test("the example write and exclusion are idempotent across runs", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-idem-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": "",
    });
    const notes: string[] = [];
    const ctx = { mode: "fix" as const, repoRoot: root };
    const trackedFiles = ["eslint.config.mjs", "src/a.ts"];

    // Act
    for (let run = 0; run < 2; run += 1) {
        await runEslintStep({
            ctx,
            trackedFiles,
            runner: recordingRunner().runner,
            process: {
                writeStderrLine: ({ line }) => notes.push(line),
            },
        });
    }

    // Assert
    assert.equal(notes.length, 2);
    assert.match(notes[0]!, /added it to \.git\/info\/exclude/u);
    assert.doesNotMatch(notes[1]!, /git\/info\/exclude/u);
});

test("prune leaves an exclude file without the entry untouched", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-prune-");
    await writeTree(root, {
        "src/a.ts": "export const a = 1;\n",
        ".git/info/exclude": "other\n",
    });
    const { runner } = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(await readFile(join(root, ".git/info/exclude"), "utf8"), "other\n");
});

/**
 * A fake eslint that emits a JSON report for the files in `findings`, keyed by
 * repo-relative path, and records the file list each call was handed. Lets a
 * test drive per-file cache hits and misses without a real binary.
 */
function lintRunner(findings: Map<string, number>): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: string[][];
} {
    const calls: string[][] = [];
    const runner = (async (options: { args: string[]; cwd?: string }) => {
        // args: --config <cfg> --format json --no-warn-ignored --concurrency auto <files...>
        const files = options.args.slice(7);
        calls.push(files);
        const report = files
            .filter((file) => findings.has(file))
            .map((file) => ({
                filePath: join(options.cwd ?? "", file),
                messages: [
                    {
                        ruleId: "test/rule",
                        severity: 2,
                        line: findings.get(file),
                    },
                ],
            }));
        return {
            status: report.length > 0 ? 1 : 0,
            stdout: JSON.stringify(report),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

test("an unchanged scope is served from the eslint cache with no process", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cache-hit-");
    await writeTree(root, {
        "a.ts": "export const a = 1;\n",
        "b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const notes: string[] = [];
    const findings = new Map([
        ["a.ts", 1],
        ["b.ts", 2],
    ]);
    const first = lintRunner(findings);

    // Act — first run primes the cache and lints both files
    const r1 = await runEslintStep({
        ctx,
        trackedFiles: ["a.ts", "b.ts"],
        runner: first.runner,
    });

    // Assert
    assert.equal(r1.status, "fail");
    assert.deepEqual(first.calls, [["a.ts", "b.ts"]]);

    // Act — second run over the same unchanged scope
    const second = lintRunner(findings);
    const r2 = await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["a.ts", "b.ts"],
        runner: second.runner,
    });

    // Assert — every file is served from the cache
    assert.equal(r2.status, "fail");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(r2.errors, r1.errors);
    assert.deepEqual(notes, ["defined: cache eslint hit=2 miss=0"]);
});

test("a narrowed run keeps untouched eslint verdicts warm for the next full run", async () => {
    // Arrange — prime a full clean cache, then flush through a narrowed selection.
    const root = await makeTempDir("quality-eslint-cache-narrowed-");
    await writeTree(root, {
        "a.ts": "export const a = 1;\n",
        "b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const findings = new Map<string, number>();
    const full = lintRunner(findings);
    await runEslintStep({
        ctx,
        trackedFiles: ["a.ts", "b.ts"],
        runner: full.runner,
    });
    const narrowed = lintRunner(findings);
    await runEslintStep({
        ctx,
        trackedFiles: ["a.ts"],
        scratchFiles: ["a.ts", "b.ts"],
        runner: narrowed.runner,
    });
    const notes: string[] = [];
    const second = lintRunner(findings);

    // Act — run the whole scope again.
    const result = await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["a.ts", "b.ts"],
        runner: second.runner,
    });

    // Assert — both verdicts survived the narrowed run.
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache eslint hit=2 miss=0"]);
});

test("editing one file re-lints only that file", async () => {
    // Arrange — prime the cache, then edit one file
    const root = await makeTempDir("quality-eslint-cache-edit-");
    await writeTree(root, {
        "a.ts": "export const a = 1;\n",
        "b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };

    await runEslintStep({
        ctx,
        trackedFiles: ["a.ts", "b.ts"],
        runner: lintRunner(new Map()).runner,
    });

    await writeFile(join(root, "a.ts"), "export const a = 11;\n");
    const edited = lintRunner(new Map([["a.ts", 3]]));

    // Act
    const result = await runEslintStep({
        ctx,
        trackedFiles: ["a.ts", "b.ts"],
        runner: edited.runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(edited.calls, [["a.ts"]], "only the edited file is re-run");
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["a.ts"],
    );
});

test("a changed effective config invalidates every entry", async () => {
    // Arrange — prime the cache, then change the effective config
    const root = await makeTempDir("quality-eslint-cache-ident-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "complexityMax": 12 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = [".defined.json", "src/a.ts"];

    await runEslintStep({
        ctx,
        trackedFiles,
        runner: lintRunner(new Map()).runner,
    });
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "complexityMax": 14 } }\n',
    });
    const changed = lintRunner(new Map());

    // Act
    await runEslintStep({ ctx, trackedFiles, runner: changed.runner });

    // Assert
    assert.deepEqual(changed.calls, [["src/a.ts"]], "new identity: all miss");
});

test("a changed cognitiveComplexityMax invalidates every entry", async () => {
    // Arrange — prime the cache, then change the effective cognitive door
    const root = await makeTempDir("quality-eslint-cache-cog-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "cognitiveComplexityMax": 12 } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = [".defined.json", "src/a.ts"];

    await runEslintStep({
        ctx,
        trackedFiles,
        runner: lintRunner(new Map()).runner,
    });
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "cognitiveComplexityMax": 14 } }\n',
    });
    const changed = lintRunner(new Map());

    // Act
    await runEslintStep({ ctx, trackedFiles, runner: changed.runner });

    // Assert
    assert.deepEqual(changed.calls, [["src/a.ts"]], "new identity: all miss");
});

test("a changed recommended override invalidates every entry", async () => {
    // Arrange — prime the cache, then flip the recommended override
    const root = await makeTempDir("quality-eslint-cache-rec-");
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "recommended": false } }\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = [".defined.json", "src/a.ts"];

    await runEslintStep({
        ctx,
        trackedFiles,
        runner: lintRunner(new Map()).runner,
    });
    await writeTree(root, {
        ".defined.json": '{ "eslint": { "recommended": true } }\n',
    });
    const changed = lintRunner(new Map());

    // Act
    await runEslintStep({ ctx, trackedFiles, runner: changed.runner });

    // Assert
    assert.deepEqual(changed.calls, [["src/a.ts"]], "new identity: all miss");
});

test("the cache identity covers the rule module as well as the config", () => {
    // Arrange — a rule-module edit changes the house config's behaviour while
    // `eslint.config.mjs` stays byte-identical.
    const config = { version: "" };
    const parts = { toolHash: "tool", configHash: "config", config };
    const before = eslintCacheIdentity({ ...parts, ruleHash: "rule-v1" });
    const after = eslintCacheIdentity({ ...parts, ruleHash: "rule-v2" });

    // Act & Assert
    assert.notEqual(after, before, "a rule-module edit must be a new identity");
});

test("a repo config bypasses the eslint cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cache-bypass-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const notes: string[] = [];

    // Arrange — both runs take the uncached repo-config path
    const first = recordingRunner();
    const second = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner: first.runner,
    });

    // Assert
    assert.equal(first.calls.length, 1, "each run still spawns");

    // Act — second run
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1, "each run still spawns");

    // Assert
    assert.deepEqual(notes, [], "no cache metric when bypassed");
});

test("a seeded config uses the eslint cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-cache-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const tracked = ["eslint.config.mjs", ".defined.json", "src/a.ts"];
    const first = recordingRunner();
    await runEslintStep({
        ctx,
        trackedFiles: tracked,
        runner: first.runner,
    });
    const second = recordingRunner();
    const notes: string[] = [];

    // Act
    const result = await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: tracked,
        runner: second.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache eslint hit=2 miss=0"]);
});

const SEEDED_CACHE_INPUTS = [
    { file: "eslint.config.mjs", content: "export default [{ rules: {} }];\n" },
    { file: "package.json", content: '{"name":"changed"}\n' },
    {
        file: "package-lock.json",
        content: '{"lockfileVersion":3,"packages":{}}\n',
    },
];

for (const row of SEEDED_CACHE_INPUTS) {
    test(`editing ${row.file} invalidates cached seeded-config verdicts`, async () => {
        // Arrange
        const root = await makeTempDir("quality-eslint-seeded-edit-");
        const initial: Record<string, string> = {
            "eslint.config.mjs": "export default [];\n",
            "package.json": "{}\n",
            "package-lock.json": "{}\n",
            ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
            "src/a.ts": "export const a = 1;\n",
        };
        await writeTree(root, initial);
        const cacheDir = await makeTempDir("quality-eslint-cache-");
        const ctx = {
            ...baseCtx,
            repoRoot: root,
            scratch: { dir: root },
            cacheDir,
        };
        const tracked = Object.keys(initial);
        await runEslintStep({
            ctx,
            trackedFiles: tracked,
            runner: recordingRunner().runner,
        });
        await writeFile(join(root, row.file), row.content);
        const second = recordingRunner();

        // Act
        await runEslintStep({
            ctx,
            trackedFiles: tracked,
            runner: second.runner,
        });

        // Assert
        assert.equal(second.calls.length, 1);
    });
}

test("changing a seeded config override invalidates cached verdicts", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-override-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        ".defined.json":
            '{"version":"deadbeef","seed":["eslintConfig"],"eslint":{"complexityMax":10}}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const tracked = ["eslint.config.mjs", ".defined.json", "src/a.ts"];
    await runEslintStep({
        ctx,
        trackedFiles: tracked,
        runner: recordingRunner().runner,
    });
    await writeTree(root, {
        ".defined.json":
            '{"version":"deadbeef","seed":["eslintConfig"],"eslint":{"complexityMax":12}}\n',
    });
    const second = recordingRunner();

    // Act
    await runEslintStep({
        ctx,
        trackedFiles: tracked,
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1);
});

test("a seeded config absent from the working root bypasses the cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-missing-cache-");
    await writeTree(root, {
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const tracked = [".defined.json", "src/a.ts"];
    const notes: string[] = [];
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: tracked,
        runner: recordingRunner().runner,
    });
    const second = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: tracked,
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1, "each run still spawns");
    assert.deepEqual(notes, [], "no cache metric when bypassed");
});

test("a seeded config with a relative import outside its seeded files bypasses the cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-seeded-relative-");
    await writeTree(root, {
        "eslint.config.mjs": 'import helper from "./helper.mjs";\nexport default helper;\n',
        ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
        "src/a.ts": "export const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const tracked = ["eslint.config.mjs", ".defined.json", "src/a.ts"];
    const notes: string[] = [];
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: tracked,
        runner: recordingRunner().runner,
    });
    const second = recordingRunner();

    // Act
    await runEslintStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: tracked,
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1, "each run still spawns");
    assert.deepEqual(notes, [], "no cache metric when bypassed");
});

test("cached and uncached eslint runs agree on the verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-cache-agree-");
    await writeTree(root, {
        "a.ts": "export const a = 1;\n",
        "b.ts": "export const b = 2;\n",
    });
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const findings = new Map([["a.ts", 5]]);

    // Act — a cached run
    const cached = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir },
        trackedFiles: ["a.ts", "b.ts"],
        runner: lintRunner(findings).runner,
    });

    // Act — the same scope with no cache
    const uncached = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["a.ts", "b.ts"],
        runner: lintRunner(findings).runner,
    });

    // Assert — both paths reach the same verdict
    assert.equal(cached.status, uncached.status);
    assert.deepEqual(cached.errors, uncached.errors);
});

test("a repo config check command asks for JSON and quiet ignores", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-repo-json-");
    await writeTree(root, {
        "eslint.config.mjs": "export default [];\n",
        "src/a.ts": "export const a = 1;\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, mode: "no-fix" },
        trackedFiles: ["eslint.config.mjs", "src/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const command = calls[0]!.args[1]!;
    assert.match(command, /'--format' 'json'/u);
    assert.match(command, /'--no-warn-ignored'/u);
    assert.doesNotMatch(command, /--fix/u);
    assert.doesNotMatch(command, /--concurrency/u);
});

test("findings default missing message fields and ignore warnings", async () => {
    // Arrange — an error message with no optional fields, and a warning.
    const root = await makeTempDir("quality-eslint-defaults-");
    await writeTree(root, { "a.ts": "export const a = 1;\n" });
    const cacheDir = await makeTempDir("quality-eslint-defaults-cache-");
    const runner = (async (options: { cwd?: string }) => ({
        status: 1,
        stdout: JSON.stringify([
            {
                filePath: join(options.cwd ?? "", "a.ts"),
                messages: [
                    { severity: 2, message: "boom" },
                    { severity: 1, ruleId: "warn/only", message: "warning" },
                ],
            },
        ]),
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root }, cacheDir },
        trackedFiles: ["a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "a.ts",
            line: 0,
            column: 0,
            rule: "parse error",
            message: "boom",
        },
    ]);
});

test("a config crash detail prefers the error line over the stack", async () => {
    // Arrange — status 2 with an error line buried in a stack.
    const root = await makeTempDir("quality-eslint-error-line-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = [
        "    at loadConfig (eslint.config.mjs:1:1)",
        "TypeError: Cannot read properties of undefined",
        "    at moreStack (eslint.config.mjs:2:2)",
    ].join("\n");
    const runner = crashRunner({ status: 2, stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.match(result.notice ?? "", /TypeError/u);
        assert.doesNotMatch(result.notice ?? "", /moreStack/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("an exit at the signal floor is a crash, not a config error", async () => {
    // Arrange
    const root = await makeTempDir("quality-eslint-signal-floor-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const runner = crashRunner({ status: 128, stderr: "died" });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.match(result.notice ?? "", /crashed/u);
        assert.doesNotMatch(result.notice ?? "", /config\/parse error/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a crash anchors a heap line that sits outside the bounded tail", async () => {
    // Arrange — the heap marker is followed by more than the tail budget.
    const root = await makeTempDir("quality-eslint-heap-anchor-");
    await writeTree(root, { "src/a.ts": "export const a = 1;\n" });
    const scratch = { dir: null };
    const stderr = [
        "FATAL ERROR: Reached heap limit Allocation failed",
        ...Array.from({ length: 400 }, (_value, index) => `stack line ${index}`),
    ].join("\n");
    const runner = crashRunner({ status: null, signal: "SIGKILL", stderr });
    try {
        // Act
        const result = await runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch },
            trackedFiles: ["src/a.ts"],
            runner,
        });

        // Assert
        assert.match(result.notice ?? "", /Reached heap limit/u);
    } finally {
        cleanupScratch(scratch);
    }
});

// --- ESLint toggle migrations: the per-finding base set --------------------

interface FakeFinding {
    file: string;
    line: number;
    column: number;
    rule: string;
}

/** A runner that answers the base-tree lint and the working lint separately. */
function migrationRunner({
    baseDir,
    base,
    working,
}: {
    baseDir: string;
    base: FakeFinding[];
    working: FakeFinding[];
}) {
    const calls: Array<{ cwd?: string; args: string[] }> = [];
    const runner = (async (input: { cwd?: string; args?: string[] }) => {
        calls.push({ cwd: input.cwd, args: input.args ?? [] });
        const findings = input.cwd === baseDir ? base : working;
        const byFile = new Map<string, FakeFinding[]>();
        for (const finding of findings) {
            byFile.set(finding.file, [...(byFile.get(finding.file) ?? []), finding]);
        }
        const report = [...byFile.entries()].map(([file, entries]) => ({
            filePath: join(input.cwd ?? "", file),
            messages: entries.map((entry) => ({
                severity: 2,
                ruleId: entry.rule,
                line: entry.line,
                column: entry.column,
                message: "boolean parameter selects behaviour",
            })),
        }));
        return {
            status: findings.length > 0 ? 1 : 0,
            stdout: JSON.stringify(report),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

function migrationConfig({
    rule = "house/no-boolean-flag",
    due = "2026-12-31",
    owner = "mark",
}: {
    rule?: string;
    due?: string;
    owner?: string;
} = {}): string {
    return JSON.stringify({
        legacyCodebase: {
            migrations: [
                {
                    rule,
                    from: "off",
                    to: "on",
                    owner,
                    ticket: "#200",
                    due,
                },
            ],
        },
    });
}

/** A working file whose legacy finding is its third line. */
const LEGACY_SOURCE = "export const a = 1;\nexport const b = 2;\n    if (legacy) {\n";

/** The same file with two lines inserted above the legacy finding (line 5). */
const SHIFTED_SOURCE =
    "// one\n// two\nexport const a = 1;\nexport const b = 2;\n    if (legacy) {\n";

/** The legacy finding third and a second flag ninth. */
const TWO_FLAGS_SOURCE =
    "export const a = 1;\nexport const b = 2;\n    if (legacy) {\n\n\n\n\n\n    if (other) {\n";

async function migrationRepo(config: string, source = "export const a = 1;\n"): Promise<string> {
    const root = await makeTempDir("quality-eslint-migration-");
    await writeTree(root, {
        ".defined.json": `${config}\n`,
        "src/a.mts": source,
    });
    return root;
}

test("a base flag is grandfathered by its migration", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), LEGACY_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [legacy],
        working: [legacy],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base finding\(s\) grandfathered/u);
    assert.deepEqual(result.notices, [
        {
            kind: "migration",
            file: ".defined.json",
            message:
                "migration house/no-boolean-flag: 1 base finding(s) grandfathered in 1 file(s) — 1 in src/a.mts, due 2026-12-31",
        },
    ]);
});

test("an insertion above a legacy finding keeps it grandfathered", async () => {
    // Arrange — the same source line, two lines lower down.
    const root = await migrationRepo(migrationConfig(), SHIFTED_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const rule = "house/no-boolean-flag";
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [{ file: "src/a.mts", line: 3, column: 11, rule }],
        working: [{ file: "src/a.mts", line: 5, column: 11, rule }],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base finding\(s\) grandfathered/u);
});

test("editing the legacy line fails and carries the source line", async () => {
    // Arrange — the finding's own line changed, so the debt was touched.
    const root = await migrationRepo(
        migrationConfig(),
        "export const a = 1;\nexport const b = 2;\n    if (legacy || other) {\n",
    );
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const rule = "house/no-boolean-flag";
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [{ file: "src/a.mts", line: 3, column: 11, rule }],
        working: [{ file: "src/a.mts", line: 3, column: 11, rule }],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors
            ?.filter((error) => error.rule === "house/no-boolean-flag")
            .map((error) => [error.rule, error.source]),
        [["house/no-boolean-flag", "    if (legacy || other) {"]],
    );
});

test("a second identical copy fails once the base count is used up", async () => {
    // Arrange — one legacy finding at the base, the same line twice now.
    const root = await migrationRepo(
        migrationConfig(),
        "export const a = 1;\nexport const b = 2;\n    if (legacy) {\n    if (legacy) {\n",
    );
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const rule = "house/no-boolean-flag";
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [{ file: "src/a.mts", line: 3, column: 11, rule }],
        working: [
            { file: "src/a.mts", line: 3, column: 11, rule },
            { file: "src/a.mts", line: 4, column: 11, rule },
        ],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => error.line),
        [4],
    );
});

test("a new flag beside a grandfathered one fails", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), TWO_FLAGS_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [legacy],
        working: [legacy, { ...legacy, line: 9 }],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.line]),
        [["house/no-boolean-flag", 9]],
    );
    assert.match(result.errors?.[0]?.source ?? "", /if \(other\)/u);
});

test("a flag in a new file fails", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), LEGACY_SOURCE);
    await writeTree(root, {
        "src/new.mts": "// new\n// file\n    if (legacy) {\n",
    });
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [legacy],
        working: [{ ...legacy, file: "src/new.mts" }],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/new.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    const newFileFinding = result.errors?.find((error) => error.file === "src/new.mts");
    assert.equal(newFileFinding?.rule, "house/no-boolean-flag");
});

test("a past-due migration grandfathers nothing", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig({ due: "2026-12-09" }), LEGACY_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [legacy],
        working: [legacy],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /past due/u);
});

test("a migration with no finding left is a stale finding", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig());
    const baseDir = await makeTempDir("quality-eslint-base-");
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [],
        working: [],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => [error.file, error.rule]),
        [[".defined.json", "legacyCodebase"]],
    );
    assert.equal(
        result.errors?.[0]?.message,
        "stale migration house/no-boolean-flag: the working run has no base finding left — remove it from .defined.json",
    );
});

test("a migration with no owner is a config error", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig({ owner: "" }));

    // Act & Assert
    await assert.rejects(
        runEslintStep({
            ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
            trackedFiles: ["src/a.mts"],
            runner: migrationRunner({
                baseDir: root,
                base: [],
                working: [],
            }).runner,
            clock: { todayIso: () => "2026-12-10" },
        }),
        /owner/u,
    );
});

test("cached findings are still filtered through the base set", async () => {
    // Arrange — prime the cache with both findings
    const root = await migrationRepo(migrationConfig(), TWO_FLAGS_SOURCE);
    const cacheDir = await makeTempDir("quality-eslint-cache-");
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    await runEslintStep({
        ctx,
        trackedFiles: ["src/a.mts"],
        runner: migrationRunner({
            baseDir,
            base: [legacy],
            working: [legacy, { ...legacy, line: 9 }],
        }).runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Arrange — every working file is served from the cache
    const second = migrationRunner({
        baseDir,
        base: [legacy],
        working: [legacy, { ...legacy, line: 9 }],
    });

    // Act
    const result = await runEslintStep({
        ctx,
        trackedFiles: ["src/a.mts"],
        runner: second.runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.line]),
        [["house/no-boolean-flag", 9]],
    );
});

test("a repeated run over the same base commit reuses the base-tree findings", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), LEGACY_SOURCE);
    const cacheDir = await makeTempDir("quality-eslint-base-cache-");
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseCommit("base-commit-sha");
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    await runEslintStep({
        ctx,
        trackedFiles: ["src/a.mts"],
        runner: migrationRunner({
            baseDir,
            base: [legacy],
            working: [legacy],
        }).runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    const second = migrationRunner({
        baseDir,
        base: [legacy],
        working: [legacy],
    });

    // Act
    const result = await runEslintStep({
        ctx,
        trackedFiles: ["src/a.mts"],
        runner: second.runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "base and working findings both cached");
});

test("a migration with no registered base tree lints no base tree", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), LEGACY_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    const { runner, calls } = migrationRunner({
        baseDir,
        base: [],
        working: [legacy],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        calls.map((call) => call.cwd),
        [root],
    );
});

test("a base-tree lint crash is an execution error", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig());
    const baseDir = await makeTempDir("quality-eslint-base-");
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const runner = (async (input: { cwd?: string }) =>
        input.cwd === baseDir
            ? {
                  status: 2,
                  stdout: "",
                  stderr: "TypeError: boom",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              }
            : {
                  status: 0,
                  stdout: "[]",
                  stderr: "",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /base-tree lint failed/u);
});

test("a base-tree lint with no parseable finding is an execution error", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig());
    const baseDir = await makeTempDir("quality-eslint-base-");
    applyBaseFiles(["src/a.mts"]);
    applyBaseTreeDir(baseDir);
    const runner = (async (input: { cwd?: string }) =>
        input.cwd === baseDir
            ? {
                  status: 1,
                  stdout: "not json",
                  stderr: "",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              }
            : {
                  status: 0,
                  stdout: "[]",
                  stderr: "",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /base-tree lint failed/u);
});

test("a narrowed scope leaves a base finding to the whole run", async () => {
    // Arrange
    const root = await migrationRepo(migrationConfig(), LEGACY_SOURCE);
    const baseDir = await makeTempDir("quality-eslint-base-");
    await writeTree(baseDir, { "src/a.mts": LEGACY_SOURCE });
    const legacy = {
        file: "src/a.mts",
        line: 3,
        column: 11,
        rule: "house/no-boolean-flag",
    };
    applyBaseFiles(["src/a.mts", "src/b.mts"]);
    applyBaseTreeDir(baseDir);
    const { runner } = migrationRunner({
        baseDir,
        base: [legacy],
        working: [],
    });

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["src/a.mts"],
        scratchFiles: ["src/a.mts", "src/b.mts"],
        runner,
        clock: { todayIso: () => "2026-12-10" },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /0 base finding\(s\) grandfathered/u);
});

test("a finding for an unreadable file reports no source line", async () => {
    // Arrange — the linted file is gone from the working tree.
    const dir = await makeTempDir("quality-eslint-missing-source-");
    await writeTree(dir, { "src/a.ts": "export const a = 1;\n" });
    const report = JSON.stringify([
        {
            filePath: join(dir, "src/gone.ts"),
            messages: [{ ruleId: "x/y", severity: 2, line: 3, message: "boom" }],
        },
    ]);

    // Act
    const result = await runEslintStep({
        ctx: { ...baseCtx, repoRoot: dir, scratch: { dir } },
        trackedFiles: ["src/a.ts"],
        runner: failingRunner(report),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.source, undefined);
});
