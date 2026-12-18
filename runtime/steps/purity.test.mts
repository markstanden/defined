// Tests for steps/purity.mts: selection, invocation and result classification.
// Run: node --test runtime/steps/purity.test.mts
//
// The rule semantics themselves are exercised by the baked-rule fixture
// (runtime/purity-fixture.test.mts); these tests pin the step's edge contract:
// skip before invocation, one batch, policy in a staged file, and no silent
// pass.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import {
    applyBaseCommit,
    applyBaseConfig,
    applyBaseFiles,
    applyBaseTreeDir,
    resetBaseCommit,
    resetBaseConfig,
    resetBaseFiles,
    resetBaseTreeDir,
} from "../core/base-session.mts";
import type { DefinedConfig, LegacyMigration } from "../lib/config.mts";
import type { CommandResult } from "../../lib/proc.mts";
import { purityVerdict, runPurityStep } from "./purity.mts";
import {
    cleanupTempDirs,
    makeTempDir,
    recordingRunner,
} from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(resetBaseCommit);
afterEach(resetBaseConfig);
afterEach(resetBaseFiles);
afterEach(resetBaseTreeDir);

async function makeRepo(config: unknown): Promise<string> {
    const dir = await makeTempDir("quality-purity-");
    await writeFile(`${dir}/.defined.json`, `${JSON.stringify(config)}\n`);
    return dir;
}

function eslintResult({
    root,
    status = 0,
    files = [] as string[],
    messages = {} as Record<string, unknown[]>,
    stderr = "",
}: {
    root: string;
    status?: number;
    files?: string[];
    messages?: Record<string, unknown[]>;
    stderr?: string;
}): CommandResult {
    return {
        status,
        stdout: JSON.stringify(
            files.map((file) => ({
                filePath: `${root}/${file}`,
                messages: messages[file] ?? [],
            })),
        ),
        stderr,
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

/**
 * A recording runner that reads the staged policy file at call time. It
 * captures the parsed policy and the path, so a test can prove both what the
 * step sent and that the file was removed afterwards.
 */
function capturingPolicyRunner(
    outcomes: Parameters<typeof recordingRunner>[0] = {},
): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: ReturnType<typeof recordingRunner>["calls"];
    policies: unknown[];
    paths: string[];
} {
    const { runner, calls } = recordingRunner(outcomes);
    const policies: unknown[] = [];
    const paths: string[] = [];
    const capture = (async (input: Parameters<typeof runner>[0]) => {
        const path = input.env?.DEFINED_PURITY_POLICY_FILE;
        if (path !== undefined) {
            paths.push(path);
            policies.push(JSON.parse(readFileSync(path, "utf8")));
        }
        return runner(input);
    }) as typeof runner;
    return { runner: capture, calls, policies, paths };
}

test("purityVerdict reads finding source lines through the injected filesystem", () => {
    // Arrange
    const result = eslintResult({
        root: "/repo",
        status: 1,
        files: ["lib/a.ts"],
        messages: {
            "lib/a.ts": [
                {
                    severity: 2,
                    ruleId: "defined/pure-module",
                    line: 2,
                    column: 1,
                    message: "imports a built-in",
                },
            ],
        },
    });
    const seen: string[] = [];
    const fs = {
        readTextSync: ({ path }: { path: string }) => {
            seen.push(path);
            return "first line\nsecond line\n";
        },
    };

    // Act
    const verdict = purityVerdict({
        result,
        selected: ["lib/a.ts"],
        repoRoot: "/repo",
        fs,
    });

    // Assert
    assert.equal(verdict.status, "fail");
    assert.deepEqual(seen, ["/repo/lib/a.ts"]);
    assert.equal(verdict.errors?.[0]?.source, "second line");
});

test("purity skips in fix mode without loading the policy or invoking ESLint", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["lib/a.ts"] },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /read-only/u);
    assert.equal(calls.length, 0);
});

test("purity skips when .defined.json declares no policy", async () => {
    // Arrange
    const dir = await makeRepo({});
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /not declared/u);
    assert.equal(calls.length, 0);
});

test("purity skips when .defined.json declares only ranked layers", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { layers: [{ rank: 0, selectors: ["lib/**"] }] },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /only ranked layers declared/u);
    assert.equal(calls.length, 0);
});

test("purity reports a stale selector as an error before invoking ESLint", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["lib/missing.ts"] },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /matches no supported file/u);
    assert.equal(calls.length, 0);
});

test("purity drops a stale base pureModules selector after the file moves", async () => {
    // Arrange — the base named the old path; the branch moved it under a glob.
    const dir = await makeRepo({
        purity: { pureModules: ["runtime/core/**"] },
    });
    applyBaseConfig({
        version: "",
        purity: { pureModules: ["runtime/lib/severities.mts"] },
    });
    const { runner, policies } = capturingPolicyRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({
                root: dir,
                files: ["runtime/core/severities.mts"],
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["runtime/core/severities.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual((policies[0] as { pure: string[] }).pure, [
        "runtime/core/severities.mts",
    ]);
});

test("purity names a selector pointing outside the content scope", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["legacy/**"] },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["src/a.mts"],
        scratchFiles: ["src/a.mts", "legacy/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /outside the content scope declared by scope\.include \(e\.g\. "legacy\/a\.mts"\)/u,
    );
    assert.equal(calls.length, 0);
});

test("purity lints the named files on a scan --files run", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/**"] } });
    const { runner, calls } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files: ["src/a.mts"] }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["src/a.mts"],
        scratchFiles: ["lib/a.mts", "src/a.mts"],
        reviewFiles: ["src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls[0]!.args.slice(6), ["src/a.mts"]);
});

test("purity validates the policy against the whole inventory, not the selection", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["legacy/**"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files: ["src/a.mts"] }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["src/a.mts"],
        scratchFiles: ["legacy/a.mts", "src/a.mts"],
        reviewFiles: ["src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("purity flags an impure named module on a scan --files run", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.mts"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/a.mts"],
                messages: {
                    "lib/a.mts": [
                        {
                            ruleId: "defined/pure-module",
                            severity: 2,
                            line: 3,
                            column: 1,
                            message:
                                'imports "node:fs/promises". Move the Node built-in use to the caller.',
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.mts"],
        scratchFiles: ["lib/a.mts"],
        reviewFiles: ["lib/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.file, "lib/a.mts");
    assert.equal(result.errors?.[0]?.rule, "defined/pure-module");
});

test("purity skips a selection with no JS/TS file", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["docs/readme.md"],
        scratchFiles: ["docs/readme.md", "lib/a.ts"],
        reviewFiles: ["docs/readme.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /no JS\/TS file in the selection/u);
    assert.equal(calls.length, 0);
});

test("purity reports a target outside the gated files before invoking ESLint", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/other.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /not in the git scope/u);
    assert.equal(calls.length, 0);
});

/** Write one repo-relative file for the purity cache tests. */
async function writePurityFile(
    root: string,
    rel: string,
    content: string,
): Promise<void> {
    const parent = rel.split("/").slice(0, -1).join("/");
    if (parent !== "") {
        await mkdir(join(root, parent), { recursive: true });
    }
    await writeFile(join(root, rel), content);
}

/** A fake purity ESLint that answers per-file findings for the files it is handed. */
function purityLintRunner({
    root,
    messages = {},
}: {
    root: string;
    messages?: Record<string, unknown[]>;
}): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: string[][];
} {
    const calls: string[][] = [];
    const runner = (async (input: { args: string[]; cwd?: string }) => {
        const files = input.args.slice(6);
        calls.push(files);
        const report = files.map((file) => ({
            filePath: `${root}/${file}`,
            messages: messages[file] ?? [],
        }));
        const hasFindings = report.some((entry) => entry.messages.length > 0);
        return {
            status: hasFindings ? 1 : 0,
            stdout: JSON.stringify(report),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

test("purity runs one ESLint batch over the baked config with the policy in a staged file", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            pureModules: ["lib/**/*.ts"],
            commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
            queries: [{ file: "lib/receipts.mts", name: "readReceipt" }],
        },
    });
    const files = ["lib/a.ts", "lib/receipts.mts", "lib/nested/b.ts"];
    const { runner, calls, policies, paths } = capturingPolicyRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: files,
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.cmd, "eslint");
    assert.deepEqual(call.args.slice(0, 6), [
        "--no-config-lookup",
        "--config",
        `${call.args[2]}`,
        "--format",
        "json",
        "--no-inline-config",
    ]);
    assert.match(call.args[2]!, /purity\.config\.mjs$/u);
    assert.deepEqual(call.args.slice(6), [
        "lib/a.ts",
        "lib/nested/b.ts",
        "lib/receipts.mts",
    ]);
    assert.equal(call.env?.DEFINED_PURITY_POLICY, undefined);
    assert.equal(policies.length, 1);
    const policy = policies[0] as {
        pure: string[];
        cqs: Record<string, unknown>;
    };
    assert.deepEqual(policy.pure, ["lib/a.ts", "lib/nested/b.ts"]);
    assert.deepEqual(Object.keys(policy.cqs), ["lib/receipts.mts"]);
    assert.equal(existsSync(paths[0] ?? ""), false);
});

test("an unchanged purity scope is served from the cache with no ESLint process", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-");
    const ctx = { mode: "no-fix" as const, repoRoot: dir, cacheDir };
    const first = purityLintRunner({ root: dir });
    await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.ts"],
        runner: first.runner,
    });
    const second = purityLintRunner({ root: dir });
    const notes: string[] = [];

    // Act
    const result = await runPurityStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["lib/a.ts"],
        runner: second.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache purity hit=1 miss=0"]);
});

test("a narrowed run keeps untouched purity verdicts warm for the next full run", async () => {
    // Arrange — prime a full clean cache, then flush through a narrowed selection.
    const dir = await makeRepo({ purity: { pureModules: ["lib/**/*.ts"] } });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    await writePurityFile(dir, "lib/b.ts", "export const b = 2;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-narrowed-");
    const ctx = { mode: "no-fix" as const, repoRoot: dir, cacheDir };
    const files = ["lib/a.ts", "lib/b.ts"];
    const full = purityLintRunner({ root: dir });
    await runPurityStep({ ctx, trackedFiles: files, runner: full.runner });
    const narrowed = purityLintRunner({ root: dir });
    await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.ts"],
        scratchFiles: files,
        reviewFiles: ["lib/a.ts"],
        runner: narrowed.runner,
    });
    const notes: string[] = [];
    const second = purityLintRunner({ root: dir });

    // Act — run the whole scope again.
    const result = await runPurityStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: files,
        runner: second.runner,
    });

    // Assert — both verdicts survived the narrowed run.
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache purity hit=2 miss=0"]);
});

test("a cached purity run reports an ESLint failure on a miss", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-failure-");

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir, cacheDir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: { status: 2, stderr: "boom" },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /eslint failed: boom/u);
});

test("editing one purity source re-lints only that file", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["lib/a.ts", "lib/b.ts"] },
    });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    await writePurityFile(dir, "lib/b.ts", "export const b = 2;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-edit-");
    const ctx = { mode: "no-fix" as const, repoRoot: dir, cacheDir };
    const trackedFiles = ["lib/a.ts", "lib/b.ts"];
    await runPurityStep({
        ctx,
        trackedFiles,
        runner: purityLintRunner({ root: dir }).runner,
    });
    await writeFile(join(dir, "lib/a.ts"), "export const a = 11;\n");
    const edited = purityLintRunner({ root: dir });

    // Act
    const result = await runPurityStep({
        ctx,
        trackedFiles,
        runner: edited.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(edited.calls, [["lib/a.ts"]]);
});

test("a new gated JS/TS file changes the purity cache identity", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-inventory-");
    const ctx = { mode: "no-fix" as const, repoRoot: dir, cacheDir };
    await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.ts"],
        runner: purityLintRunner({ root: dir }).runner,
    });
    await writePurityFile(dir, "lib/new.ts", "export const n = 3;\n");
    const second = purityLintRunner({ root: dir });

    // Act
    const result = await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.ts", "lib/new.ts"],
        runner: second.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [["lib/a.ts"]]);
});

test("purity fails with stable diagnostics for each baked-rule finding", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["lib/a.ts"] },
    });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/a.ts"],
                messages: {
                    "lib/a.ts": [
                        {
                            ruleId: "defined/pure-module",
                            severity: 2,
                            line: 14,
                            column: 1,
                            message:
                                'imports "node:fs/promises". Move the Node built-in use to the caller.',
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.length, 1);
    assert.deepEqual(result.errors?.[0], {
        kind: "finding",
        file: "lib/a.ts",
        line: 14,
        column: 1,
        rule: "defined/pure-module",
        message:
            'imports "node:fs/promises". Move the Node built-in use to the caller.',
    });
});

test("purity reports a finding that omits its location and message", async () => {
    // Arrange — a finding with only the rule id: the optional fields fall back.
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/a.ts"],
                messages: {
                    "lib/a.ts": [
                        { ruleId: "defined/pure-module", severity: 2 },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors?.[0], {
        kind: "finding",
        file: "lib/a.ts",
        line: 0,
        column: 0,
        rule: "defined/pure-module",
        message: "",
    });
});

test("purity ignores a message whose severity is neither warning nor error", async () => {
    // Arrange — severity 0 is informational: it is not a verdict and not a fault.
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({
                root: dir,
                files: ["lib/a.ts"],
                messages: {
                    "lib/a.ts": [{ severity: 0, ruleId: "x/info" }],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("purity errors when a file result carries no path", async () => {
    // Arrange — the pathless result proves nothing about the selected file.
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: { status: 0, stdout: JSON.stringify([{ messages: [] }]) },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /no eslint verdict/u);
});

test("purity rejects a valid JSON payload that is not a result array", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: { status: 0, stdout: "{}" },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /unreadable eslint JSON output/u);
});

test("purity treats a parse error as an execution error, not a pass", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/a.ts"],
                messages: {
                    "lib/a.ts": [
                        {
                            ruleId: null,
                            severity: 2,
                            fatal: true,
                            line: 1,
                            column: 5,
                            message: "Parsing error: Unexpected token",
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /parse error/u);
});

test("purity treats an ignored-file warning as an execution error", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const { runner } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({
                root: dir,
                files: ["lib/a.ts"],
                messages: {
                    "lib/a.ts": [
                        {
                            ruleId: null,
                            severity: 1,
                            message:
                                "File ignored because of a matching ignore pattern.",
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /warning/u);
});

test("purity rejects a missing verdict for a selected file", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { pureModules: ["lib/a.ts", "lib/b.ts"] },
    });
    const { runner } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files: ["lib/a.ts"] }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts", "lib/b.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /no eslint verdict for "lib\/b\.ts"/u);
});

test("purity rejects unreadable JSON", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: { status: 0, stdout: "not json" },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /unreadable eslint JSON/u);
});

test("purity rejects a crashed ESLint status", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: { status: 2, stderr: "boom" },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /eslint failed: boom/u);
});

test("purity rejects exit 1 with no parsed findings", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: {
                status: 1,
                stdout: eslintResult({
                    root: dir,
                    status: 1,
                    files: ["lib/a.ts"],
                }).stdout,
            },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /failed without findings/u);
});

test("purity rejects an unexpected ESLint rule id", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: {
                status: 1,
                stdout: eslintResult({
                    root: dir,
                    status: 1,
                    files: ["lib/a.ts"],
                    messages: {
                        "lib/a.ts": [
                            {
                                ruleId: "no-undef",
                                severity: 2,
                                line: 1,
                                column: 1,
                                message: "'x' is not defined.",
                            },
                        ],
                    },
                }).stdout,
            },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /unexpected eslint message/u);
});

test("purity reports a missing eslint binary as an execution error", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const runner = (async () => {
        throw new Error("spawn eslint ENOENT");
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /purity: eslint could not run: spawn eslint ENOENT/u,
    );
});

// Why use ambient-environment here: the test sets TMPDIR itself and restores
// it in finally, so the host value never decides the result
test("purity reports a staging failure when the temp directory is unusable", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = join(dir, "missing");
    const { runner, calls } = recordingRunner();

    try {
        // Act
        const result = await runPurityStep({
            ctx: { mode: "no-fix", repoRoot: dir },
            trackedFiles: ["lib/a.ts"],
            runner,
        });

        // Assert
        assert.equal(result.status, "error");
        assert.match(result.notice ?? "", /could not stage the policy file/u);
        assert.equal(calls.length, 0);
    } finally {
        if (previous === undefined) {
            delete process.env.TMPDIR;
        } else {
            process.env.TMPDIR = previous;
        }
    }
});

test("purity re-reads the policy every run and never replays a stale verdict", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: { queries: [{ file: "lib/a.ts", name: "read" }] },
    });
    await writePurityFile(dir, "lib/a.ts", "export const a = 1;\n");
    const cacheDir = await makeTempDir("quality-purity-cache-policy-");
    const { runner, calls, policies } = capturingPolicyRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files: ["lib/a.ts"] }).stdout,
        },
    });

    const runBoth = async (): Promise<{
        first: Awaited<ReturnType<typeof runPurityStep>>;
        second: Awaited<ReturnType<typeof runPurityStep>>;
    }> => {
        const first = await runPurityStep({
            ctx: { mode: "no-fix", repoRoot: dir, cacheDir },
            trackedFiles: ["lib/a.ts"],
            runner,
        });
        await writeFile(
            `${dir}/.defined.json`,
            JSON.stringify({
                purity: { commands: [{ file: "lib/a.ts", name: "save" }] },
            }),
        );
        const second = await runPurityStep({
            ctx: { mode: "no-fix", repoRoot: dir, cacheDir },
            trackedFiles: ["lib/a.ts"],
            runner,
        });
        return { first, second };
    };

    // Act
    const { first, second } = await runBoth();

    // Assert
    assert.equal(first.status, "pass");
    assert.equal(second.status, "pass");
    assert.equal(calls.length, 2);
    const firstPolicy = policies[0] as { cqs: Record<string, unknown> };
    const secondPolicy = policies[1] as { cqs: Record<string, unknown> };
    assert.deepEqual(firstPolicy.cqs["lib/a.ts"], {
        commands: [],
        queries: ["read"],
    });
    assert.deepEqual(secondPolicy.cqs["lib/a.ts"], {
        commands: ["save"],
        queries: [],
    });
});

test("purity rejects a malformed eslint result with no messages array", async () => {
    // Arrange
    const dir = await makeRepo({ purity: { pureModules: ["lib/a.ts"] } });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.ts"],
        runner: recordingRunner({
            eslint: {
                status: 0,
                stdout: JSON.stringify([{ filePath: `${dir}/lib/a.ts` }]),
            },
        }).runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /malformed eslint result/u);
});

test("purity sorts and dedupes the selected batch deterministically", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            pureModules: ["lib/z.ts", "lib/a.ts"],
            queries: [{ file: "lib/a.ts", name: "readA" }],
        },
    });
    const files = ["lib/z.ts", "lib/a.ts"];
    const { runner, calls } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({
                root: dir,
                files: ["lib/a.ts", "lib/z.ts"],
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: files,
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls[0]!.args.slice(6), ["lib/a.ts", "lib/z.ts"]);
});

test("purity widens a whole-repository run to the declared effect frontier", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/proc.mts": ["subprocess"] },
            },
        },
    });
    const { runner, calls } = recordingRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({
                root: dir,
                files: ["lib/a.mts", "lib/proc.mts"],
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: [
            "lib/a.mts",
            "lib/proc.mts",
            "docs/readme.md",
            "src/x.mts",
        ],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls[0]!.args.slice(6), ["lib/a.mts", "lib/proc.mts"]);
});

test("purity reports an undeclared effect as an adapter finding", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/a.mts": ["subprocess"] },
            },
        },
    });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/a.mts", "lib/pure.mts"],
                messages: {
                    "lib/a.mts": [
                        {
                            ruleId: "defined/effect-adapter",
                            severity: 2,
                            line: 1,
                            column: 1,
                            message:
                                'uses the "fs" effect (imports "node:fs") without declaring it',
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.mts", "lib/pure.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "defined/effect-adapter");
});

test("purity reports an import-direction breach as a boundary finding", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            boundaries: [{ from: ["lib/core/**"], deny: ["lib/infra/**"] }],
        },
    });
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: eslintResult({
                root: dir,
                status: 1,
                files: ["lib/core/use.mts"],
                messages: {
                    "lib/core/use.mts": [
                        {
                            ruleId: "defined/import-boundary",
                            severity: 2,
                            line: 1,
                            column: 1,
                            message:
                                'imports "lib/infra/store.mts", which purity.boundaries forbids from this file',
                        },
                    ],
                },
            }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/core/use.mts", "lib/infra/store.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "defined/import-boundary");
});

test("purity stages a policy larger than one environment string without truncating it", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            boundaries: [{ from: ["lib/core/**"], deny: ["lib/infra/**"] }],
        },
    });
    const from = Array.from(
        { length: 3000 },
        (_, index) => `lib/core/module-${String(index).padStart(4, "0")}.mts`,
    );
    const deny = ["a", "b", "c", "d"].map((name) => `lib/infra/${name}.mts`);
    const { runner, calls, policies } = capturingPolicyRunner({
        eslint: {
            status: 0,
            stdout: eslintResult({ root: dir, files: from }).stdout,
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: [...from, ...deny],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls.length, 1);
    assert.equal(policies.length, 1);
    const staged = policies[0] as { boundaries: Record<string, string[]> };
    assert.equal(Object.keys(staged.boundaries).length, 3000);
    assert.deepEqual(staged.boundaries[from[0]!], deny.sort());
    assert.ok(JSON.stringify(staged).length > 112 * 1024);
});

test("purity names the content scope when an adapter sits outside it", async () => {
    // Arrange
    const dir = await makeRepo({
        purity: {
            effects: { scope: ["**"], allow: { "src/a.mts": ["fs"] } },
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["lib/a.mts"],
        scratchFiles: ["lib/a.mts", "src/a.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /"src\/a\.mts".*outside the content scope declared by scope\.include/u,
    );
    assert.equal(calls.length, 0);
});

const BASE_EFFECTS: Record<string, string> = {
    "lib/io.mts": "/** The declared adapter. */\nexport const io = 1;\n",
    "lib/a.mts":
        'import { readFileSync } from "node:fs";\nexport const value = readFileSync;\n',
};

const STAGED_MIGRATION: LegacyMigration = {
    rule: "defined/effect-adapter",
    from: "off",
    to: "on",
    owner: "Mark",
    ticket: "#1",
    due: "2027-01-01",
};

const STAGED_EFFECTS: DefinedConfig = {
    version: "da183d0cd7b9",
    scope: { include: ["lib/**"] },
    purity: {
        effects: { scope: ["lib/**"], allow: { "lib/io.mts": ["fs"] } },
    },
    legacyCodebase: { migrations: [STAGED_MIGRATION] },
};

/** An adapter-effect finding on `line`, carrying the given source line. */
function effectFinding({
    line,
    message = 'uses the "fs" effect (imports "node:fs") without declaring it',
}: {
    line: number;
    message?: string;
}): Record<string, unknown> {
    return {
        ruleId: "defined/effect-adapter",
        severity: 2,
        line,
        column: 1,
        message,
    };
}

/** Register a materialised base tree and its inventory for this test. */
async function registerBaseTree(
    files: Record<string, string>,
): Promise<string> {
    const dir = await makeTempDir("quality-purity-base-");
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
    }
    applyBaseTreeDir(dir);
    applyBaseFiles(Object.keys(files));
    return dir;
}

/** A runner that answers the working and base ESLint runs separately. */
function stagingRunner({
    repoRoot,
    baseRoot,
    working,
    base,
}: {
    repoRoot: string;
    baseRoot: string;
    working: Record<string, unknown[]>;
    base: Record<string, unknown[]>;
}): typeof import("../../lib/proc.mts").run {
    return (async (input) => {
        const atBase = input.cwd === baseRoot;
        const root = atBase ? baseRoot : repoRoot;
        const messages = atBase ? base : working;
        const files = (input.args ?? []).filter((argument) =>
            argument.endsWith(".mts"),
        );
        const failing = files.some((file) => (messages[file] ?? []).length > 0);
        return {
            status: failing ? 1 : 0,
            stdout: JSON.stringify(
                files.map((file) => ({
                    filePath: `${root}/${file}`,
                    messages: messages[file] ?? [],
                })),
            ),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../../lib/proc.mts").run;
}

/** Materialise the working tree the staged tests judge. */
async function stagedWorkingTree(dir: string): Promise<void> {
    await mkdir(join(dir, "lib"), { recursive: true });
    await writeFile(join(dir, "lib/io.mts"), BASE_EFFECTS["lib/io.mts"]!);
    await writeFile(
        join(dir, "lib/a.mts"),
        [
            "// An insertion above the finding keeps its identity.",
            'import { readFileSync } from "node:fs";',
            "export const value = readFileSync;",
            "",
        ].join("\n"),
    );
}

test("purity grandfathers a base finding by its source line", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: { "lib/a.mts": [effectFinding({ line: 2 })] },
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "pass", result.notice);
    assert.match(result.notice ?? "", /1 base finding\(s\) grandfathered/u);
    assert.equal(result.notices?.[0]?.kind, "migration");
    assert.match(result.notices?.[0]?.message ?? "", /1 in lib\/a\.mts/u);
});

test("a repeated purity run over the same base commit reuses the base-tree findings", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const cacheDir = await makeTempDir("quality-purity-base-cache-");
    applyBaseCommit("base-commit-sha");
    const inner = stagingRunner({
        repoRoot,
        baseRoot,
        working: { "lib/a.mts": [effectFinding({ line: 2 })] },
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });
    const baseRuns: string[] = [];
    const runner = (async (input: Parameters<typeof inner>[0]) => {
        if (input.cwd === baseRoot) {
            baseRuns.push(input.cwd);
        }
        return inner(input);
    }) as typeof inner;
    const ctx = { mode: "no-fix" as const, repoRoot, cacheDir };

    await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Act
    const result = await runPurityStep({
        ctx,
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "pass", result.notice);
    assert.equal(baseRuns.length, 1, "base tree linted once per base commit");
});

test("purity fails a finding the base does not carry", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: {
            "lib/a.mts": [
                effectFinding({ line: 2 }),
                effectFinding({
                    line: 3,
                    message: 'uses the "env" effect without declaring it',
                }),
            ],
        },
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.length, 1);
    assert.equal(result.errors?.[0]?.line, 3);
});

test("purity stops grandfathering once the migration is past due", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ...STAGED_EFFECTS,
        legacyCodebase: {
            migrations: [{ ...STAGED_MIGRATION, due: "2020-01-01" }],
        },
    });
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: { "lib/a.mts": [effectFinding({ line: 2 })] },
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "fail");
    // The expired entry grandfathers nothing, so the finding fails and the
    // useless migration is stale, mirroring the ESLint step.
    assert.deepEqual(
        result.errors?.map((error) => error.rule),
        ["defined/effect-adapter", "legacyCodebase"],
    );
    assert.match(result.notice ?? "", /past due: nothing is grandfathered/u);
});

test("purity fails a migration with no base finding left", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: {},
        base: {},
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "legacyCodebase");
    assert.equal(
        result.errors?.[0]?.message,
        "stale migration defined/effect-adapter: the working run has no base finding left — remove it from .defined.json",
    );
});

test("a branch retires a base purity migration the working config omits", async () => {
    // Arrange — the base staged the rule; the branch drops the entry.
    applyBaseConfig(STAGED_EFFECTS);
    applyBaseFiles(["lib/a.mts", "lib/io.mts"]);
    const repoRoot = await makeRepo({
        scope: STAGED_EFFECTS.scope,
        purity: STAGED_EFFECTS.purity,
    });
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: {},
        base: {},
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert — the retirement is announced, not failed as a stale migration.
    assert.equal(result.status, "pass", result.notice);
    assert.equal(result.errors, undefined);
    assert.deepEqual(result.notices, [
        {
            kind: "migration",
            file: ".defined.json",
            message:
                "retired migration defined/effect-adapter in the working .defined.json — the base revision still carries it until merge",
        },
    ]);
});

test("a retired purity migration leaves a remaining finding unstaged", async () => {
    // Arrange — the branch drops the entry while the finding still exists.
    applyBaseConfig(STAGED_EFFECTS);
    applyBaseFiles(["lib/a.mts", "lib/io.mts"]);
    const repoRoot = await makeRepo({
        scope: STAGED_EFFECTS.scope,
        purity: STAGED_EFFECTS.purity,
    });
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: { "lib/a.mts": [effectFinding({ line: 2 })] },
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert — nothing is grandfathered, and the retirement is still named.
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => error.rule),
        ["defined/effect-adapter"],
    );
    assert.match(result.notice ?? "", /1 finding\(s\)/u);
    assert.equal(result.notices?.[0]?.kind, "migration");
    assert.match(result.notices?.[0]?.message ?? "", /retired migration/u);
});

test("an absent working config keeps the purity migration", async () => {
    // Arrange — no working .defined.json; the base supplies the migration.
    applyBaseConfig(STAGED_EFFECTS);
    applyBaseFiles(["lib/a.mts", "lib/io.mts"]);
    const repoRoot = await makeTempDir("quality-purity-absent-");
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: {},
        base: {},
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert — a missing file is a broken checkout, not a retirement.
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "legacyCodebase");
    assert.doesNotMatch(result.notice ?? "", /retired migration/u);
});

test("purity fails a staged finding with no base tree to derive it from", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const { runner } = recordingRunner({
        eslint: {
            status: 1,
            stdout: JSON.stringify([
                {
                    filePath: `${repoRoot}/lib/a.mts`,
                    messages: [effectFinding({ line: 2 })],
                },
                { filePath: `${repoRoot}/lib/io.mts`, messages: [] },
            ]),
        },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "fail");
    // Nothing is grandfathered: the finding fails, and the migration has no
    // base evidence, so it is stale exactly as an unknown base would be.
    assert.deepEqual(
        result.errors?.map((error) => error.rule),
        ["defined/effect-adapter", "legacyCodebase"],
    );
});

test("purity keeps a narrowed run honest when the base finding is elsewhere", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    await stagedWorkingTree(repoRoot);
    const baseRoot = await registerBaseTree(BASE_EFFECTS);
    const runner = stagingRunner({
        repoRoot,
        baseRoot,
        working: {},
        base: { "lib/a.mts": [effectFinding({ line: 1 })] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        reviewFiles: ["lib/io.mts"],
        runner,
        clock: { todayIso: () => "2026-12-12" },
    });

    // Assert
    assert.equal(result.status, "pass", result.notice);
    assert.match(
        result.notice ?? "",
        /migration defined\/effect-adapter: 0 base finding\(s\) grandfathered/u,
    );
});

test("purity reports a runner that cannot start ESLint", async () => {
    // Arrange
    const repoRoot = await makeRepo(STAGED_EFFECTS);
    const runner = (async () => {
        throw new Error("spawn eslint ENOENT");
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts", "lib/io.mts"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /eslint could not run: spawn eslint ENOENT/u,
    );
});

test("purity skips a selection with no JS/TS file", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        purity: { pureModules: ["lib/a.mts"] },
    });

    // Act
    const result = await runPurityStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/a.mts"],
        reviewFiles: ["docs/readme.md"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /no JS\/TS file in the selection/u);
});
