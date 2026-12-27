// Tests for comply.mts: the orchestrator's pass loop, two-verb flows and exit
// contract. The heavy tool/setup logic lives in the step modules and
// setup.mts, each tested separately — here we drive the wiring with fakes.
// Run: node --test runtime/comply.test.mts

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    acquireComplyLock,
    ALL_CONSUMER_COMMAND_RESOURCES,
    cancellableRunner,
    CONSUMER_COMMAND_RESOURCES,
    createContextOrExit,
    DEFAULT_CONCURRENCY,
    DYNAMIC_STEP_IDS,
    main,
    printUsage,
    prepareRun,
    resolveConcurrency,
    resolveRunAuditDeps,
    guardFailure,
    reviewFilesInput,
    runExplain,
    runAudit,
    runGate,
    runParsed,
    runPass,
    runReflect,
    type RunParsedDeps,
    runSmoke,
    SCOPED_STEP_IDS,
    selectReviewFiles,
    settleExit,
    STATIC_STEP_IDS,
    STEP_IDS,
    STEP_PLAN,
    timingIdentityFor,
    WHOLE_REPO_STEP_IDS,
} from "./comply.mts";
import { parseCommand } from "./core/argv.mts";
import { trackedFiles } from "../lib/git.mts";
import { auditReport } from "./lib/audit-wiring.mts";
import type { Environment } from "./lib/adapters/env.mts";
import type { ProcessHost } from "./lib/adapters/process.mts";
import { STEP_IDS as EXPLAIN_STEP_IDS } from "./lib/explain-topics.mts";
import type { AcquireLockResult, LockInfo } from "./lib/lock.mts";
import type { RatchetSession } from "./lib/ratchet-run.mts";
import { failed, passed, type StepResult } from "./core/step-result.mts";
import type { GateResult } from "./core/report.mts";
import { createTimings, parseTimingLines, type Timings } from "./lib/timings.mts";
import type { SetupCheck } from "./setup.mts";
import type { CommandResult } from "../lib/proc.mts";

type PassResult = Map<string, StepResult>;

function fakeProcess(overrides: Partial<ProcessHost> = {}): ProcessHost {
    const noop = (): void => undefined;
    return {
        writeStderrLine: noop,
        writeStdoutLine: noop,
        cwd: () => "/repo",
        argv: () => ["node", "comply"],
        pid: () => 1,
        setExitCode: noop,
        onSignal: noop,
        offSignal: noop,
        ...overrides,
    };
}

function fakeEnvironment(overrides: Partial<Environment> = {}): Environment {
    return {
        read: () => undefined,
        all: () => ({}),
        tmpdir: () => "/tmp",
        homedir: () => "/home",
        cpuModel: () => "Test CPU",
        logicalCores: () => 8,
        ...overrides,
    };
}

function fakeStep(id: string, result: StepResult): { id: string; run: () => Promise<StepResult> } {
    return { id, run: async () => result };
}

function zeroCommandResult(): CommandResult {
    return {
        status: 0,
        stdout: "",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

function commandStep(
    id: string,
    command: { cmd: string; args: string[] },
): {
    id: string;
    run: (ctx: { runner?: typeof import("../lib/proc.mts").run }) => Promise<StepResult>;
} {
    return {
        id,
        run: async (ctx) => {
            await ctx.runner!({ ...command, cwd: "/repo" });
            return passed({});
        },
    };
}

function cleanSetup(): SetupCheck {
    return {
        files: [
            { name: ".editorconfig", status: "present" },
            { name: "Directory.Build.props", status: "present" },
        ],
        agents: "present",
        drift: [],
    };
}

function allGreen(): PassResult {
    return new Map([
        ["node", passed({ notice: "ok" })],
        ["shell", passed({})],
    ]);
}

function oneFail(): PassResult {
    return new Map([
        ["node", passed({})],
        ["workflow", failed({ notice: "actionlint failed" })],
    ]);
}

/** Parse the single JSON line the gate is contracted to print. */
function parsePrinted(printed: string[]): GateResult {
    assert.equal(printed.length, 1, "exactly one JSON line on stdout");
    return JSON.parse(printed[0]!) as GateResult;
}

test("runPass initialises then records every step in order", async () => {
    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [fakeStep("node", passed({})), fakeStep("shell", failed({}))],
    });

    // Assert
    assert.deepEqual(
        [...results].map(([id, r]) => [id, r.status]),
        [
            ["node", "pass"],
            ["shell", "fail"],
        ],
    );
});

test("runPass forwards the mode to each step", async () => {
    // Arrange
    const modes: string[] = [];

    // Act
    const results = await runPass({
        mode: "fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            {
                id: "probe",
                run: async ({ mode }) => {
                    modes.push(mode);
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(modes, ["fix"]);
    assert.equal(results.get("probe")?.status, "pass");
});

test("runPass_recordsAThrownStepAsAnErrorAndContinues", async () => {
    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            {
                id: "broken",
                run: async () => {
                    throw new Error("cannot run 'tool': not found");
                },
            },
            fakeStep("after", passed({})),
        ],
    });

    // Assert
    assert.equal(results.get("broken")?.status, "error");
    assert.deepEqual(results.get("broken")?.errors, [
        { kind: "execution", message: "cannot run 'tool': not found" },
    ]);
    assert.equal(results.get("after")?.status, "pass");
});

test("runPass_withTimings_recordsEachStepUnderItsMode", async () => {
    // Arrange
    const labels: string[] = [];
    const timings: Timings = { record: (label) => labels.push(label) };

    // Act
    await runPass({
        mode: "fix",
        repoRoot: "/repo",
        files: [],
        timings,
        steps: [fakeStep("node", passed({})), fakeStep("shell", passed({}))],
    });

    // Assert
    assert.deepEqual(labels, ["fix/node", "fix/shell"]);
});

for (const row of [
    { mode: "fix" as const, label: "formatter/fix/prettier" },
    { mode: "no-fix" as const, label: "formatter/no-fix/prettier" },
]) {
    test(`runPass times prettier under the ${row.mode} formatter label`, async () => {
        // Arrange
        const labels: string[] = [];
        const timings: Timings = { record: (label) => labels.push(label) };
        const runner = (async () => zeroCommandResult()) as typeof import("../lib/proc.mts").run;

        // Act
        await runPass({
            mode: row.mode,
            repoRoot: "/repo",
            files: [],
            timings,
            steps: [
                commandStep("node", {
                    cmd: "prettier",
                    args: ["--check"],
                }),
            ],
            runner,
        });

        // Assert
        assert.deepEqual(labels, [`${row.mode}/node`, row.label]);
    });
}

test("runPass ignores non-formatter commands for formatter timings", async () => {
    // Arrange
    const labels: string[] = [];
    const timings: Timings = { record: (label) => labels.push(label) };
    const runner = (async () => zeroCommandResult()) as typeof import("../lib/proc.mts").run;

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        timings,
        steps: [commandStep("node", { cmd: "git", args: ["status"] })],
        runner,
    });

    // Assert
    assert.deepEqual(labels, ["no-fix/node"]);
});

test("runPass emits formatter timings in table order regardless of command order", async () => {
    // Arrange
    const labels: string[] = [];
    const timings: Timings = { record: (label) => labels.push(label) };
    const runner = (async () => zeroCommandResult()) as typeof import("../lib/proc.mts").run;

    // Act
    await runPass({
        mode: "fix",
        repoRoot: "/repo",
        files: [],
        timings,
        steps: [
            commandStep("dotnet", {
                cmd: "dotnet",
                args: ["format", "App.sln"],
            }),
            commandStep("node", { cmd: "prettier", args: ["--write"] }),
        ],
        runner,
    });

    // Assert
    assert.deepEqual(labels, [
        "fix/dotnet",
        "fix/node",
        "formatter/fix/prettier",
        "formatter/fix/dotnet-format",
    ]);
});

test("runPass runs formatter commands untimed when no timings sink is supplied", async () => {
    // Arrange
    const calls: string[] = [];
    const runner = (async ({ cmd }: { cmd: string }) => {
        calls.push(cmd);
        return zeroCommandResult();
    }) as typeof import("../lib/proc.mts").run;

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [commandStep("node", { cmd: "prettier", args: ["--check"] })],
        runner,
    });

    // Assert
    assert.equal(results.get("node")?.status, "pass");
    assert.deepEqual(calls, ["prettier"]);
});

test("runPass_runsEveryStepInTheRealPlan", async () => {
    // Arrange — a bare repo and a runner that answers every command, so each
    // step's wiring closure executes without a host binary. This is the
    // composition root's own contract: the plan is complete and every step
    // runs exactly once.
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-plan-"));
    await writeFile(join(repoRoot, ".defined.json"), "{}\n");
    await writeFile(join(repoRoot, "package.json"), "{}\n");
    await writeFile(join(repoRoot, "a.mts"), "export const a = 1;\n");
    const calls: string[] = [];
    const runner = (async ({ cmd, args }: { cmd: string; args: string[] }) => {
        calls.push([cmd, ...args].join(" "));
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../lib/proc.mts").run;

    // Act
    let results: ReadonlyMap<string, { status: string }>;
    try {
        results = await runPass({
            mode: "no-fix",
            repoRoot,
            files: [".defined.json", "package.json", "a.mts"],
            runner,
            concurrency: 1,
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    assert.deepEqual([...results.keys()], [...STEP_IDS]);
    assert.ok(calls.length > 0, "the plan invoked at least one command");
});

test("runGate_complyGreen_printsOneCompliantResultAndDoesNotExit", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        presentation: "full",
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => [],
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    const result = parsePrinted(printed);
    assert.equal(result.status, "compliant");
    assert.deepEqual(result.results, {
        bootstrap: "pass",
        node: "pass",
        shell: "pass",
    });
    assert.equal("errors" in result, false, "success omits the errors key");
    assert.deepEqual(exits, [], "green comply must not exit non-zero");
});

test("runGate_complyFindingSurvivesRepair_reportsFindingAndExits", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        presentation: "full",
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => [],
            runPassFn: async () => oneFail(),
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    const result = parsePrinted(printed);
    assert.equal(result.status, "not_compliant");
    assert.equal(result.results.workflow, "fail");
    assert.deepEqual(result.errors, [
        { check: "workflow", kind: "finding", message: "actionlint failed" },
    ]);
    assert.deepEqual(exits, [1]);
});

test("runGate_complyBootstrapDrift_reportsItThroughTheCanonicalResult", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        presentation: "full",
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => ({
                files: [
                    { name: ".editorconfig", status: "drift" },
                    { name: "Directory.Build.props", status: "present" },
                ],
                agents: "present",
                drift: [],
            }),
            trackedFilesFn: async () => [],
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    const result = parsePrinted(printed);
    assert.equal(result.results.bootstrap, "fail");
    assert.deepEqual(result.errors, [
        {
            check: "bootstrap",
            kind: "finding",
            message: ".editorconfig: differs from gate copy",
            file: ".editorconfig",
        },
    ]);
    assert.deepEqual(exits, [1]);
});

test("runGate_comply_reFetchesTrackedFilesAfterBootstrap", async () => {
    // Arrange
    const passedFiles: string[][] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: ["pre-setup.txt"],
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => ["post-setup.txt"],
            runPassFn: async ({ files }) => {
                passedFiles.push(files);
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    // Both passes see the post-bootstrap snapshot, never the pre-setup one.
    assert.deepEqual(passedFiles, [["post-setup.txt"], ["post-setup.txt"]]);
});

test("runGate_comply_reFetchesTrackedFilesAfterRepair", async () => {
    // Arrange
    const verifyFiles: string[][] = [];
    let fetches = 0;
    const passes: string[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => {
                fetches += 1;
                return [fetches === 1 ? "after-setup.txt" : "after-repair.txt"];
            },
            runPassFn: async ({ mode, files }) => {
                passes.push(mode);
                if (mode === "no-fix") {
                    verifyFiles.push(files);
                }
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    // The repair pass sees the post-setup snapshot; verification re-fetches
    // after repairs so a file created by a fixer is checked (#62).
    assert.deepEqual(passes, ["fix", "no-fix"]);
    assert.deepEqual(verifyFiles, [["after-repair.txt"]]);
    assert.equal(fetches, 2, "setup refresh + a fresh fetch after repair");
});

test("runGate_comply_marksBothPassesRepoWritable", async () => {
    // Arrange
    const flags: Array<boolean | undefined> = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => [],
            runPassFn: async ({ repoWritable }) => {
                flags.push(repoWritable);
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    // Comply is write-capable: both passes run report steps in the repo, so the
    // coverage artifact a scanner reads survives the run (#65).
    assert.deepEqual(flags, [true, true]);
});

test("runGate_verify_leavesPassesReadOnly", async () => {
    // Arrange
    const flags: Array<boolean | undefined> = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async ({ repoWritable }) => {
                flags.push(repoWritable);
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    // A read-only verify never opts into writing the repo mount.
    assert.deepEqual(flags, [undefined]);
});

test("runGate_comply_reRenameLeavesNoStaleVerificationPath", async () => {
    // Arrange
    const verifyFiles: string[][] = [];
    const snapshots = [
        ["Old.cs", "Keep.cs"],
        ["New.cs", "Keep.cs"],
    ];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        deps: {
            runSetupFn: async () => undefined,
            checkSetupFn: async () => cleanSetup(),
            // A repair renamed Old.cs to New.cs: the second fetch reflects it.
            trackedFilesFn: async () => snapshots.shift() ?? [],
            runPassFn: async ({ mode, files }) => {
                if (mode === "no-fix") {
                    verifyFiles.push(files);
                }
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    // Verification judges the post-repair tree: it sees the new name and never
    // the stale one, which the no-fix scratch copy would fail to find (#62).
    assert.deepEqual(verifyFiles, [["New.cs", "Keep.cs"]]);
    assert.equal(verifyFiles[0]!.includes("Old.cs"), false);
});

test("runGate_verify_checksSetupThenRunsTheNoFixPass", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];
    const calls: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async ({ startDir }) => {
                calls.push(`setup:${startDir}`);
                return cleanSetup();
            },
            runPassFn: async ({ mode }) => {
                calls.push(`pass:${mode}`);
                return allGreen();
            },
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert — setup first, then exactly one no-fix pass.
    assert.deepEqual(calls, ["setup:/repo", "pass:no-fix"]);
    assert.equal(parsePrinted(printed).status, "compliant");
    assert.deepEqual(exits, []);
});

test("runGate_verifyFailingStep_exitsOne", async () => {
    // Arrange
    const exits: number[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => oneFail(),
            printFn: () => undefined,
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(exits, [1]);
});

test("runGate_verify derives the drifted eslint seed files", async () => {
    // Arrange — present and unrelated files never trigger; drifted or absent
    // eslint-owned seed files are named.
    const cases = [
        {
            files: [{ name: "eslint.config.mjs", status: "present" as const }],
            expected: [],
        },
        {
            files: [{ name: "eslint.config.mjs", status: "drift" as const }],
            expected: ["eslint.config.mjs"],
        },
        {
            files: [{ name: "eslint.config.mjs", status: "absent" as const }],
            expected: ["eslint.config.mjs"],
        },
        {
            files: [
                { name: "eslint.config.mjs", status: "present" as const },
                { name: "no-boolean-flag.mjs", status: "drift" as const },
            ],
            expected: ["no-boolean-flag.mjs"],
        },
        {
            files: [{ name: ".editorconfig", status: "drift" as const }],
            expected: [],
        },
    ];
    const observed: Array<readonly string[] | undefined> = [];

    // Act
    for (const row of cases) {
        await runGate({
            verb: "verify",
            repoRoot: "/repo",
            files: [],
            deps: {
                checkSetupFn: async () => ({
                    files: row.files,
                    agents: "present",
                    drift: [],
                }),
                runPassFn: async ({ eslintSeedDriftFiles }) => {
                    observed.push(eslintSeedDriftFiles);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    }

    // Assert
    assert.deepEqual(
        observed,
        cases.map((row) => row.expected),
    );
});

// Why use assertion-in-loop here: both seed states are rows of one contract,
// and the assertions are labelled with the failing row.
test("runGate_verify_reportsBootstrapAndNewPinLintForDriftedOrAbsentSeededConfig", async () => {
    // Arrange — the stale working-tree config differs from the gate copy, so
    // verify must preview with the baked ESLint instead of the stale config.
    const cases = [
        {
            label: "drift",
            status: "drift" as const,
            files: {
                ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
                "eslint.config.mjs": "export default [];\n",
                "a.ts": "export function selects(flag: boolean): number {\n    if (flag) {\n        return 1;\n    }\n    return 0;\n}\n",
            },
            trackedFiles: [".defined.json", "eslint.config.mjs", "a.ts"],
        },
        {
            label: "absence",
            status: "absent" as const,
            files: {
                ".defined.json": '{"version":"deadbeef","seed":["eslintConfig"]}\n',
                "a.ts": "export function selects(flag: boolean): number {\n    if (flag) {\n        return 1;\n    }\n    return 0;\n}\n",
            },
            trackedFiles: [".defined.json", "a.ts"],
        },
    ];
    for (const row of cases) {
        const repoRoot = await mkdtemp(join(tmpdir(), `quality-verify-preview-${row.label}-`));
        const cacheDir = await mkdtemp(
            join(tmpdir(), `quality-verify-preview-cache-${row.label}-`),
        );
        for (const [path, content] of Object.entries(row.files)) {
            await writeFile(join(repoRoot, path), content);
        }
        const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
        const runner = (async (input: {
            cmd: string;
            args: string[];
            cwd?: string;
        }): Promise<CommandResult> => {
            calls.push(input);
            if (
                input.cmd === "eslint" &&
                input.args[0] === "--config" &&
                input.args.includes("a.ts")
            ) {
                return {
                    status: 1,
                    stdout: JSON.stringify([
                        {
                            filePath: join(input.cwd ?? "", "a.ts"),
                            messages: [
                                {
                                    ruleId: "house/no-boolean-flag",
                                    severity: 2,
                                    line: 2,
                                    column: 21,
                                    message: "boolean parameter selects behaviour",
                                },
                            ],
                        },
                    ]),
                    stderr: "",
                    signal: null,
                    timedOut: false,
                    cancelled: false,
                    truncated: false,
                };
            }
            return {
                status: 0,
                stdout: "",
                stderr: "",
                signal: null,
                timedOut: false,
                cancelled: false,
                truncated: false,
            };
        }) as typeof import("../lib/proc.mts").run;
        const printed: string[] = [];
        const exits: number[] = [];

        try {
            // Act
            await runGate({
                verb: "verify",
                repoRoot,
                files: row.trackedFiles,
                presentation: "full",
                deps: {
                    checkSetupFn: async () => ({
                        files: [
                            {
                                name: "eslint.config.mjs",
                                status: row.status,
                            },
                        ],
                        agents: "present",
                        drift: [],
                    }),
                    runPassFn: (input) => runPass({ ...input, runner, concurrency: 1 }),
                    cacheDir,
                    printFn: (line) => printed.push(line),
                    exitFn: (code) => exits.push(code),
                },
            });
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(cacheDir, { recursive: true, force: true });
        }

        // Assert
        const result = parsePrinted(printed);
        assert.equal(result.status, "not_compliant", row.label);
        assert.equal(result.results.bootstrap, "fail", row.label);
        assert.equal(result.results.eslint, "fail", row.label);
        assert.deepEqual(
            result.errors.filter((error) => error.check === "bootstrap"),
            [
                {
                    check: "bootstrap",
                    kind: "finding",
                    message:
                        row.status === "drift"
                            ? "eslint.config.mjs: differs from gate copy"
                            : "eslint.config.mjs: absent (run comply)",
                    file: "eslint.config.mjs",
                },
            ],
            row.label,
        );
        assert.deepEqual(
            result.errors.filter((error) => error.check === "eslint"),
            [
                {
                    check: "eslint",
                    kind: "finding",
                    file: "a.ts",
                    line: 2,
                    column: 21,
                    rule: "house/no-boolean-flag",
                    message: "boolean parameter selects behaviour",
                    source: "    if (flag) {",
                    hint: "defined explain house/no-boolean-flag",
                },
            ],
            row.label,
        );
        const eslintCall = calls.find(
            (call) =>
                call.cmd === "eslint" && call.args[0] === "--config" && call.args.includes("a.ts"),
        );
        assert.ok(eslintCall, `${row.label}: baked eslint ran`);
        assert.match(eslintCall.args[1] ?? "", /standards\/eslint\.config\.mjs$/u, row.label);
        assert.deepEqual(
            result.notices,
            [
                {
                    kind: "preview",
                    message:
                        "eslint: seed eslintConfig (eslint.config.mjs) differs from the gate copy — previewed with the baked house config (run comply to restore)",
                },
            ],
            row.label,
        );
        assert.deepEqual(exits, [1], row.label);
    }
});

test("runGate_scan_skipsTheBootstrapCheckAndRunsTheNoFixPass", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];
    const calls: string[] = [];

    // Act
    await runGate({
        verb: "scan",
        repoRoot: "/repo",
        files: ["a.ts"],
        presentation: "full",
        deps: {
            checkSetupFn: async () => {
                calls.push("setup");
                return cleanSetup();
            },
            runPassFn: async ({ mode, files }) => {
                calls.push(`pass:${mode}`);
                assert.deepEqual(files, ["a.ts"]);
                return allGreen();
            },
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert — no bootstrap check at all, then exactly one no-fix pass.
    assert.deepEqual(calls, ["pass:no-fix"]);
    const result = parsePrinted(printed);
    assert.equal(result.status, "compliant");
    assert.equal(result.results.bootstrap, "skip");
    assert.equal("errors" in result, false, "a clean scan has no diagnostics");
    assert.deepEqual(exits, []);
});

test("runGate_scanFailingStep_exitsOne", async () => {
    // Arrange
    const exits: number[] = [];

    // Act
    await runGate({
        verb: "scan",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => oneFail(),
            printFn: () => undefined,
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(exits, [1]);
});

test("the run plan assigns every step to the static or dynamic tier", () => {
    // Act & Assert — scan runs the static tier; every other step is skipped.
    assert.deepEqual(
        STEP_PLAN.map(({ id, tier }) => [id, tier]),
        [
            ["naming", "static"],
            ["node-deps", "static"],
            ["node", "static"],
            ["eslint", "static"],
            ["purity", "static"],
            ["architecture", "static"],
            ["test-hygiene", "static"],
            ["node-checks", "dynamic"],
            ["typecheck", "dynamic"],
            ["node-coverage", "dynamic"],
            ["dotnet", "dynamic"],
            ["dotnet-coverage", "dynamic"],
            ["shell", "static"],
            ["smoke", "static"],
            ["yaml", "static"],
            ["workflow", "static"],
            ["tofu", "static"],
        ],
    );
});

test("the static and dynamic step id lists partition the plan", () => {
    // Act & Assert — scan runs every static id; the rest are skipped.
    assert.deepEqual(
        { static: [...STATIC_STEP_IDS], dynamic: [...DYNAMIC_STEP_IDS] },
        {
            static: [
                "naming",
                "node-deps",
                "node",
                "eslint",
                "purity",
                "architecture",
                "test-hygiene",
                "shell",
                "smoke",
                "yaml",
                "workflow",
                "tofu",
            ],
            dynamic: ["node-checks", "typecheck", "node-coverage", "dotnet", "dotnet-coverage"],
        },
    );
});

test("runGate_scan runs the static tier and names every skipped step", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];
    const staticTiers: Array<boolean | undefined> = [];

    // Act
    await runGate({
        verb: "scan",
        repoRoot: "/repo",
        files: ["a.ts"],
        presentation: "full",
        deps: {
            runPassFn: async ({ staticTier }) => {
                staticTiers.push(staticTier);
                return allGreen();
            },
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    const result = parsePrinted(printed);
    assert.deepEqual(staticTiers, [true]);
    assert.equal(result.status, "compliant");
    assert.deepEqual(result.notices, [
        {
            kind: "selection",
            message:
                "scan: static tier — skipped dynamic steps: node-checks, typecheck, node-coverage, dotnet, dotnet-coverage, naming.command, tofu init/validate; scan never repairs — run comply for the full verdict (coverage floors, typecheck and test execution need comply)",
        },
    ]);
    assert.deepEqual(exits, [], "a green scan exits zero");
});

for (const verb of ["verify", "comply"] as const) {
    test(`runGate_${verb} keeps the full pass`, async () => {
        // Arrange
        const staticTiers: Array<boolean | undefined> = [];

        // Act
        await runGate({
            verb,
            repoRoot: "/repo",
            files: [],
            deps: {
                runSetupFn: async () => undefined,
                checkSetupFn: async () => cleanSetup(),
                trackedFilesFn: async () => [],
                runPassFn: async ({ staticTier }) => {
                    staticTiers.push(staticTier);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });

        // Assert
        assert.deepEqual(staticTiers, verb === "comply" ? [undefined, undefined] : [undefined]);
    });
}

test("runPass_staticTier_skipsDynamicStepsAndKeepsTheirResults", async () => {
    // Arrange
    const ran: string[] = [];

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        staticTier: true,
        steps: [
            {
                id: "static-step",
                tier: "static",
                run: async () => {
                    ran.push("static-step");
                    return passed({});
                },
            },
            {
                id: "dynamic-step",
                tier: "dynamic",
                run: async () => {
                    ran.push("dynamic-step");
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(ran, ["static-step"]);
    assert.deepEqual(
        [...results].map(([id, result]) => [id, result.status]),
        [
            ["static-step", "pass"],
            ["dynamic-step", "skip"],
        ],
    );
});

test("runPass_staticTier skips a dynamic step even when its prerequisite fails", async () => {
    // Arrange — a static prerequisite that fails, and a dynamic dependent.

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        staticTier: true,
        steps: [
            {
                id: "static-fail",
                tier: "static",
                run: async () => failed({ notice: "install failed" }),
            },
            {
                id: "dynamic-dependent",
                tier: "dynamic",
                needs: ["static-fail"],
                run: async () => passed({}),
            },
        ],
    });

    // Assert
    assert.deepEqual(
        [...results].map(([id, result]) => [id, result.status]),
        [
            ["static-fail", "fail"],
            ["dynamic-dependent", "skip"],
        ],
    );
});

test("runPass_staticTier restores only a config-triggered root, never declared packages", async () => {
    // Arrange — a declared nested package and a consumer Prettier config.
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-scan-root-"));
    const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
    const runner = (async (input: {
        cmd: string;
        args: string[];
        cwd?: string;
    }): Promise<CommandResult> => {
        calls.push(input);
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as unknown as typeof import("../lib/proc.mts").run;
    const files = [
        ".defined.json",
        "package.json",
        "package-lock.json",
        "prettier.config.mjs",
        "lib/package.json",
    ];
    try {
        await mkdir(join(repoRoot, "lib"));
        await writeFile(
            join(repoRoot, ".defined.json"),
            JSON.stringify({
                node: {
                    packages: [
                        {
                            dir: "lib",
                            checks: [{ name: "probe", command: "probe-check.sh" }],
                        },
                    ],
                },
            }),
        );
        await writeFile(join(repoRoot, "package.json"), '{"name":"consumer","private":true}\n');
        await writeFile(
            join(repoRoot, "package-lock.json"),
            '{"lockfileVersion":3,"packages":{}}\n',
        );
        await writeFile(join(repoRoot, "prettier.config.mjs"), "export default {};\n");
        await writeFile(join(repoRoot, "lib/package.json"), '{"name":"lib"}\n');

        // Act
        const results = await runPass({
            mode: "no-fix",
            repoRoot,
            files,
            staticTier: true,
            runner,
            concurrency: 1,
        });

        // Assert — only the config-triggered root restores, in scratch.
        const installs = calls.filter(
            (call) => call.cmd === "sh" && call.args[1] === "npm ci --no-audit --no-fund",
        );
        assert.equal(results.get("node-deps")?.status, "pass");
        assert.equal(installs.length, 1);
        assert.notEqual(installs[0]?.cwd, join(repoRoot, "lib"));
        assert.equal(
            calls.some((call) => call.args.join(" ").includes("probe-check.sh")),
            false,
        );
        assert.equal(results.get("node-checks")?.status, "skip");
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("runGate_scan_withFiles_runsNoDynamicStep", async () => {
    // Arrange — a repo declaring every dynamic command and ecosystem.
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-scan-static-"));
    const cacheDir = await mkdtemp(join(tmpdir(), "quality-scan-static-cache-"));
    const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
    const runner = (async (input: {
        cmd: string;
        args: string[];
        cwd?: string;
    }): Promise<CommandResult> => {
        calls.push(input);
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as unknown as typeof import("../lib/proc.mts").run;
    const files = [
        ".defined.json",
        "package.json",
        "a.mts",
        "tsconfig.json",
        "App.csproj",
        "main.tf",
    ];
    const printed: string[] = [];
    try {
        await writeFile(
            join(repoRoot, ".defined.json"),
            JSON.stringify({
                node: {
                    packages: [
                        {
                            dir: "",
                            checks: [
                                {
                                    name: "tests",
                                    command: "consumer-tests.sh",
                                },
                            ],
                        },
                    ],
                },
                coverage: { node: { command: "consumer-coverage.sh" } },
                naming: { command: "consumer-naming.sh" },
            }),
        );
        await writeFile(join(repoRoot, "package.json"), '{"name":"consumer","private":true}\n');
        await writeFile(join(repoRoot, "a.mts"), "export const a = 1;\n");
        await writeFile(join(repoRoot, "tsconfig.json"), "{}\n");
        await writeFile(join(repoRoot, "App.csproj"), '<Project Sdk="Microsoft.NET.Sdk" />\n');
        await writeFile(
            join(repoRoot, "main.tf"),
            'terraform {\n  required_version = ">= 1.0"\n}\n',
        );

        // Act
        await runGate({
            verb: "scan",
            repoRoot,
            files,
            reviewFiles: ["a.mts", "main.tf"],
            presentation: "full",
            deps: {
                cacheDir,
                runPassFn: (input) => runPass({ ...input, runner, concurrency: 1 }),
                printFn: (line) => printed.push(line),
                exitFn: () => undefined,
            },
        });

        // Assert — every dynamic step is a skip and no dynamic command ran.
        const result = parsePrinted(printed);
        assert.equal(result.status, "compliant");
        assert.deepEqual(
            ["node-checks", "typecheck", "node-coverage", "dotnet", "dotnet-coverage"].map(
                (id) => result.results[id],
            ),
            ["skip", "skip", "skip", "skip", "skip"],
        );
        assert.equal(result.results.node, "pass");
        assert.equal(result.results.eslint, "pass");
        assert.equal(result.results.tofu, "pass");
        assert.equal(
            calls.some((call) => call.cmd === "sh" && call.args[1]?.includes("consumer-")),
            false,
        );
        assert.equal(
            calls.some(
                (call) => call.cmd === "tsc" || call.cmd === "dotnet" || call.cmd === "tflint",
            ),
            false,
        );
        assert.deepEqual(
            calls.filter((call) => call.cmd === "tofu").map((call) => call.args.join(" ")),
            ["fmt -check main.tf"],
        );
        assert.equal(
            calls.some((call) => call.cmd === "sh" && call.args[1]?.includes("npm")),
            false,
            "declared packages are never restored by the static tier",
        );
        assert.equal(result.notices?.length, 1);
        assert.equal(result.notices?.[0]?.kind, "selection");
        assert.match(
            result.notices?.[0]?.message ?? "",
            /^scan --files: narrowed node, eslint, purity, architecture, test-hygiene, shell, yaml, tofu to 2 file\(s\); repo-wide checks: naming, workflow; skipped dynamic steps: .*; scan never repairs — run comply for the full verdict \(coverage floors, typecheck and test execution need comply\)$/u,
        );
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
        await rm(cacheDir, { recursive: true, force: true });
    }
});

test("runGate_defaultsToMinPresentation", async () => {
    // Arrange
    const printed: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    // The default is min: no results map, just the verdict.
    assert.deepEqual(printed, ['{"status":"compliant"}']);
});

test("runGate_minGreen_printsOnlyTheStatus", async () => {
    // Arrange
    const printed: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        presentation: "min",
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(printed, ['{"status":"compliant"}']);
});

test("runGate_minFailure_keepsDiagnosticsButDropsResults", async () => {
    // Arrange
    const printed: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        presentation: "min",
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => oneFail(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    const result = JSON.parse(printed[0]!);
    assert.equal(result.status, "not_compliant");
    assert.equal("results" in result, false);
    assert.deepEqual(result.errors, [
        { check: "workflow", kind: "finding", message: "actionlint failed" },
    ]);
});

// Why use assertion-in-loop here: the loop asserts every timing line the one
// run emitted, and the message names the line.
test("runGate_timings_writesDurationsToStderrAndLeavesStdoutAlone", async () => {
    // Arrange
    const printed: string[] = [];
    const notified: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        diagnostics: (line) => notified.push(line),
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    // stdout is still exactly the one JSON result line.
    assert.deepEqual(printed, ['{"status":"compliant"}']);
    for (const line of notified) {
        assert.match(line, /^defined: timing .+ \d+ms$/u, line);
    }
    const labels = notified.map((line) =>
        line.replace(/^defined: timing /u, "").replace(/ \d+ms$/u, ""),
    );
    assert.deepEqual(labels, ["setup check", "no-fix pass", "verify total"]);
});

test("timingIdentityFor_resolvesHeadShaAndTrimsHost", async () => {
    // Arrange
    const sha = "a".repeat(40);
    const calls: string[][] = [];
    const runner = (async ({ cmd, args }: { cmd: string; args?: readonly string[] }) => {
        calls.push([cmd, ...(args ?? [])]);
        const status = args?.includes("status") === true;
        return {
            status: 0,
            stdout: status ? "" : `${sha}\n`,
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../lib/proc.mts").run;

    // Act
    const identity = await timingIdentityFor({
        repoRoot: "/repo",
        env: fakeEnvironment({ read: () => "  stormtrooper  " }),
        runner,
    });

    // Assert
    assert.deepEqual(identity, {
        sha,
        host: "stormtrooper",
        dirty: false,
    });
    assert.deepEqual(calls, [
        ["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        ["git", "--no-optional-locks", "status", "--porcelain=v1", "-z"],
    ]);
});

const DIRTY_STATE_CASES = [
    { name: "CleanTree", stdout: "", expected: false },
    { name: "DirtyTree", stdout: "?? file.ts\0", expected: true },
] as const;

for (const row of DIRTY_STATE_CASES) {
    test(`timingIdentityFor_${row.name}_recordsDirtyState`, async () => {
        // Arrange
        const sha = "a".repeat(40);
        const runner = (async ({ args }: { args?: readonly string[] }) => ({
            status: 0,
            stdout: args?.includes("status") === true ? row.stdout : `${sha}\n`,
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        })) as typeof import("../lib/proc.mts").run;

        // Act
        const identity = await timingIdentityFor({
            repoRoot: "/repo",
            env: fakeEnvironment({ read: () => "stormtrooper" }),
            runner,
        });

        // Assert
        assert.deepEqual(identity, {
            sha,
            host: "stormtrooper",
            dirty: row.expected,
        });
    });
}

test("timingIdentityFor_whenStatusFails_omitsDirtyState", async () => {
    // Arrange
    const sha = "a".repeat(40);
    const runner = (async ({ args }: { args?: readonly string[] }) => {
        const status = args?.includes("status") === true;
        return {
            status: status ? 128 : 0,
            stdout: status ? "" : `${sha}\n`,
            stderr: status ? "fatal: status failed" : "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../lib/proc.mts").run;

    // Act
    const identity = await timingIdentityFor({
        repoRoot: "/repo",
        env: fakeEnvironment({ read: () => "stormtrooper" }),
        runner,
    });

    // Assert
    assert.deepEqual(identity, { sha, host: "stormtrooper" });
});

const MISSING_HOST_CASES = [
    { name: "Absent", read: () => undefined },
    { name: "Whitespace", read: () => "   " },
] as const;

for (const row of MISSING_HOST_CASES) {
    test(`timingIdentityFor_${row.name}Host_reportsUnknownHost`, async () => {
        // Arrange
        const sha = "b".repeat(40);
        const runner = (async ({ args }: { args?: readonly string[] }) => ({
            status: 0,
            stdout: args?.includes("status") === true ? "" : `${sha}\n`,
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        })) as typeof import("../lib/proc.mts").run;

        // Act
        const identity = await timingIdentityFor({
            repoRoot: "/repo",
            env: fakeEnvironment({ read: row.read }),
            runner,
        });

        // Assert
        assert.deepEqual(identity, {
            sha,
            host: "unknown",
            dirty: false,
        });
    });
}

test("timingIdentityFor_whenHeadCannotResolve_reportsUnknownSha", async () => {
    // Arrange
    const runner = (async () => ({
        status: 128,
        stdout: "",
        stderr: "fatal: bad revision",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../lib/proc.mts").run;

    // Act
    const identity = await timingIdentityFor({
        repoRoot: "/repo",
        env: fakeEnvironment({ read: () => "stormtrooper" }),
        runner,
    });

    // Assert
    assert.deepEqual(identity, { sha: "unknown", host: "stormtrooper" });
});

test("runParsed_withTimings_writesIdentityLineBeforeOtherTimingLines", async () => {
    // Arrange
    const errors: string[] = [];
    const sha = "c".repeat(40);
    const parsed = parseCommand({ argv: ["scan", "--timings"] });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: (line) => errors.push(line) },
        {
            process: fakeProcess(),
            env: fakeEnvironment({
                read: ({ name }) => (name === "DEFINED_HOST" ? "stormtrooper" : undefined),
            }),
            createContextFn: async () => ({
                verb: "scan",
                repoRoot: "/repo",
                presentation: "min",
                timings: true,
            }),
            timingIdentityFn: async ({ repoRoot, env }) => {
                assert.equal(repoRoot, "/repo");
                assert.equal(env.read({ name: "DEFINED_HOST" }), "stormtrooper");
                return { sha, host: "stormtrooper" };
            },
            nodeFormatterFn: async () => "prettier",
            prepareRunFn: async () => ({
                kind: "ready",
                session: { notices: [], dispose: async () => {} },
                files: ["a.ts"],
            }),
            runGateFn: async () => undefined,
            saveRunRecordFn: async () => undefined,
        },
    );

    // Assert
    assert.deepEqual(errors, [
        `defined: identity sha=${sha} host=stormtrooper`,
        "defined: formatters node=prettier dotnet=dotnet-format",
    ]);
});

test("runParsed_withoutTimings_doesNotResolveIdentity", async () => {
    // Arrange
    let resolved = false;
    const parsed = parseCommand({ argv: ["scan"] });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "scan",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            timingIdentityFn: async () => {
                resolved = true;
                return { sha: "d".repeat(40), host: "stormtrooper" };
            },
            prepareRunFn: async () => ({
                kind: "selection-error",
                message: "stop",
            }),
        },
    );

    // Assert
    assert.equal(resolved, false);
});

/** RunParsed deps for a timed result verb that reaches the gate. */
function timedRunDeps(overrides: Partial<RunParsedDeps> = {}): RunParsedDeps {
    const sha = "e".repeat(40);
    return {
        process: fakeProcess(),
        env: fakeEnvironment({ homedir: () => "/home" }),
        createContextFn: async () => ({
            verb: "scan",
            repoRoot: "/repo",
            presentation: "min",
            timings: true,
        }),
        timingIdentityFn: async () => ({ sha, host: "stormtrooper" }),
        nodeFormatterFn: async () => "prettier",
        prepareRunFn: async () => ({
            kind: "ready",
            session: { notices: [], dispose: async () => {} },
            files: ["a.ts"],
        }),
        runGateFn: async ({ deps }) => {
            deps?.printFn?.('{"status":"compliant"}');
        },
        saveRunRecordFn: async () => undefined,
        ...overrides,
    };
}

test("runParsed_withTimings_writesTimingsThenVerdictToTheRunRecord", async () => {
    // Arrange
    const saved: Array<{ dir: string; verb: string; text: string }> = [];
    const errors: string[] = [];

    // Act
    await runParsed(
        parseCommand({ argv: ["scan", "--timings"] }),
        { print: () => undefined, error: (line) => errors.push(line) },
        timedRunDeps({
            saveRunRecordFn: async (input) => {
                saved.push(input);
            },
        }),
    );

    // Assert
    assert.deepEqual(saved, [
        {
            dir: "/home/.cache/defined",
            verb: "scan",
            text: `defined: identity sha=${"e".repeat(40)} host=stormtrooper\ndefined: formatters node=prettier dotnet=dotnet-format\n{"status":"compliant"}\n`,
        },
    ]);
    assert.deepEqual(errors, [
        `defined: identity sha=${"e".repeat(40)} host=stormtrooper`,
        "defined: formatters node=prettier dotnet=dotnet-format",
    ]);
});

test("runParsed_withTimings_writesTheConfiguredPrettierFormatterLine", async () => {
    // Arrange
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
    await writeFile(join(repoRoot, ".defined.json"), JSON.stringify({ formatter: "prettier" }));
    const errors: string[] = [];
    try {
        // Act
        await runParsed(
            parseCommand({ argv: ["scan", "--timings"] }),
            { print: () => undefined, error: (line) => errors.push(line) },
            timedRunDeps({
                nodeFormatterFn: undefined,
                createContextFn: async () => ({
                    verb: "scan",
                    repoRoot,
                    presentation: "min",
                    timings: true,
                }),
            }),
        );

        // Assert
        assert.deepEqual(errors, [
            `defined: identity sha=${"e".repeat(40)} host=stormtrooper`,
            "defined: formatters node=prettier dotnet=dotnet-format",
        ]);
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("runParsed_withTimings_fallsBackToOxfmtWhenConfigIsInvalid", async () => {
    // Arrange
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
    await writeFile(join(repoRoot, ".defined.json"), "{ not json");
    const errors: string[] = [];
    try {
        // Act
        await runParsed(
            parseCommand({ argv: ["scan", "--timings"] }),
            { print: () => undefined, error: (line) => errors.push(line) },
            timedRunDeps({
                nodeFormatterFn: undefined,
                createContextFn: async () => ({
                    verb: "scan",
                    repoRoot,
                    presentation: "min",
                    timings: true,
                }),
            }),
        );

        // Assert
        assert.deepEqual(errors, [
            `defined: identity sha=${"e".repeat(40)} host=stormtrooper`,
            "defined: formatters node=oxfmt dotnet=dotnet-format",
        ]);
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("runParsed_withTimings_usesTheDefinedCacheDirOverride", async () => {
    // Arrange
    const saved: Array<{ dir: string }> = [];
    const deps = timedRunDeps({
        env: fakeEnvironment({
            all: () => ({ DEFINED_CACHE_DIR: "/caches/x" }),
        }),
        saveRunRecordFn: async (input) => {
            saved.push(input);
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["scan", "--timings"] }),
        { print: () => undefined, error: () => undefined },
        deps,
    );

    // Assert
    assert.deepEqual(
        saved.map(({ dir }) => dir),
        ["/caches/x"],
    );
});

test("runParsed_withTimings_prefersAnExplicitCacheDir", async () => {
    // Arrange
    const saved: Array<{ dir: string }> = [];
    const deps = timedRunDeps({
        cacheDir: "/explicit/cache",
        saveRunRecordFn: async (input) => {
            saved.push(input);
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["scan", "--timings"] }),
        { print: () => undefined, error: () => undefined },
        deps,
    );

    // Assert
    assert.deepEqual(
        saved.map(({ dir }) => dir),
        ["/explicit/cache"],
    );
});

test("runParsed_withoutTimings_writesNoRunRecord", async () => {
    // Arrange
    let saved = false;
    const deps = timedRunDeps({
        createContextFn: async () => ({
            verb: "scan",
            repoRoot: "/repo",
            presentation: "min",
            timings: false,
        }),
        saveRunRecordFn: async () => {
            saved = true;
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["scan"] }),
        { print: () => undefined, error: () => undefined },
        deps,
    );

    // Assert
    assert.equal(saved, false);
});

test("runParsed_whenTheRecordWriteFails_reportsANoticeAndKeepsTheRun", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];
    let printed = false;
    const deps = timedRunDeps({
        process: fakeProcess({
            setExitCode: ({ code }) => exits.push(code),
        }),
        runGateFn: async ({ deps }) => {
            printed = true;
            deps?.printFn?.('{"status":"compliant"}');
        },
        saveRunRecordFn: async () => {
            throw new Error("disk full");
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["scan", "--timings"] }),
        { print: () => undefined, error: (line) => errors.push(line) },
        deps,
    );

    // Assert
    assert.equal(printed, true);
    assert.deepEqual(errors, [
        `defined: identity sha=${"e".repeat(40)} host=stormtrooper`,
        "defined: formatters node=prettier dotnet=dotnet-format",
        "defined: could not write run record: disk full",
    ]);
    assert.deepEqual(exits, [0]);
});

test("runParsed_whenTheRecordWriteThrowsANonError_reportsItsString", async () => {
    // Arrange
    const errors: string[] = [];
    const deps = timedRunDeps({
        saveRunRecordFn: async () => {
            throw "disk full";
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["scan", "--timings"] }),
        { print: () => undefined, error: (line) => errors.push(line) },
        deps,
    );

    // Assert
    assert.deepEqual(errors, [
        `defined: identity sha=${"e".repeat(40)} host=stormtrooper`,
        "defined: formatters node=prettier dotnet=dotnet-format",
        "defined: could not write run record: disk full",
    ]);
});

test("runParsed_whenTheComplyLockIsBusy_writesNoRunRecord", async () => {
    // Arrange
    let saved = false;
    const deps = timedRunDeps({
        createContextFn: async () => ({
            verb: "comply",
            repoRoot: "/repo",
            presentation: "min",
            timings: true,
        }),
        acquireLockFn: async () => undefined,
        saveRunRecordFn: async () => {
            saved = true;
        },
    });

    // Act
    await runParsed(
        parseCommand({ argv: ["comply", "--timings"] }),
        { print: () => undefined, error: () => undefined },
        deps,
    );

    // Assert
    assert.equal(saved, false);
});

test("prepareRun_timesRatchetThenInventory", async () => {
    // Arrange
    const lines: string[] = [];
    const session: RatchetSession = {
        notices: [],
        dispose: async () => {},
    };
    const sink = createTimings({ sink: (line) => lines.push(line) });

    // Act
    const prepared = await prepareRun({
        repoRoot: "/repo",
        env: {},
        timings: sink,
        deps: {
            openRatchetFn: async () => session,
            trackedFilesFn: async () => ["a.ts", "b.ts"],
        },
    });

    // Assert
    assert.deepEqual(prepared, {
        kind: "ready",
        session,
        files: ["a.ts", "b.ts"],
    });
    assert.deepEqual(
        parseTimingLines({ text: lines.join("\n") }).map((entry) =>
            entry.kind === "timing" ? entry.label : entry.kind,
        ),
        ["ratchet", "inventory"],
    );
});

test("prepareRun_withSelection_returnsNarrowedReviewFiles", async () => {
    // Arrange
    const session: RatchetSession = {
        notices: [],
        dispose: async () => {},
    };

    // Act
    const prepared = await prepareRun({
        repoRoot: "/repo",
        env: {},
        selection: [{ path: "b.ts", directory: false }],
        deps: {
            openRatchetFn: async () => session,
            trackedFilesFn: async () => ["a.ts", "b.ts"],
        },
    });

    // Assert
    assert.deepEqual(prepared, {
        kind: "ready",
        session,
        files: ["a.ts", "b.ts"],
        reviewFiles: ["b.ts"],
    });
});

test("prepareRun_withDirectorySelection_returnsItsInventoryFiles", async () => {
    // Arrange
    const session: RatchetSession = {
        notices: [],
        dispose: async () => {},
    };

    // Act
    const prepared = await prepareRun({
        repoRoot: "/repo",
        env: {},
        selection: [{ path: "lib", directory: true }],
        deps: {
            openRatchetFn: async () => session,
            trackedFilesFn: async () => ["lib/a.ts", "other.ts"],
        },
    });

    // Assert
    assert.deepEqual(prepared, {
        kind: "ready",
        session,
        files: ["lib/a.ts", "other.ts"],
        reviewFiles: ["lib/a.ts"],
    });
});

test("prepareRun_whenRatchetFails_returnsTheFailureAndRecordsTheTiming", async () => {
    // Arrange
    const lines: string[] = [];
    const sink = createTimings({ sink: (line) => lines.push(line) });
    const failure = new Error("no base revision");

    // Act
    const prepared = await prepareRun({
        repoRoot: "/repo",
        env: {},
        timings: sink,
        deps: {
            openRatchetFn: async () => {
                throw failure;
            },
            trackedFilesFn: async () => [],
        },
    });

    // Assert
    assert.deepEqual(prepared, { kind: "ratchet-failed", error: failure });
    assert.deepEqual(
        parseTimingLines({ text: lines.join("\n") }).map((entry) =>
            entry.kind === "timing" ? entry.label : entry.kind,
        ),
        ["ratchet"],
    );
});

test("prepareRun_whenSelectionFails_disposesTheSession", async () => {
    // Arrange
    const disposed: string[] = [];
    const session: RatchetSession = {
        notices: [],
        dispose: async () => {
            disposed.push("session");
        },
    };

    // Act
    const prepared = await prepareRun({
        repoRoot: "/repo",
        env: {},
        selection: [{ path: "missing.ts", directory: false }],
        deps: {
            openRatchetFn: async () => session,
            trackedFilesFn: async () => ["a.ts"],
        },
    });

    // Assert
    assert.deepEqual(prepared, {
        kind: "selection-error",
        message: "Error: --files: not in the git scope: missing.ts",
    });
    assert.deepEqual(disposed, ["session"]);
});

test("runGate_withSharedTimingsSink_keepsSingleJsonStdoutLine", async () => {
    // Arrange
    const printed: string[] = [];
    const notified: string[] = [];
    const sink = createTimings({ sink: (line) => notified.push(line) });

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        diagnostics: (line) => notified.push(line),
        timings: sink,
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(printed, ['{"status":"compliant"}']);
    assert.deepEqual(
        parseTimingLines({ text: notified.join("\n") }).map((entry) =>
            entry.kind === "timing" ? entry.label : entry.kind,
        ),
        ["setup check", "no-fix pass", "verify total"],
    );
});

test("runGate_withoutTimings_writesNoTimingLines", async () => {
    // Arrange
    const notified: string[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: () => undefined,
            notifyFn: (line) => notified.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(notified, []);
});

test("runGate threads the cache dir into the no-fix pass", async () => {
    // Arrange
    const captured: { cacheDir?: string }[] = [];

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        deps: {
            cacheDir: "/caches/defined",
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async ({ cacheDir }) => {
                captured.push({ cacheDir });
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(captured, [{ cacheDir: "/caches/defined" }]);
});

test("runGate passes the diagnostics sink only when the caller supplies it", async () => {
    // Arrange
    const runVerifyWith = async (diagnostics?: (line: string) => void): Promise<boolean> => {
        let received: ((line: string) => void) | undefined;
        await runGate({
            verb: "verify",
            repoRoot: "/repo",
            files: [],
            diagnostics,
            deps: {
                checkSetupFn: async () => cleanSetup(),
                runPassFn: async ({ notify }) => {
                    received = notify;
                    return allGreen();
                },
                printFn: () => undefined,
                notifyFn: () => undefined,
                exitFn: () => undefined,
            },
        });
        return received !== undefined;
    };

    // Act — run once without the sink and once with it.
    const received = [await runVerifyWith(undefined), await runVerifyWith(() => undefined)];

    // Assert — the sink reaches the steps only when supplied.
    assert.deepEqual(received, [false, true]);
});

test("resolveRunAuditDeps_empty_usesProductionDefaults", () => {
    // Act
    const resolved = resolveRunAuditDeps({});

    // Assert
    assert.equal(resolved.auditFn, auditReport);
    assert.equal(resolved.trackedFilesFn, trackedFiles);
    assert.equal(typeof resolved.printFn, "function");
    assert.equal(typeof resolved.errorFn, "function");
    assert.equal(typeof resolved.exitFn, "function");
});

test("runAudit_filesWithoutSelection_forwardsTheFiles", async () => {
    // Arrange
    const seen: Array<{
        repoRoot: string;
        mode: string;
        files?: readonly string[];
        presentation: string;
    }> = [];

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "files",
        files: ["src/a.mts"],
        presentation: "min",
        deps: {
            auditFn: async (input) => {
                seen.push(input);
                return { kind: "ok", line: '{"status":"audited"}' };
            },
            printFn: () => undefined,
            errorFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(seen, [
        {
            repoRoot: "/repo",
            mode: "files",
            files: ["src/a.mts"],
            presentation: "min",
        },
    ]);
});

test("runAudit_selectionInventoryFailure_printsTheErrorAndExitsOne", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];
    let audited = false;

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "files",
        selection: [{ path: "src", directory: true }],
        presentation: "min",
        deps: {
            trackedFilesFn: async () => {
                throw "git ls-files failed";
            },
            auditFn: async () => {
                audited = true;
                return { kind: "ok", line: "{}" };
            },
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.equal(audited, false);
    assert.deepEqual(errors, ["audit: git ls-files failed"]);
    assert.deepEqual(exits, [1]);
});

test("runAudit_ok_printsTheLineWithoutExit", async () => {
    // Arrange
    const printed: string[] = [];
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            auditFn: async () => ({
                kind: "ok",
                line: '{"status":"audited"}',
            }),
            printFn: (line) => printed.push(line),
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(printed, ['{"status":"audited"}']);
    assert.deepEqual(errors, []);
    assert.deepEqual(exits, []);
});

test("runAudit_usageError_printsTheErrorAndExitsTwo", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "diff",
        base: "nope",
        presentation: "min",
        deps: {
            auditFn: async () => ({
                kind: "usage-error",
                message: 'base ref "nope" does not resolve',
            }),
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(errors, ['audit: base ref "nope" does not resolve']);
    assert.deepEqual(exits, [2]);
});

test("runAudit_failure_printsTheErrorAndExitsOne", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            auditFn: async () => ({
                kind: "failure",
                message: "git ls-files failed",
            }),
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(errors, ["audit: git ls-files failed"]);
    assert.deepEqual(exits, [1]);
});

test("runAudit_selection_expandsDirectoriesAndHandsFilesToTheAudit", async () => {
    // Arrange
    const seen: Array<{
        repoRoot: string;
        mode: string;
        files?: readonly string[];
        presentation: string;
    }> = [];

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "files",
        selection: [{ path: "src", directory: true }],
        presentation: "full",
        deps: {
            trackedFilesFn: async () => ["src/a.mts", "src/b.mts", "other.ts"],
            auditFn: async (input) => {
                seen.push(input);
                return { kind: "ok", line: '{"status":"audited"}' };
            },
            printFn: () => undefined,
            errorFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(seen, [
        {
            repoRoot: "/repo",
            mode: "files",
            files: ["src/a.mts", "src/b.mts"],
            presentation: "full",
        },
    ]);
});

test("runAudit_selectionError_printsTheErrorAndExitsTwo", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];
    let audited = false;

    // Act
    await runAudit({
        repoRoot: "/repo",
        mode: "files",
        selection: [{ path: "missing.ts", directory: false }],
        presentation: "min",
        deps: {
            trackedFilesFn: async () => ["src/a.mts"],
            auditFn: async () => {
                audited = true;
                return { kind: "ok", line: "{}" };
            },
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.equal(audited, false);
    assert.deepEqual(errors, ["audit: --files: not in the git scope: missing.ts"]);
    assert.deepEqual(exits, [2]);
});

test("runReflect_ok_printsTheDocumentAndGuideWithoutExit", async () => {
    // Arrange
    const printed: string[] = [];
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runReflect({
        effort: "reflect-verb",
        repoRoot: "/repo",
        deps: {
            reflectFn: async () => ({
                kind: "ok",
                document: "# doc\n",
                guide: "# guide",
            }),
            printFn: (line) => printed.push(line),
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert — the document's trailing newline is the line terminator, not an extra line.
    assert.deepEqual(printed, ["# doc"]);
    assert.deepEqual(errors, ["# guide"]);
    assert.deepEqual(exits, []);
});

test("runReflect_usageError_printsTheErrorAndExitsTwo", async () => {
    // Arrange
    const printed: string[] = [];
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runReflect({
        effort: "e",
        repoRoot: "/repo",
        deps: {
            reflectFn: async () => ({
                kind: "usage-error",
                message: 'base ref "nope" does not resolve',
            }),
            printFn: (line) => printed.push(line),
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(printed, []);
    assert.deepEqual(errors, ['reflect: base ref "nope" does not resolve']);
    assert.deepEqual(exits, [2]);
});

test("runReflect_failure_printsTheErrorAndExitsOne", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runReflect({
        effort: "e",
        repoRoot: "/repo",
        deps: {
            reflectFn: async () => ({
                kind: "failure",
                message: "git status failed",
            }),
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.deepEqual(errors, ["reflect: git status failed"]);
    assert.deepEqual(exits, [1]);
});

test("runReflect_withBase_forwardsItToTheCollector", async () => {
    // Arrange
    const seen: Array<{ effort: string; repoRoot: string; base?: string }> = [];

    // Act
    await runReflect({
        effort: "reflect-verb",
        repoRoot: "/repo",
        base: "main",
        deps: {
            reflectFn: async (input) => {
                seen.push(input);
                return { kind: "ok", document: "", guide: "" };
            },
            printFn: () => undefined,
            errorFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(seen, [{ effort: "reflect-verb", repoRoot: "/repo", base: "main" }]);
});

test("runReflect_withoutBase_omitsTheBaseKey", async () => {
    // Arrange
    let hasBase = true;

    // Act
    await runReflect({
        effort: "reflect-verb",
        repoRoot: "/repo",
        deps: {
            reflectFn: async (input) => {
                hasBase = "base" in input;
                return { kind: "ok", document: "", guide: "" };
            },
            printFn: () => undefined,
            errorFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.equal(hasBase, false);
});

test("runExplain_printsOneJsonObjectAndDoesNotExit", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];

    // Act
    await runExplain({
        topic: "shell",
        repoRoot: "/repo",
        deps: {
            explainFn: async ({ topic }) => ({
                topic,
                kind: "step",
                owner: { side: "house", detail: "x" },
                doc: null,
                guidance: null,
                notice: "n",
            }),
            printFn: (line) => printed.push(line),
            errorFn: () => undefined,
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.equal(printed.length, 1, "exactly one JSON line on stdout");
    assert.equal(JSON.parse(printed[0]!).topic, "shell");
    assert.deepEqual(exits, []);
});

test("runExplain_unknownTopic_reportsToStderrAndExitsTwo", async () => {
    // Arrange
    const errors: string[] = [];
    const exits: number[] = [];

    // Act
    await runExplain({
        topic: "wat",
        repoRoot: "/repo",
        deps: {
            explainFn: async () => {
                throw new Error("unknown topic 'wat'");
            },
            printFn: () => undefined,
            errorFn: (line) => errors.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.match(errors[0]!, /unknown topic 'wat'/u);
    assert.deepEqual(exits, [2]);
});

test("explainStepIds_coverEveryOrchestratorStep", () => {
    // Act & Assert — the filter and its comparison are one statement.
    assert.deepEqual(
        EXPLAIN_STEP_IDS.filter((id) => id !== "bootstrap"),
        STEP_IDS,
    );
});

test("printUsage prints the result-verb usage line with flags", () => {
    // Arrange
    const lines: string[] = [];
    const output = {
        writeStdoutLine: ({ line }: { line: string }) => {
            lines.push(line);
        },
    };

    // Act
    printUsage({ output });

    // Assert
    assert.deepEqual(lines, [
        [
            "usage: defined comply [--min|--full] [--timings] | defined verify [--min|--full] [--timings] | defined scan [--files <paths…>] [--min|--full] [--timings] | defined explain <step-or-rule> | defined reflect --effort <name> [--base <ref>] | defined audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]",
            "  comply: bootstrap, repair and verify in one pass — the local and agent command; run it alone",
            "  verify: read-only CI pipeline check; scan: read-only static-tier try-out that never adopts (run comply for the full verdict)",
            "  Never chain comply && scan (or comply && verify): comply already ends with the same no-fix verification pass, so the second verb repeats every check and doubles CPU time for no new signal.",
            "  defined explain comply | verify | scan explains the run modes in full.",
            "  defined reflect renders the reflection report on stdout and its fill guide on stderr.",
            "  defined audit lists gate-circumvention findings as one JSON line; it is not a gate.",
        ].join("\n"),
    ]);
});

test("runSmoke probes /usr/bin/git in the container", async () => {
    // Act
    const result = await runSmoke({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        checkFiles: [],
    });

    // Assert
    assert.equal(result.status, "pass");
});

// #70 — bounded concurrency, deterministic reports, resources and cancellation.

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

/** Yield enough microtasks for the scheduler to launch and settle work. */
async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
    }
}

test("runPass_noFix_overlapsIndependentSteps", async () => {
    // Arrange
    const a = deferred<void>();
    const b = deferred<void>();
    const started: string[] = [];
    const step = (id: string, gate: { promise: Promise<void> }) => ({
        id,
        run: async () => {
            started.push(id);
            await gate.promise;
            return passed({});
        },
    });

    // Act
    const pass = runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [step("a", a), step("b", b)],
        concurrency: 2,
    });

    // Assert
    assert.deepEqual([...started].sort(), ["a", "b"], "independent steps run together");
    a.resolve();
    b.resolve();
    await pass;
});

test("runPass_noFix_serialisesStepsSharingAResource", async () => {
    // Arrange
    let active = 0;
    let peak = 0;
    const step = (id: string) => ({
        id,
        uses: [CONSUMER_COMMAND_RESOURCES.node],
        run: async () => {
            active += 1;
            peak = Math.max(peak, active);
            await flushMicrotasks();
            active -= 1;
            return passed({});
        },
    });

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [step("a"), step("b"), step("c")],
        concurrency: 4,
    });

    // Assert
    assert.equal(peak, 1, "resource holders never overlap");
});

test("runPass_noFix_serialisesConsumerStepsBehindTheArbitraryNamingCommand", async () => {
    // Arrange — naming reserves every ecosystem resource.
    const active = new Set<string>();
    const overlaps: string[][] = [];
    const step = (id: string, uses: readonly string[]) => ({
        id,
        uses,
        run: async () => {
            active.add(id);
            if (id === "naming" && active.size > 1) {
                overlaps.push([...active]);
            }
            await flushMicrotasks();
            active.delete(id);
            return passed({});
        },
    });

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            step("naming", ALL_CONSUMER_COMMAND_RESOURCES),
            step("node-coverage", [CONSUMER_COMMAND_RESOURCES.node]),
            step("dotnet", [CONSUMER_COMMAND_RESOURCES.dotnet]),
        ],
        concurrency: 3,
    });

    // Assert
    assert.deepEqual(overlaps, []);
});

test("runPass_noFix_overlapsConsumerStepsFromDifferentEcosystems", async () => {
    // Arrange — the node and dotnet consumer resources are independent.
    let active = 0;
    let peak = 0;
    const step = (id: string, resource: string) => ({
        id,
        uses: [resource],
        run: async () => {
            active += 1;
            peak = Math.max(peak, active);
            await flushMicrotasks();
            active -= 1;
            return passed({});
        },
    });

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            step("node-coverage", CONSUMER_COMMAND_RESOURCES.node),
            step("dotnet", CONSUMER_COMMAND_RESOURCES.dotnet),
        ],
        concurrency: 2,
    });

    // Assert
    assert.equal(peak, 2, "node and dotnet consumer commands overlap");
});

// Why use assertion-in-loop here: the loop releases one slot at a time and
// asserts the bound still holds; the message names the active count.
test("runPass_noFix_neverExceedsTheConcurrencyBound", async () => {
    // Arrange
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const steps = ["a", "b", "c", "d", "e"].map((id) => ({
        id,
        run: async () => {
            active += 1;
            peak = Math.max(peak, active);
            await new Promise<void>((resolve) => releases.push(resolve));
            active -= 1;
            return passed({});
        },
    }));

    // Act
    const pass = runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps,
        concurrency: 2,
    });

    // Assert
    assert.equal(active, 2, "two steps start at the bound");
    // Act & Assert — free one slot at a time and check the bound holds.
    for (let i = 0; i < steps.length; i += 1) {
        assert.ok(active <= 2, `active ${active} exceeded the bound`);
        releases.shift()?.();
        await flushMicrotasks();
    }

    // Assert
    const results = await pass;
    assert.equal(peak, 2);
    assert.equal(
        [...results.values()].every((r) => r.status === "pass"),
        true,
    );
});

test("runPass_noFix_blocksDependentsOfAFailedPrerequisite", async () => {
    // Arrange
    let dependentRan = false;

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            {
                id: "node-deps",
                run: async () => failed({ notice: "install failed" }),
            },
            {
                id: "node",
                needs: ["node-deps"],
                run: async () => {
                    dependentRan = true;
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.equal(results.get("node-deps")?.status, "fail");
    assert.equal(results.get("node")?.status, "blocked");
    assert.match(results.get("node")?.notice ?? "", /node-deps/u);
    assert.equal(dependentRan, false, "a blocked step never runs");
});

test("runPass_noFix_keepsStepOrderRegardlessOfCompletionOrder", async () => {
    // Arrange
    const first = deferred<void>();
    const second = deferred<void>();

    // Act
    const pass = runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        concurrency: 2,
        steps: [
            {
                id: "first",
                run: async () => {
                    await first.promise;
                    return passed({});
                },
            },
            {
                id: "second",
                run: async () => {
                    await second.promise;
                    return passed({});
                },
            },
        ],
    });

    // Assert — the later step completes first; the report keeps step order.
    second.resolve();
    await flushMicrotasks();
    first.resolve();
    const results = await pass;
    assert.deepEqual([...results.keys()], ["first", "second"]);
});

test("runPass_noFix_emitsTimingsInStepOrder", async () => {
    // Arrange
    const labels: string[] = [];
    const timings: Timings = { record: (label) => labels.push(label) };
    const first = deferred<void>();
    const second = deferred<void>();

    // Act
    const pass = runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        timings,
        concurrency: 2,
        steps: [
            {
                id: "first",
                run: async () => {
                    await first.promise;
                    return passed({});
                },
            },
            {
                id: "second",
                run: async () => {
                    await second.promise;
                    return passed({});
                },
            },
        ],
    });

    // Assert — resolve the later step first, then check the timing order.
    second.resolve();
    await flushMicrotasks();
    first.resolve();
    await pass;
    assert.deepEqual(labels, ["no-fix/first", "no-fix/second"]);
});

test("runPass_fix_runsStepsSequentially", async () => {
    // Arrange
    let active = 0;
    let peak = 0;
    const steps = ["a", "b", "c"].map((id) => ({
        id,
        run: async () => {
            active += 1;
            peak = Math.max(peak, active);
            await flushMicrotasks();
            active -= 1;
            return passed({});
        },
    }));

    // Act
    await runPass({
        mode: "fix",
        repoRoot: "/repo",
        files: [],
        steps,
        concurrency: 4,
    });

    // Assert
    assert.equal(peak, 1, "repair never runs steps together");
});

test("runPass_noFix_signal_cancelsUnstartedSteps", async () => {
    // Arrange
    const controller = new AbortController();
    controller.abort();
    const touched: string[] = [];

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        signal: controller.signal,
        concurrency: 1,
        steps: [
            {
                id: "a",
                run: async () => {
                    touched.push("a");
                    return passed({});
                },
            },
            {
                id: "b",
                run: async () => {
                    touched.push("b");
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(touched, [], "no step starts after abort");
    assert.equal(results.get("a")?.status, "error");
    assert.match(results.get("a")?.notice ?? "", /cancelled/u);
    assert.equal(results.get("b")?.status, "error");
});

test("runPass_noFix_signal_stopsLaunchingFurtherSteps", async () => {
    // Arrange
    const controller = new AbortController();
    const firstDone = deferred<void>();
    const started: string[] = [];

    // Act
    const pass = runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        signal: controller.signal,
        concurrency: 1,
        steps: [
            {
                id: "a",
                run: async () => {
                    started.push("a");
                    await firstDone.promise;
                    return passed({});
                },
            },
            {
                id: "b",
                run: async () => {
                    started.push("b");
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(started, ["a"], "only the first step starts at bound 1");

    // Act
    controller.abort();
    firstDone.resolve();
    const results = await pass;

    // Assert
    assert.deepEqual(started, ["a"], "the pending step never starts");
    assert.equal(results.get("a")?.status, "pass", "a running step completes");
    assert.match(results.get("b")?.notice ?? "", /cancelled/u);
});

test("cancellableRunner_forwardsTheSignalToTheWrappedRunner", async () => {
    // Arrange
    const controller = new AbortController();
    const seen: Array<AbortSignal | undefined> = [];
    const fake = (async (options: { signal?: AbortSignal }): Promise<CommandResult> => {
        seen.push(options.signal);
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as unknown as typeof import("../lib/proc.mts").run;
    const runner = cancellableRunner({
        runner: fake,
        signal: controller.signal,
    });

    // Act
    await runner({ cmd: "true" });

    // Assert
    assert.equal(seen[0], controller.signal);
});

// Why use ambient-environment here: the test sets, overrides and restores
// DEFINED_CONCURRENCY because the env overlay is the behaviour under test.
test("resolveConcurrency_prefersOverrideThenEnvThenDefault", () => {
    // Arrange
    const previous = process.env.DEFINED_CONCURRENCY;

    // Act & Assert
    try {
        delete process.env.DEFINED_CONCURRENCY;
        assert.equal(resolveConcurrency(), DEFAULT_CONCURRENCY);
        process.env.DEFINED_CONCURRENCY = "7";
        assert.equal(resolveConcurrency(), 7);
        assert.equal(resolveConcurrency({ override: 2 }), 2);
        process.env.DEFINED_CONCURRENCY = "0";
        assert.equal(resolveConcurrency(), DEFAULT_CONCURRENCY);
        process.env.DEFINED_CONCURRENCY = "nonsense";
        assert.equal(resolveConcurrency(), DEFAULT_CONCURRENCY);
    } finally {
        if (previous === undefined) {
            delete process.env.DEFINED_CONCURRENCY;
        } else {
            process.env.DEFINED_CONCURRENCY = previous;
        }
    }
});

test("acquireComplyLock_busy_printsTheBusyResultAndExits", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];
    const lock: LockInfo = {
        pid: 99,
        startedAt: "2026-10-04T00:00:00.000Z",
        checkout: "/repo",
        command: "comply",
    };

    // Act
    const handle = await acquireComplyLock({
        repoRoot: "/repo",
        files: ["src/a.ts"],
        deps: {
            absoluteGitDirFn: async () => "/repo/.git",
            acquireLockFn: () =>
                ({
                    kind: "busy",
                    lock,
                    newerThanRun: ["src/a.ts"],
                }) satisfies AcquireLockResult,
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.equal(handle, undefined, "a contended run takes no handle");
    assert.deepEqual(exits, [1], "busy is a non-zero exit, never green");
    assert.deepEqual(JSON.parse(printed[0]!), {
        status: "busy",
        lock,
        newerThanRun: ["src/a.ts"],
    });
});

test("acquireComplyLock_acquired_returnsTheHandleAndDoesNotExit", async () => {
    // Arrange
    const printed: string[] = [];
    const exits: number[] = [];
    let released = 0;

    // Act
    const handle = await acquireComplyLock({
        repoRoot: "/repo",
        files: [],
        deps: {
            absoluteGitDirFn: async () => "/repo/.git",
            acquireLockFn: () =>
                ({
                    kind: "acquired",
                    handle: {
                        path: "/repo/.git/defined.lock",
                        info: {
                            pid: 1,
                            startedAt: "2026-10-04T00:00:00.000Z",
                            checkout: "/repo",
                            command: "comply",
                        },
                        release: () => {
                            released += 1;
                        },
                    },
                }) satisfies AcquireLockResult,
            printFn: (line) => printed.push(line),
            exitFn: (code) => exits.push(code),
        },
    });

    // Assert
    assert.notEqual(handle, undefined);
    handle?.release();
    assert.equal(released, 1, "the caller releases the lock it was given");
    assert.deepEqual(printed, []);
    assert.deepEqual(exits, []);
});

test("runPass keeps the whole inventory for the scratch and narrows the checks", async () => {
    // Arrange
    const seen: { files: string[]; checkFiles: string[] }[] = [];
    const files = ["src/app/main.ts", "terraform/main.tf"];

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files,
        scope: ["src/**"],
        steps: [
            {
                id: "node",
                run: async ({ files: all, checkFiles }) => {
                    seen.push({ files: all, checkFiles });
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(seen, [{ files, checkFiles: ["src/app/main.ts"] }]);
});

test("runPass leaves the whole inventory in place when no scope is declared", async () => {
    // Arrange
    const seen: string[][] = [];
    const files = ["src/app/main.ts", "terraform/main.tf"];

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files,
        steps: [
            {
                id: "node",
                run: async ({ checkFiles }) => {
                    seen.push(checkFiles);
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(seen, [files]);
});

test("runPass fails the scoped steps when the scope matches nothing", async () => {
    // Arrange
    const touched: string[] = [];

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: ["src/app/main.ts"],
        scope: ["docs/**"],
        steps: [
            {
                id: "node",
                scoped: true,
                run: async () => {
                    touched.push("node");
                    return passed({});
                },
            },
            {
                id: "workflow",
                run: async () => {
                    touched.push("workflow");
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(touched, ["workflow"], "gate machinery still runs");
    assert.equal(results.get("node")?.status, "error");
    assert.match(
        results.get("node")?.errors?.[0]?.message ?? "",
        /scope: scope\.include matches no file in the git scope \(1 selector\(s\)\)/u,
    );
});

test("the run plan scopes exactly the content checks", async () => {
    // Arrange
    const expected = [
        "architecture",
        "eslint",
        "node",
        "purity",
        "shell",
        "test-hygiene",
        "tofu",
        "yaml",
    ];

    // Act
    const actual = [...SCOPED_STEP_IDS].sort();

    // Assert
    assert.deepEqual(actual, expected);
});

test("every run-plan step is scoped, whole-repo judging or machinery", () => {
    // Arrange — a new step must be classified here, so the `--files` notice
    // cannot claim to name every step that still judges the repository.
    const machinery = ["node-deps", "smoke"];
    const classified = new Set([...SCOPED_STEP_IDS, ...WHOLE_REPO_STEP_IDS, ...machinery]);

    // Act
    const actual = [...classified].sort();

    // Assert
    assert.deepEqual(actual, [...STEP_IDS].sort());
});

/**
 * A temp repo whose `.defined.json` declares `scope.include: ["src/**"]`, so a
 * gate run can resolve a real config without a bootstrap phase.
 */
async function withScopedConfig(run: (repoRoot: string) => Promise<void>): Promise<void> {
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-scope-"));
    await writeFile(
        join(repoRoot, ".defined.json"),
        JSON.stringify({ scope: { include: ["src/**"] } }),
    );
    try {
        await run(repoRoot);
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }
}

test("runGate_scan passes the declared scope to the pass", async () => {
    // Arrange
    const scopes: (string[] | undefined)[] = [];

    // Act
    await withScopedConfig(async (repoRoot) => {
        await runGate({
            verb: "scan",
            repoRoot,
            files: [],
            deps: {
                runPassFn: async (input) => {
                    scopes.push(input.scope);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    });

    // Assert
    assert.deepEqual(scopes, [["src/**"]]);
});

test("runGate_scan defaults to oxfmt when .defined.json omits formatter", async () => {
    // Arrange
    const formatters: (string | undefined)[] = [];
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
    await writeFile(join(repoRoot, ".defined.json"), "{}\n");
    try {
        // Act
        await runGate({
            verb: "scan",
            repoRoot,
            files: [],
            deps: {
                runPassFn: async (input) => {
                    formatters.push(input.formatter);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    assert.deepEqual(formatters, ["oxfmt"]);
});

test("runGate_scan passes an explicitly configured prettier formatter to the pass", async () => {
    // Arrange
    const formatters: (string | undefined)[] = [];
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
    await writeFile(join(repoRoot, ".defined.json"), JSON.stringify({ formatter: "prettier" }));
    try {
        // Act
        await runGate({
            verb: "scan",
            repoRoot,
            files: [],
            deps: {
                runPassFn: async (input) => {
                    formatters.push(input.formatter);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    assert.deepEqual(formatters, ["prettier"]);
});

test("runGate comply passes the seeded gate-owned targets to both passes", async () => {
    // Arrange
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-owned-"));
    await writeFile(join(repoRoot, ".defined.json"), JSON.stringify({ seed: ["eslintConfig"] }));
    const claimed: (readonly string[] | undefined)[] = [];
    try {
        // Act
        await runGate({
            verb: "comply",
            repoRoot,
            files: [],
            deps: {
                runSetupFn: async () => undefined,
                checkSetupFn: async () => cleanSetup(),
                trackedFilesFn: async () => [],
                runPassFn: async (input) => {
                    claimed.push(input.gateOwnedFiles);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    const expected = [
        "eslint.config.mjs",
        "eslint-env.mjs",
        "cognitive-complexity.mjs",
        "no-boolean-flag.mjs",
        "duplicate-shapes.mjs",
        "regex-density.mjs",
        "ast-walk.mjs",
    ];
    assert.deepEqual(claimed, [expected, expected]);
});

test("runGate comply re-syncs gate-owned files after repair before verification", async () => {
    // Arrange
    const events: string[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        deps: {
            runSetupFn: async () => {
                events.push("setup");
            },
            checkSetupFn: async () => {
                events.push("check");
                return cleanSetup();
            },
            trackedFilesFn: async () => {
                events.push("tracked");
                return [];
            },
            runPassFn: async ({ mode }) => {
                events.push(mode);
                return allGreen();
            },
            printFn: () => undefined,
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(events, ["setup", "tracked", "fix", "setup", "tracked", "no-fix", "check"]);
});

// Why not use property here: fixed verb wiring cases, not a generated domain
const MALFORMED_FORMATTER_CONFIG_CASES = [
    { mode: "scan" as const, expected: ["oxfmt"] },
    { mode: "verify" as const, expected: ["oxfmt"] },
    { mode: "comply" as const, expected: ["oxfmt", "oxfmt"] },
];

for (const row of MALFORMED_FORMATTER_CONFIG_CASES) {
    test(`runGate_${row.mode}_fallsBackToOxfmtWhenConfigIsInvalid`, async () => {
        // Arrange
        const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
        await writeFile(join(repoRoot, ".defined.json"), "{ not json");
        const formatters: (string | undefined)[] = [];
        try {
            // Act
            await runGate({
                verb: row.mode,
                repoRoot,
                files: [],
                deps: {
                    ...(row.mode === "comply"
                        ? {
                              runSetupFn: async () => undefined,
                              trackedFilesFn: async () => [],
                          }
                        : {}),
                    ...(row.mode === "scan" ? {} : { checkSetupFn: async () => cleanSetup() }),
                    runPassFn: async (input) => {
                        formatters.push(input.formatter);
                        return allGreen();
                    },
                    printFn: () => undefined,
                    exitFn: () => undefined,
                },
            });
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }

        // Assert
        assert.deepEqual(formatters, row.expected);
    });
}

test("runGate_comply passes the configured prettier formatter to both passes", async () => {
    // Arrange
    const formatters: (string | undefined)[] = [];
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-formatter-"));
    await writeFile(join(repoRoot, ".defined.json"), JSON.stringify({ formatter: "prettier" }));
    try {
        // Act
        await runGate({
            verb: "comply",
            repoRoot,
            files: [],
            deps: {
                runSetupFn: async () => undefined,
                checkSetupFn: async () => cleanSetup(),
                trackedFilesFn: async () => [],
                runPassFn: async (input) => {
                    formatters.push(input.formatter);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    assert.deepEqual(formatters, ["prettier", "prettier"]);
});

test("runGate_comply passes the declared scope to both passes", async () => {
    // Arrange
    const scopes: (string[] | undefined)[] = [];

    // Act
    await withScopedConfig(async (repoRoot) => {
        await runGate({
            verb: "comply",
            repoRoot,
            files: [],
            deps: {
                runSetupFn: async () => undefined,
                checkSetupFn: async () => cleanSetup(),
                trackedFilesFn: async () => [],
                runPassFn: async (input) => {
                    scopes.push(input.scope);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    });

    // Assert
    assert.deepEqual(scopes, [["src/**"], ["src/**"]]);
});

test("runGate_scan_surfacesTheConsumerConfigDriftWithoutBootstrap", async () => {
    // Arrange
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-scan-scope-"));
    await writeFile(
        join(repoRoot, ".defined.json"),
        JSON.stringify({ scope: { include: ["src/**"] } }),
    );
    const printed: string[] = [];
    try {
        // Act
        await runGate({
            verb: "scan",
            repoRoot,
            files: [],
            deps: {
                runPassFn: async () => allGreen(),
                printFn: (line) => printed.push(line),
                exitFn: () => undefined,
            },
        });
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }

    // Assert
    const result = parsePrinted(printed);
    assert.equal(result.status, "compliant");
    assert.equal(result.notices?.length, 2);
    assert.match(
        result.notices?.[0]?.message ?? "",
        /scope\.include: narrows the content checks to 1 selector\(s\)/u,
    );
    assert.equal(result.notices?.[1]?.kind, "selection");
});

test("runPass narrows every scoped step to the review files", async () => {
    // Arrange
    const scoped: string[][] = [];
    const whole: string[][] = [];

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: ["src/a.ts", "src/b.mts", "docs/c.md"],
        scope: ["src/**"],
        reviewFiles: ["docs/c.md", "src/b.mts"],
        steps: [
            {
                id: "scoped-probe",
                scoped: true,
                run: async ({ checkFiles }) => {
                    scoped.push(checkFiles);
                    return passed({});
                },
            },
            {
                id: "whole-probe",
                run: async ({ files: inventory }) => {
                    whole.push(inventory);
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(
        scoped,
        [["src/b.mts", "docs/c.md"]],
        "the selection replaces scope.include and keeps inventory order",
    );
    assert.deepEqual(
        whole,
        [["src/a.ts", "src/b.mts", "docs/c.md"]],
        "unscoped steps keep the whole inventory",
    );
});

test("runPass fails the scoped steps when the review files match no inventory", async () => {
    // Arrange
    const touched: string[] = [];

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: ["src/a.ts"],
        reviewFiles: ["src/ignored.log"],
        steps: [
            {
                id: "scoped-probe",
                scoped: true,
                run: async () => {
                    touched.push("scoped-probe");
                    return passed({});
                },
            },
            {
                id: "whole-probe",
                run: async () => {
                    touched.push("whole-probe");
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.deepEqual(touched, ["whole-probe"], "machinery still reports");
    assert.match(
        results.get("scoped-probe")?.errors?.[0]?.message ?? "",
        /files: --files selection matches no file in the git scope \(1 path\(s\)\)/u,
    );
    assert.equal(results.get("whole-probe")?.status, "pass");
});

test("selectReviewFiles keeps inventory order and drops duplicates", () => {
    // Act
    const selected = selectReviewFiles({
        files: ["src/c.md", "src/a.ts", "src/b.mts"],
        selection: [
            { path: "src/a.ts", directory: false },
            { path: "src/c.md", directory: false },
            { path: "src/a.ts", directory: false },
        ],
    });

    // Assert
    assert.deepEqual(selected, ["src/c.md", "src/a.ts"]);
});

test("selectReviewFiles expands a directory to its inventory files", () => {
    // Act
    const selected = selectReviewFiles({
        files: ["lib/adapters/fs.test.mts", "lib/adapters/clock.mts", "lib/idle.mts"],
        selection: [{ path: "lib/adapters", directory: true }],
    });

    // Assert
    assert.deepEqual(selected, ["lib/adapters/fs.test.mts", "lib/adapters/clock.mts"]);
});

test("selectReviewFiles directory expansion stops at the path boundary", () => {
    // Act
    const selected = selectReviewFiles({
        files: ["src/a.ts", "src2/b.ts"],
        selection: [{ path: "src", directory: true }],
    });

    // Assert
    assert.deepEqual(selected, ["src/a.ts"]);
});

test("selectReviewFiles deduplicates a file named both directly and through its directory", () => {
    // Act
    const selected = selectReviewFiles({
        files: ["src/a.ts", "src/b.ts", "other.ts"],
        selection: [
            { path: "src", directory: true },
            { path: "src/b.ts", directory: false },
        ],
    });

    // Assert
    assert.deepEqual(selected, ["src/a.ts", "src/b.ts"]);
});

test("selectReviewFiles expands the repository root to every inventory file", () => {
    // Act
    const selected = selectReviewFiles({
        files: ["a.ts", "nested/b.ts"],
        selection: [{ path: ".", directory: true }],
    });

    // Assert
    assert.deepEqual(selected, ["a.ts", "nested/b.ts"]);
});

test("selectReviewFiles rejects a directory with no inventory file", () => {
    // Act & Assert — dropping it would narrow the run behind the operator's back.
    assert.throws(
        () =>
            selectReviewFiles({
                files: ["src/a.ts"],
                selection: [{ path: "ignored", directory: true }],
            }),
        /--files: directory matches no file in the git scope: ignored/u,
    );
});

test("selectReviewFiles rejects a path outside the git inventory", () => {
    // Act & Assert — dropping it would narrow the run behind the operator's back.
    assert.throws(
        () =>
            selectReviewFiles({
                files: ["src/a.ts"],
                selection: [
                    { path: "src/a.ts", directory: false },
                    { path: "src/b.ts", directory: false },
                ],
            }),
        /--files: not in the git scope: src\/b\.ts/u,
    );
});

test("runGate_scan passes the review files to the pass", async () => {
    // Arrange
    const seen: (readonly string[] | undefined)[] = [];

    // Act
    await withScopedConfig(async (repoRoot) => {
        await runGate({
            verb: "scan",
            repoRoot,
            files: [],
            reviewFiles: ["src/a.test.ts"],
            deps: {
                runPassFn: async (input) => {
                    seen.push(input.reviewFiles);
                    return allGreen();
                },
                printFn: () => undefined,
                exitFn: () => undefined,
            },
        });
    });

    // Assert
    assert.deepEqual(seen, [["src/a.test.ts"]]);
});

test("runGate_scan discloses the steps a file selection leaves whole", async () => {
    // Arrange
    const printed: string[] = [];

    // Act
    await runGate({
        verb: "scan",
        repoRoot: "/repo",
        files: ["src/a.ts"],
        reviewFiles: ["src/a.ts"],
        deps: {
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    const result = parsePrinted(printed);
    assert.deepEqual(result.notices, [
        {
            kind: "selection",
            message:
                "scan --files: narrowed node, eslint, purity, architecture, test-hygiene, shell, yaml, tofu to 1 file(s); repo-wide checks: naming, workflow; skipped dynamic steps: node-checks, typecheck, node-coverage, dotnet, dotnet-coverage, naming.command, tofu init/validate; scan never repairs — run comply for the full verdict (coverage floors, typecheck and test execution need comply)",
        },
    ]);
});

test("runGate_scan names the skipped steps without a file list", async () => {
    // Arrange
    const printed: string[] = [];

    // Act
    await runGate({
        verb: "scan",
        repoRoot: "/repo",
        files: ["src/a.ts"],
        deps: {
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(parsePrinted(printed).notices, [
        {
            kind: "selection",
            message:
                "scan: static tier — skipped dynamic steps: node-checks, typecheck, node-coverage, dotnet, dotnet-coverage, naming.command, tofu init/validate; scan never repairs — run comply for the full verdict (coverage floors, typecheck and test execution need comply)",
        },
    ]);
});

// Why use assertion-in-loop here: settleExit mirrors its argument, and the
// loop covers the one small table of exit codes, each named in the message.
test("settleExit records the status without ending the process", () => {
    // Arrange — node:test shares this process, so the previous status is
    // restored afterwards rather than leaking a failing status onto the suite.
    const previous = process.exitCode;

    try {
        for (const exitCode of [0, 1, 2]) {
            // Act
            settleExit(exitCode);

            // Assert
            assert.equal(process.exitCode, exitCode, `process.exitCode must be ${exitCode}`);
        }
    } finally {
        process.exitCode = previous;
    }
});

test("runPass_noFix_runsDependentsOfASkippedPrerequisite", async () => {
    // Arrange — a clean skip lets the dependent proceed.
    let dependentRan = false;

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        steps: [
            {
                id: "node-deps",
                run: async () =>
                    ({
                        status: "skip",
                        notice: "nothing to restore",
                    }) as StepResult,
            },
            {
                id: "node",
                needs: ["node-deps"],
                run: async () => {
                    dependentRan = true;
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.equal(results.get("node-deps")?.status, "skip");
    assert.equal(results.get("node")?.status, "pass");
    assert.equal(dependentRan, true, "a skip is a clean prerequisite");
});

test("runSmoke names the trimmed git version in its notice", async () => {
    // Arrange — the probe prints its version with surrounding whitespace.
    const runner = (async () => ({
        status: 0,
        stdout: "  git version 2.42.0  \n",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../lib/proc.mts").run;

    // Act
    const result = await runSmoke({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        checkFiles: [],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "container exec ok (git version 2.42.0)");
});

test("runPass omits reviewFiles when the selection is undefined", async () => {
    // Arrange — capture the step input object the pass builds.
    const seen: unknown[] = [];
    const step = {
        id: "a",
        run: async (input: unknown) => {
            seen.push(input);
            return passed({});
        },
    };

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        reviewFiles: undefined,
        steps: [step],
    });

    // Assert
    assert.equal(
        "reviewFiles" in (seen[0] as Record<string, unknown>),
        false,
        "an undefined selection must not be carried as a key",
    );
});

test("runPass carries reviewFiles when the selection is defined", async () => {
    // Arrange
    const seen: unknown[] = [];
    const step = {
        id: "a",
        run: async (input: unknown) => {
            seen.push(input);
            return passed({});
        },
    };

    // Act
    await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        reviewFiles: ["a.ts"],
        steps: [step],
    });

    // Assert
    assert.deepEqual((seen[0] as { reviewFiles?: readonly string[] }).reviewFiles, ["a.ts"]);
});

test("reviewFilesInput spreads nothing for an undefined selection", () => {
    // Act
    const input = reviewFilesInput(undefined);

    // Assert
    assert.deepEqual(input, {});
    assert.equal("reviewFiles" in input, false);
});

test("reviewFilesInput spreads a defined selection", () => {
    // Act
    const input = reviewFilesInput(["a.ts"]);

    // Assert
    assert.deepEqual(input, { reviewFiles: ["a.ts"] });
});

test("runGate comply calls setup with the repo root", async () => {
    // Arrange — capture the setup options.
    let seen: unknown;

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        deps: {
            runSetupFn: async (options) => {
                seen = options;
            },
            runPassFn: async () => allGreen(),
            checkSetupFn: async () => cleanSetup(),
            trackedFilesFn: async () => [],
            printFn: () => {},
            exitFn: () => {},
        },
    });

    // Assert
    assert.deepEqual(seen, { startDir: "/repo" });
});

test("runPass_fix_stopsBeforeAStartedStepWhenAlreadyAborted", async () => {
    // Arrange — a pre-aborted signal and a step that would record a run.
    let ran = false;
    const controller = new AbortController();
    controller.abort();

    // Act
    const results = await runPass({
        mode: "fix",
        repoRoot: "/repo",
        files: [],
        signal: controller.signal,
        steps: [
            {
                id: "first",
                run: async () => {
                    ran = true;
                    return passed({});
                },
            },
        ],
    });

    // Assert
    assert.equal(ran, false, "an aborted repair runs no step");
    assert.equal(results.get("first")?.status, "error");
});

test("runGate comply timings name the setup phase", async () => {
    // Arrange
    const notified: string[] = [];

    // Act
    await runGate({
        verb: "comply",
        repoRoot: "/repo",
        files: [],
        diagnostics: (line) => notified.push(line),
        deps: {
            runSetupFn: async () => {},
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            trackedFilesFn: async () => [],
            printFn: () => {},
            exitFn: () => {},
        },
    });

    // Assert
    assert.ok(
        notified.some((line) => /^defined: timing setup \d+ms$/u.test(line)),
        "the timings sink names the setup phase",
    );
});

test("the step plan declares its prerequisites and resources", () => {
    // Arrange — the dependency shape the scheduler and report rely on.
    const byId = new Map(STEP_PLAN.map((entry) => [entry.id, entry]));
    const consumerSteps = [
        "naming",
        "node-checks",
        "node-coverage",
        "dotnet",
        "dotnet-coverage",
        "tofu",
    ];

    // Act
    const observed = {
        ids: STEP_PLAN.map((entry) => entry.id),
        scoped: STEP_PLAN.filter((entry) => entry.scoped).map((entry) => entry.id),
        needs: ["node", "eslint", "node-checks", "typecheck", "node-coverage"].map(
            (id) => byId.get(id)?.needs,
        ),
        dotnetNeeds: byId.get("dotnet-coverage")?.needs,
        uses: consumerSteps.map((id) => byId.get(id)?.uses),
        independentUses: ["purity", "architecture", "shell", "yaml", "smoke"].map(
            (id) => byId.get(id)?.uses,
        ),
    };

    // Assert
    assert.deepEqual(observed.ids, STEP_IDS);
    assert.deepEqual([...observed.scoped].sort(), [...SCOPED_STEP_IDS].sort());
    assert.deepEqual(observed.needs, Array(5).fill(["node-deps"]));
    assert.deepEqual(observed.dotnetNeeds, ["dotnet"]);
    assert.deepEqual(observed.uses, [
        ALL_CONSUMER_COMMAND_RESOURCES,
        [CONSUMER_COMMAND_RESOURCES.node],
        [CONSUMER_COMMAND_RESOURCES.node],
        [CONSUMER_COMMAND_RESOURCES.dotnet],
        [CONSUMER_COMMAND_RESOURCES.dotnet],
        [CONSUMER_COMMAND_RESOURCES.tofu],
    ]);
    assert.deepEqual(
        observed.independentUses,
        observed.independentUses.map(() => []),
    );
});

test("cancellableRunner returns the runner unchanged without a signal", () => {
    // Arrange
    const runner = (async () => ({
        status: 0,
        stdout: "",
        stderr: "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    })) as typeof import("../lib/proc.mts").run;

    // Act
    const wrapped = cancellableRunner({ runner });

    // Assert
    assert.equal(wrapped, runner, "no signal means no wrapper");
});

test("a scheduled pass cancelled before start names each pending step", async () => {
    // Arrange
    const controller = new AbortController();
    controller.abort();

    // Act
    const results = await runPass({
        mode: "no-fix",
        repoRoot: "/repo",
        files: [],
        signal: controller.signal,
        steps: [
            {
                id: "first",
                run: async () => passed({}),
            },
        ],
    });

    // Assert
    assert.equal(results.get("first")?.status, "error");
    assert.match(results.get("first")?.notice ?? "", /first: cancelled before start/u);
});

test("runGate reports the ratchet notices resolved before the pass", async () => {
    // Arrange
    const printed: string[] = [];
    const notice = {
        kind: "config" as const,
        file: ".defined.json",
        message: "first adoption: the working config is the baseline",
    };

    // Act
    await runGate({
        verb: "verify",
        repoRoot: "/repo",
        files: [],
        presentation: "full",
        deps: {
            checkSetupFn: async () => cleanSetup(),
            runPassFn: async () => allGreen(),
            printFn: (line) => printed.push(line),
            ratchetNotices: [notice],
            exitFn: () => undefined,
        },
    });

    // Assert
    assert.deepEqual(parsePrinted(printed).notices, [notice]);
});

test("guardFailure renders a blocked run as a ratchet execution error", () => {
    // Act
    const result = guardFailure(new Error("no base revision"));

    // Assert
    assert.deepEqual(result, {
        status: "not_compliant",
        results: { ratchet: "error" },
        errors: [
            {
                check: "ratchet",
                kind: "execution",
                message: "no base revision",
            },
        ],
    });
});

test("createContextOrExit resolves the context from the process cwd", async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), "quality-comply-ctx-"));
    try {
        await mkdir(join(root, ".git"));
        const parsed = parseCommand({ argv: ["scan"] });
        const process = fakeProcess({ cwd: () => root });

        // Act
        const ctx = await createContextOrExit(parsed, process);

        // Assert
        assert.equal(ctx?.verb, "scan");
        assert.equal(ctx?.repoRoot, await realpath(root));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("createContextOrExit reports an invalid selection and sets exit 2", async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), "quality-comply-ctx-fail-"));
    try {
        await mkdir(join(root, ".git"));
        const parsed = parseCommand({
            argv: ["scan", "--files", "missing.txt"],
        });
        const stderr: string[] = [];
        const exits: number[] = [];
        const process = fakeProcess({
            cwd: () => root,
            writeStderrLine: ({ line }) => stderr.push(line),
            setExitCode: ({ code }) => exits.push(code),
        });

        // Act
        const ctx = await createContextOrExit(parsed, process);

        // Assert
        assert.equal(ctx, undefined);
        assert.deepEqual(exits, [2]);
        assert.match(stderr[0] ?? "", /no such file/u);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("main prints usage and exits cleanly for --help", async () => {
    // Arrange
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exits: number[] = [];
    const process = fakeProcess({
        argv: () => ["node", "comply", "--help"],
        writeStdoutLine: ({ line }) => stdout.push(line),
        writeStderrLine: ({ line }) => stderr.push(line),
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await main({
        process,
        io: {
            print: (line) => stdout.push(line),
            error: (line) => stderr.push(line),
        },
    });

    // Assert
    assert.equal(stdout.length, 1);
    assert.match(stdout[0]!, /^usage: defined comply/u);
    assert.deepEqual(stderr, []);
    assert.deepEqual(exits, []);
});

test("main prints usage and exits cleanly for subcommand --help", async () => {
    // Arrange
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exits: number[] = [];
    const process = fakeProcess({
        argv: () => ["node", "comply", "reflect", "--help"],
        writeStdoutLine: ({ line }) => stdout.push(line),
        writeStderrLine: ({ line }) => stderr.push(line),
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await main({
        process,
        io: {
            print: (line) => stdout.push(line),
            error: (line) => stderr.push(line),
        },
    });

    // Assert
    assert.equal(stdout.length, 1);
    assert.match(stdout[0]!, /^usage: defined comply/u);
    assert.deepEqual(stderr, []);
    assert.deepEqual(exits, []);
});

test("main reports a usage error and sets exit 2", async () => {
    // Arrange
    const stdout: string[] = [];
    const errors: string[] = [];
    const exits: number[] = [];
    const process = fakeProcess({
        argv: () => ["node", "comply", "--bogus"],
        writeStdoutLine: ({ line }) => stdout.push(line),
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await main({
        process,
        io: {
            print: () => undefined,
            error: (line) => errors.push(line),
        },
    });

    // Assert
    assert.equal(errors.length, 1);
    assert.match(stdout[0]!, /^usage: defined comply/u);
    assert.deepEqual(exits, [2]);
});

test("main dispatches a parsed command through runParsed", async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), "quality-comply-main-"));
    try {
        const stderr: string[] = [];
        const exits: number[] = [];
        const process = fakeProcess({
            argv: () => ["node", "comply", "verify"],
            cwd: () => root,
            writeStderrLine: ({ line }) => stderr.push(line),
            setExitCode: ({ code }) => exits.push(code),
        });

        // Act
        await main({
            process,
            io: { print: () => undefined, error: () => undefined },
        });

        // Assert
        assert.equal(exits[0], 2);
        assert.match(stderr[0] ?? "", /no \.git found/u);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("runParsed returns when context creation fails", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["scan"] });
    let prepared = false;

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => undefined,
            prepareRunFn: async () => {
                prepared = true;
                return { kind: "selection-error", message: "unused" };
            },
        },
    );

    // Assert
    assert.equal(prepared, false);
});

test("runParsed audit dispatches without ratchet, lock or gate", async () => {
    // Arrange
    const parsed = parseCommand({
        argv: ["audit", "--diff", "--base", "main"],
    });
    const seen: Array<{
        repoRoot: string;
        mode: string;
        base?: string;
        presentation: string;
    }> = [];

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "audit",
                repoRoot: "/repo",
                presentation: "full",
                timings: false,
            }),
            runAuditFn: async (input) => {
                seen.push(input);
            },
            prepareRunFn: async () => {
                throw new Error("audit must not open the ratchet");
            },
            acquireLockFn: async () => {
                throw new Error("audit must not take the lock");
            },
            runGateFn: async () => {
                throw new Error("audit must not run the gate");
            },
        },
    );

    // Assert
    assert.deepEqual(seen, [
        {
            repoRoot: "/repo",
            mode: "diff",
            base: "main",
            presentation: "full",
        },
    ]);
});

test("runParsed audit repo mode is the default dispatch", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["audit"] });
    const seen: Array<{
        repoRoot: string;
        mode: string;
        presentation: string;
    }> = [];

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "audit",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            runAuditFn: async (input) => {
                seen.push(input);
            },
        },
    );

    // Assert
    assert.deepEqual(seen, [{ repoRoot: "/repo", mode: "repo", presentation: "min" }]);
});

test("runParsed audit files mode forwards the resolved selection", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["audit", "--files", "src/a.mts"] });
    const seen: Array<{
        repoRoot: string;
        mode: string;
        selection?: readonly { path: string; directory: boolean }[];
        presentation: string;
    }> = [];

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "audit",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
                files: [{ path: "src/a.mts", directory: false }],
            }),
            runAuditFn: async (input) => {
                seen.push(input);
            },
        },
    );

    // Assert
    assert.deepEqual(seen, [
        {
            repoRoot: "/repo",
            mode: "files",
            selection: [{ path: "src/a.mts", directory: false }],
            presentation: "min",
        },
    ]);
});

test("runParsed reflect dispatches without ratchet, lock or gate", async () => {
    // Arrange
    const parsed = parseCommand({
        argv: ["reflect", "--effort", "reflect-verb", "--base", "main"],
    });
    const seen: Array<{ effort: string; repoRoot: string; base?: string }> = [];

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "reflect",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            runReflectFn: async (input) => {
                seen.push(input);
            },
            prepareRunFn: async () => {
                throw new Error("reflect must not open the ratchet");
            },
            acquireLockFn: async () => {
                throw new Error("reflect must not take the lock");
            },
            runGateFn: async () => {
                throw new Error("reflect must not run the gate");
            },
        },
    );

    // Assert
    assert.deepEqual(seen, [{ effort: "reflect-verb", repoRoot: "/repo", base: "main" }]);
});

test("runParsed reflect without base omits the base key", async () => {
    // Arrange
    const parsed = parseCommand({
        argv: ["reflect", "--effort", "reflect-verb"],
    });
    let hasBase = true;

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "reflect",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            runReflectFn: async (input) => {
                hasBase = "base" in input;
            },
        },
    );

    // Assert
    assert.equal(hasBase, false);
});

test("runParsed explains through the injected guidance runner", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["explain", "shell"] });
    const seen: Array<{ topic: string; repoRoot: string }> = [];

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process: fakeProcess(),
            createContextFn: async () => ({
                verb: "explain",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            runExplainFn: async ({ topic, repoRoot }) => {
                seen.push({ topic, repoRoot });
            },
        },
    );

    // Assert
    assert.deepEqual(seen, [{ topic: "shell", repoRoot: "/repo" }]);
});

test("runParsed reports a failed preparation with exit 1", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["scan"] });
    const printed: string[] = [];
    const exits: number[] = [];
    const process = fakeProcess({
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await runParsed(
        parsed,
        { print: (line) => printed.push(line), error: () => undefined },
        {
            process,
            createContextFn: async () => ({
                verb: "scan",
                repoRoot: "/repo",
                presentation: "full",
                timings: false,
            }),
            prepareRunFn: async () => ({
                kind: "ratchet-failed",
                error: new Error("no base reason"),
            }),
        },
    );

    // Assert
    assert.equal(parsePrinted(printed).status, "not_compliant");
    assert.deepEqual(exits, [1]);
});

test("runParsed reports a selection error with exit 2", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["scan"] });
    const errors: string[] = [];
    const exits: number[] = [];
    const process = fakeProcess({
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: (line) => errors.push(line) },
        {
            process,
            createContextFn: async () => ({
                verb: "scan",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            prepareRunFn: async () => ({
                kind: "selection-error",
                message: "bad selection",
            }),
        },
    );

    // Assert
    assert.deepEqual(errors, ["bad selection"]);
    assert.deepEqual(exits, [2]);
});

test("runParsed runs the gate and propagates its exit and cleanup", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["scan"] });
    const exits: number[] = [];
    const signals: string[] = [];
    let disposed = false;
    let gateVerb: string | undefined;
    let preparedEnv: NodeJS.ProcessEnv | undefined;
    const process = fakeProcess({
        setExitCode: ({ code }) => exits.push(code),
        onSignal: ({ signal }) => signals.push(`on:${signal}`),
        offSignal: ({ signal }) => signals.push(`off:${signal}`),
    });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process,
            env: fakeEnvironment({ all: () => ({ A: "1" }) }),
            createContextFn: async () => ({
                verb: "scan",
                repoRoot: "/repo",
                presentation: "min",
                timings: true,
            }),
            timingIdentityFn: async () => ({
                sha: "a".repeat(40),
                host: "stormtrooper",
            }),
            prepareRunFn: async ({ env }) => {
                preparedEnv = env;
                return {
                    kind: "ready",
                    session: {
                        notices: [],
                        dispose: async () => {
                            disposed = true;
                        },
                    },
                    files: ["a.ts"],
                };
            },
            runGateFn: async ({ verb, deps }) => {
                gateVerb = verb;
                deps?.exitFn?.(1);
            },
            saveRunRecordFn: async () => undefined,
        },
    );

    // Assert
    assert.equal(gateVerb, "scan");
    assert.deepEqual(preparedEnv, { A: "1" });
    assert.deepEqual(exits, [1]);
    assert.deepEqual(signals, ["on:SIGINT", "on:SIGTERM", "off:SIGINT", "off:SIGTERM"]);
    assert.equal(disposed, true);
});

test("runParsed returns early when the comply lock is busy", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["comply"] });
    const exits: number[] = [];
    const signals: string[] = [];
    let gateCalled = false;
    let disposed = false;
    const process = fakeProcess({
        setExitCode: ({ code }) => exits.push(code),
        onSignal: ({ signal }) => signals.push(`on:${signal}`),
        offSignal: ({ signal }) => signals.push(`off:${signal}`),
    });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process,
            createContextFn: async () => ({
                verb: "comply",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            prepareRunFn: async () => ({
                kind: "ready",
                session: {
                    notices: [],
                    dispose: async () => {
                        disposed = true;
                    },
                },
                files: [],
            }),
            acquireLockFn: async () => undefined,
            runGateFn: async () => {
                gateCalled = true;
            },
        },
    );

    // Assert
    assert.equal(gateCalled, false);
    assert.deepEqual(exits, []);
    assert.deepEqual(signals, ["on:SIGINT", "on:SIGTERM", "off:SIGINT", "off:SIGTERM"]);
    assert.equal(disposed, true);
});

test("runParsed releases an acquired comply lock after the gate", async () => {
    // Arrange
    const parsed = parseCommand({ argv: ["comply"] });
    const exits: number[] = [];
    let released = 0;
    let disposed = false;
    const process = fakeProcess({
        setExitCode: ({ code }) => exits.push(code),
    });

    // Act
    await runParsed(
        parsed,
        { print: () => undefined, error: () => undefined },
        {
            process,
            createContextFn: async () => ({
                verb: "comply",
                repoRoot: "/repo",
                presentation: "min",
                timings: false,
            }),
            prepareRunFn: async () => ({
                kind: "ready",
                session: {
                    notices: [],
                    dispose: async () => {
                        disposed = true;
                    },
                },
                files: ["a.ts"],
            }),
            acquireLockFn: async () => ({
                path: "/repo/.git/defined.lock",
                info: {
                    pid: 1,
                    startedAt: "2026-10-04T00:00:00.000Z",
                    checkout: "/repo",
                    command: "comply",
                },
                release: () => {
                    released += 1;
                },
            }),
            runGateFn: async ({ deps }) => {
                deps?.exitFn?.(1);
            },
        },
    );

    // Assert
    assert.equal(released, 1);
    assert.equal(disposed, true);
    assert.deepEqual(exits, [1]);
});
