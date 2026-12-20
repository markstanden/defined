// Tests for runtime/core/mutation-commands.mts: the audit's command wiring and
// its Stryker config. Injected effects; no git, coverage or Stryker run.
// Run: node --test runtime/core/mutation-commands.test.mts

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import {
    type ChangedIo,
    type CoverageIo,
    type MutationPathOperations,
    type MutationScope,
    type ReportIo,
    auditConfig,
    changedRunConfig,
    runBaseline,
    runChanged,
    runCompare,
    runCoverage,
    runSummary,
    selectTestFiles,
} from "./mutation-commands.mts";

const PATHS: MutationPathOperations = { join };
const HEADER = "file,line,column,status,mutator,replacement";

/** A path seam that records every join and returns a sentinel with no path semantics. */
function recordingPaths(): {
    paths: MutationPathOperations;
    joins: [string, string][];
} {
    const joins: [string, string][] = [];
    return {
        joins,
        paths: {
            join: (base, segment) => {
                joins.push([base, segment]);
                return `${base}::${segment}`;
            },
        },
    };
}

const REPORT = JSON.stringify({
    files: {
        "lib/a.mts": {
            mutants: [
                {
                    mutatorName: "ConditionalExpression",
                    replacement: "false",
                    status: "Survived",
                    location: { start: { line: 10, column: 5 } },
                },
            ],
        },
    },
});

/** An io that records every effect, with a config declaring one command. */
function coverageHarness(
    config: string = JSON.stringify({
        coverage: { node: { command: "npm run coverage" } },
    }),
): { io: CoverageIo; calls: string[] } {
    const calls: string[] = [];
    return {
        calls,
        io: {
            root: "/repo",
            paths: PATHS,
            readFile: (path) => {
                calls.push(`read ${path}`);
                return config;
            },
            mkdir: (path) => calls.push(`mkdir ${path}`),
            copyFile: (from, to) => calls.push(`copy ${from} ${to}`),
            runCommand: (command, cwd) => calls.push(`run ${command} ${cwd}`),
            error: (line) => calls.push(`error ${line}`),
        },
    };
}

/** An io that serves one report, one lcov record and an optional run log. */
function reportHarness({
    argv = ["report.json", "lcov.info", "summary"] as string[],
    log = null as string | null,
} = {}): {
    io: ReportIo;
    writes: Map<string, string>;
    logs: string[];
    mkdirs: string[];
} {
    const writes = new Map<string, string>();
    const logs: string[] = [];
    const mkdirs: string[] = [];
    return {
        writes,
        logs,
        mkdirs,
        io: {
            argv,
            paths: PATHS,
            readFile: (path) => {
                if (path === "report.json") {
                    return REPORT;
                }
                if (path === "lcov.info") {
                    return "SF:lib/a.mts\nDA:10,1\nend_of_record\n";
                }
                if (path === "run.log") {
                    return log ?? "";
                }
                throw new Error(`unexpected read: ${String(path)}`);
            },
            exists: (path) => {
                if (path === "run.log") {
                    return log !== null;
                }
                throw new Error(`unexpected exists: ${String(path)}`);
            },
            mkdir: (path) => mkdirs.push(path),
            writeFile: (path, content) => writes.set(path, content),
            log: (line) => logs.push(line),
            error: (line) => logs.push(`error ${line}`),
        },
    };
}

test("runCoverage runs the declared command and copies its report into the artefacts", () => {
    // Arrange
    const { io, calls } = coverageHarness();

    // Act
    const status = runCoverage(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(calls, [
        "read /repo/.defined.json",
        "run npm run coverage /repo",
        "mkdir /repo/.mutation-testing",
        "copy /repo/coverage/lcov.info /repo/.mutation-testing/lcov.info",
    ]);
});

test("runCoverage routes every artefact path through the injected join", () => {
    // Arrange
    const { io, calls } = coverageHarness();
    const { paths, joins } = recordingPaths();
    io.paths = paths;

    // Act
    const status = runCoverage(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(joins, [
        ["/repo", ".defined.json"],
        ["/repo", ".mutation-testing"],
        ["/repo", "coverage/lcov.info"],
        ["/repo", ".mutation-testing/lcov.info"],
    ]);
    assert.deepEqual(calls, [
        "read /repo::.defined.json",
        "run npm run coverage /repo",
        "mkdir /repo::.mutation-testing",
        "copy /repo::coverage/lcov.info /repo::.mutation-testing/lcov.info",
    ]);
});

test("runCoverage rejects a config whose coverage command is absent", () => {
    // Arrange
    const { io, calls } = coverageHarness(
        JSON.stringify({ coverage: { node: {} } }),
    );

    // Act
    const status = runCoverage(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(calls, [
        "read /repo/.defined.json",
        "error no coverage.node.command in .defined.json",
    ]);
});

test("runCoverage rejects a config missing the coverage section without running", () => {
    // Arrange
    const { io, calls } = coverageHarness("{}");

    // Act
    const status = runCoverage(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(calls, [
        "read /repo/.defined.json",
        "error no coverage.node.command in .defined.json",
    ]);
});

test("runCoverage rejects a config missing the node section without running", () => {
    // Arrange
    const { io, calls } = coverageHarness(JSON.stringify({ coverage: {} }));

    // Act
    const status = runCoverage(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(calls, [
        "read /repo/.defined.json",
        "error no coverage.node.command in .defined.json",
    ]);
});

test("runSummary routes the output artefacts through the injected join", () => {
    // Arrange
    const { io, writes } = reportHarness();
    const { paths, joins } = recordingPaths();
    io.paths = paths;

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(joins, [
        ["summary", "module-summary.md"],
        ["summary", "survivors.csv"],
    ]);
    assert.deepEqual([...writes.keys()].sort(), [
        "summary::module-summary.md",
        "summary::survivors.csv",
    ]);
});

test("runSummary creates the output directory", () => {
    // Arrange
    const { io, mkdirs } = reportHarness();

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(mkdirs, ["summary"]);
});

test("runSummary writes the module summary and the survivor ledger", () => {
    // Arrange
    const { io, writes, logs } = reportHarness();

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 0);
    assert.match(writes.get("summary/module-summary.md") ?? "", /lib\/a\.mts/);
    assert.match(
        writes.get("summary/survivors.csv") ?? "",
        /^file,line,column,status,mutator,replacement\nlib\/a\.mts,10,5,Survived,ConditionalExpression,"false"\n$/,
    );
    assert.match(logs.join("\n"), /total=1 killed=0 survived=1/);
});

test("runSummary reads the dry-run net time when the run log exists", () => {
    // Arrange
    const { io, logs } = reportHarness({
        argv: ["report.json", "lcov.info", "summary", "run.log"],
        log: "Ran 1 test in 1 second (net 10945 ms, overhead 1 ms).\n",
    });

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 0);
    assert.ok(logs.includes("dryRunNetMs=10945"));
});

test("runSummary skips the dry-run net time when the run log is absent", () => {
    // Arrange
    const { io, logs } = reportHarness({
        argv: ["report.json", "lcov.info", "summary", "run.log"],
        log: null,
    });

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 0);
    assert.equal(
        logs.some((line) => line.startsWith("dryRunNetMs=")),
        false,
    );
});

test("runSummary prints the usage and writes nothing when an argument is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({ argv: ["report.json"] });

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-summary\.mts/);
});

test("runSummary prints the usage when the report path is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({ argv: [] });

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-summary\.mts/);
});

test("runSummary prints the usage when the out-dir is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({
        argv: ["report.json", "lcov.info"],
    });

    // Act
    const status = runSummary(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-summary\.mts/);
});

test("runBaseline writes the baseline markdown and reports the path", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({
        argv: ["report.json", "lcov.info", "BASELINE.md", "run.log"],
        log: "Ran 1 test in 1 second (net 8666 ms, overhead 1 ms).\n",
    });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 0);
    assert.match(
        writes.get("BASELINE.md") ?? "",
        /^# Mutation audit baseline\n/u,
    );
    assert.match(
        writes.get("BASELINE.md") ?? "",
        /- \*\*Dry-run net:\*\* 8666 ms/u,
    );
    assert.deepEqual(logs, ["wrote BASELINE.md"]);
});

test("runBaseline skips the dry-run net when the run log is absent", () => {
    // Arrange
    const { io, writes } = reportHarness({
        argv: ["report.json", "lcov.info", "BASELINE.md", "run.log"],
        log: null,
    });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 0);
    assert.doesNotMatch(
        writes.get("BASELINE.md") ?? "",
        /\*\*Dry-run net:\*\*/u,
    );
});

test("runBaseline skips the dry-run net when no log argument is given", () => {
    // Arrange
    const { io, writes } = reportHarness({
        argv: ["report.json", "lcov.info", "BASELINE.md"],
    });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 0);
    assert.doesNotMatch(
        writes.get("BASELINE.md") ?? "",
        /\*\*Dry-run net:\*\*/u,
    );
});

test("runBaseline prints the usage when the report path is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({ argv: [] });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-baseline\.mts/u);
});

test("runBaseline prints the usage when the lcov path is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({
        argv: ["report.json"],
    });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-baseline\.mts/u);
});

test("runBaseline prints the usage and writes nothing when an argument is missing", () => {
    // Arrange
    const { io, writes, logs } = reportHarness({
        argv: ["report.json", "lcov.info"],
    });

    // Act
    const status = runBaseline(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(logs.join("\n"), /^error usage: node mutation-baseline\.mts/u);
});

test("runCompare prints the comparison and writes no report without an out-dir", () => {
    // Arrange
    const { io, writes, logs, mkdirs } = compareHarness();
    const { paths, joins } = recordingPaths();
    io.paths = paths;

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 0);
    assert.equal(writes.size, 0);
    assert.deepEqual(mkdirs, []);
    assert.deepEqual(joins, []);
    assert.match(logs.join("\n"), /added=1 removed=1 unchanged=0/);
});

test("runCompare writes the markdown report when an out-dir is given", () => {
    // Arrange
    const { io, writes } = compareHarness({
        argv: ["before.csv", "after.csv", "out"],
    });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 0);
    assert.match(writes.get("out/compare.md") ?? "", /lib\/b\.mts/);
});

test("runCompare routes the report path through the injected join", () => {
    // Arrange
    const { io, writes } = compareHarness({
        argv: ["before.csv", "after.csv", "out"],
    });
    const { paths, joins } = recordingPaths();
    io.paths = paths;

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(joins, [["out", "compare.md"]]);
    assert.deepEqual([...writes.keys()], ["out::compare.md"]);
});

test("runCompare creates the output directory", () => {
    // Arrange
    const { io, mkdirs } = compareHarness({
        argv: ["before.csv", "after.csv", "out"],
    });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(mkdirs, ["out"]);
});

test("runCompare prints the usage when an argument is missing", () => {
    // Arrange
    const { io, logs } = compareHarness({ argv: ["before.csv"] });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 2);
    assert.match(logs.join("\n"), /^error usage: node mutation-compare\.mts/);
});

test("runCompare prints the usage when the before path is missing", () => {
    // Arrange
    const { io, logs } = compareHarness({ argv: [] });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 2);
    assert.match(logs.join("\n"), /^error usage: node mutation-compare\.mts/);
});

test("runCompare rejects one report and one ledger", () => {
    // Arrange
    const { io, logs, writes } = compareHarness({
        argv: ["before.csv", "after.json"],
    });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 2);
    assert.equal(writes.size, 0);
    assert.match(
        logs.join("\n"),
        /^error compare takes two Stryker report\.json files or two survivor CSV ledgers/,
    );
});

test("runCompare reads report JSON files and counts timeout conversions", () => {
    // Arrange
    const before = JSON.stringify({
        files: {
            "lib/a.mts": {
                mutants: [
                    {
                        mutatorName: "ConditionalExpression",
                        replacement: "false",
                        status: "Survived",
                        location: { start: { line: 10, column: 5 } },
                    },
                ],
            },
        },
    });
    const after = JSON.stringify({
        files: {
            "lib/a.mts": {
                mutants: [
                    {
                        mutatorName: "ConditionalExpression",
                        replacement: "false",
                        status: "Timeout",
                        location: { start: { line: 10, column: 5 } },
                    },
                ],
            },
        },
    });
    const { io, logs } = compareHarness({
        argv: ["before.json", "after.json"],
        files: { "before.json": before, "after.json": after },
    });

    // Act
    const status = runCompare(io);

    // Assert
    assert.equal(status, 0);
    assert.match(logs.join("\n"), /converted=1/u);
});

/** Two ledgers whose survivor sets differ; an io that records writes. */
function compareHarness({
    argv = ["before.csv", "after.csv"] as string[],
    files,
}: {
    argv?: string[];
    files?: Readonly<Record<string, string>>;
} = {}): {
    io: ReportIo;
    writes: Map<string, string>;
    logs: string[];
    mkdirs: string[];
} {
    const writes = new Map<string, string>();
    const logs: string[] = [];
    const mkdirs: string[] = [];
    return {
        writes,
        logs,
        mkdirs,
        io: {
            argv,
            paths: PATHS,
            readFile: (path) =>
                files?.[path] ??
                (path === "before.csv"
                    ? `${HEADER}\nlib/a.mts,10,5,Survived,ConditionalExpression,"false"\n`
                    : `${HEADER}\nlib/b.mts,20,1,Survived,BlockStatement,"{}"\n`),
            exists: () => false,
            mkdir: (path) => mkdirs.push(path),
            writeFile: (path, content) => writes.set(path, content),
            log: (line) => logs.push(line),
            error: (line) => logs.push(`error ${line}`),
        },
    };
}

const SCOPE: MutationScope = {
    mutate: ["runtime/**/*.mts"],
    excludedTests: { "runtime/fixture.test.mts": "container fixture" },
};

const SHA = "abc1234";
const CHANGED_REPORT = JSON.stringify({
    files: {
        "runtime/lib/a.mts": {
            mutants: [
                {
                    mutatorName: "ConditionalExpression",
                    replacement: "false",
                    status: "Survived",
                    location: { start: { line: 10, column: 5 } },
                },
            ],
        },
    },
});

interface ChangedOptions {
    /** Arguments after the script name. */
    argv?: string[];
    /** The diff's changed-file output. */
    changed?: string;
    /** The base ledger, or null for a base that carries none. */
    baseline?: string | null;
    /** False for a checkout with no lcov copy. */
    lcov?: boolean;
    /** Stryker's exit status. */
    status?: number;
    /** The changed run's JSON report. */
    report?: string;
    /** True when the base ref does not resolve. */
    revThrows?: boolean;
}

/** An io that records git calls, writes and console lines. */
function changedHarness(options: ChangedOptions = {}): {
    io: ChangedIo;
    gitCalls: string[][];
    writes: Map<string, string>;
    logs: string[];
    strykerConfigs: string[];
} {
    const gitCalls: string[][] = [];
    const writes = new Map<string, string>();
    const logs: string[] = [];
    const strykerConfigs: string[] = [];
    return {
        gitCalls,
        writes,
        logs,
        strykerConfigs,
        io: {
            root: "/repo",
            paths: PATHS,
            scope: SCOPE,
            argv: options.argv ?? ["origin/main"],
            concurrency: 3,
            git: (args) => {
                gitCalls.push([...args]);
                if (args[0] === "rev-parse") {
                    if (options.revThrows === true) {
                        throw new Error("bad revision");
                    }
                    return `${SHA}\n`;
                }
                if (args[0] === "diff") {
                    return options.changed ?? "runtime/lib/a.mts\n";
                }
                if (args[0] === "show") {
                    if (options.baseline === null) {
                        throw new Error("missing baseline");
                    }
                    return options.baseline ?? `${HEADER}\n`;
                }
                return "runtime/lib/a.test.mts\nruntime/fixture.test.mts\n";
            },
            readFile: (path) =>
                path.endsWith("changed.json")
                    ? (options.report ?? CHANGED_REPORT)
                    : "SF:runtime/lib/a.mts\nDA:10,1\nend_of_record\n",
            writeFile: (path, content) => writes.set(path, content),
            exists: () => options.lcov ?? true,
            runStryker: (configPath) => {
                if (!writes.has(configPath)) {
                    throw new Error(
                        "changed config must be written before Stryker runs",
                    );
                }
                strykerConfigs.push(configPath);
                return options.status ?? 0;
            },
            log: (line) => logs.push(line),
            error: (line) => logs.push(`error ${line}`),
        },
    };
}

test("runChanged prints the usage when the base ref is missing", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({ argv: [] });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(gitCalls, []);
    assert.match(
        logs.join("\n"),
        /^error usage: node tools\/mutation\/changed\.mts/,
    );
});

test("runChanged rejects a base ref that could read as a git option", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({
        argv: ["--output=/tmp/pwned"],
    });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(gitCalls, []);
    assert.match(logs.join("\n"), /^error invalid base ref: --output=/);
});

test("runChanged rejects an empty base ref", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({ argv: [""] });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(gitCalls, []);
    assert.match(logs.join("\n"), /^error invalid base ref: $/);
});

test("runChanged rejects a base ref containing whitespace", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({
        argv: ["main branch"],
    });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(gitCalls, []);
    assert.match(logs.join("\n"), /^error invalid base ref: main branch/);
});

test("runChanged rejects a base ref containing a colon", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({
        argv: ["origin/main:x"],
    });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.deepEqual(gitCalls, []);
    assert.match(logs.join("\n"), /^error invalid base ref: origin\/main:x/);
});

test("runChanged accepts an exotic ref allowed by the ref grammar", () => {
    // Arrange
    const { io, gitCalls } = changedHarness({
        argv: ["tags/v1.0_rc-2@{^}~"],
        changed: "",
    });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(gitCalls[0], [
        "rev-parse",
        "--verify",
        "--end-of-options",
        "tags/v1.0_rc-2@{^}~^{commit}",
    ]);
});

test("runChanged reports a base ref git cannot resolve", () => {
    // Arrange
    const { io, logs } = changedHarness({ revThrows: true });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.match(logs.join("\n"), /^error unknown base ref: origin\/main/);
});

test("runChanged diffs against the resolved commit, not the caller's text", () => {
    // Arrange
    const { io, gitCalls, logs } = changedHarness({ changed: "" });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(gitCalls[0], [
        "rev-parse",
        "--verify",
        "--end-of-options",
        "origin/main^{commit}",
    ]);
    assert.deepEqual(gitCalls[1], [
        "diff",
        "--name-only",
        "--diff-filter=ACMR",
        `${SHA}...HEAD`,
    ]);
    assert.deepEqual(logs, ["changedModules=0"]);
});

test("runChanged fails when the base revision carries no survivor ledger", () => {
    // Arrange
    const { io, logs } = changedHarness({ baseline: null });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.match(logs.join("\n"), /no baseline at abc1234:tools\/mutation/);
});

test("runChanged fails when the fresh lcov copy is absent", () => {
    // Arrange
    const { io, logs } = changedHarness({ lcov: false });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 2);
    assert.match(logs.join("\n"), /missing \.mutation-testing\/lcov\.info/);
});

test("runChanged returns Stryker's failure status", () => {
    // Arrange
    const { io, logs } = changedHarness({ status: 3 });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 3);
    assert.match(logs.join("\n"), /mutation run failed with status 3/);
});

test("runChanged writes the changed config for the modules and unexcluded tests", () => {
    // Arrange
    const { io, writes, strykerConfigs } = changedHarness();

    // Act
    runChanged(io);

    // Assert — the config is written before Stryker runs, report or not.
    const config = JSON.parse(
        writes.get("/repo/.mutation-testing/changed.config.json") ?? "{}",
    ) as {
        mutate: string[];
        tap: { testFiles: string[] };
        concurrency: number;
    };
    assert.deepEqual(config.mutate, ["runtime/lib/a.mts"]);
    assert.deepEqual(config.tap.testFiles, ["runtime/lib/a.test.mts"]);
    assert.equal(config.concurrency, 3);
    assert.deepEqual(strykerConfigs, [
        "/repo/.mutation-testing/changed.config.json",
    ]);
});

test("runChanged keeps every module from diff output containing blank lines", () => {
    // Arrange
    const { io, writes } = changedHarness({
        changed: "runtime/lib/a.mts\n\nruntime/lib/b.mts\n",
    });

    // Act
    runChanged(io);

    // Assert
    const config = JSON.parse(
        writes.get("/repo/.mutation-testing/changed.config.json") ?? "{}",
    ) as { mutate: string[] };
    assert.deepEqual(config.mutate, ["runtime/lib/a.mts", "runtime/lib/b.mts"]);
});

test("runChanged asks git for tracked and untracked test files", () => {
    // Arrange
    const { io, gitCalls } = changedHarness();

    // Act
    runChanged(io);

    // Assert
    assert.deepEqual(gitCalls[3], [
        "ls-files",
        "-co",
        "--exclude-standard",
        "*.test.mts",
        "*.test.ts",
    ]);
});

test("runChanged routes every artefact path through the injected join", () => {
    // Arrange
    const { io, writes, strykerConfigs } = changedHarness({
        baseline: `${HEADER}\nruntime/lib/a.mts,10,5,Survived,ConditionalExpression,"false"\n`,
    });
    const { paths, joins } = recordingPaths();
    io.paths = paths;

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(joins, [
        ["/repo", ".mutation-testing/lcov.info"],
        ["/repo", ".mutation-testing/changed.config.json"],
        ["/repo", ".mutation-testing/changed.json"],
    ]);
    assert.deepEqual(
        [...writes.keys()],
        ["/repo::.mutation-testing/changed.config.json"],
    );
    assert.deepEqual(strykerConfigs, [
        "/repo::.mutation-testing/changed.config.json",
    ]);
});

test("runChanged fails on a survivor the base did not carry", () => {
    // Arrange
    const { io, logs } = changedHarness();

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 1);
    assert.deepEqual(logs, [
        "new survivor: runtime/lib/a.mts:10 ConditionalExpression -> false",
        "changedModules=1 newSurvivors=1",
    ]);
});

test("runChanged passes when the base already carries the survivor", () => {
    // Arrange — the base row's line differs, and identity ignores line.
    const { io, logs } = changedHarness({
        baseline: `${HEADER}\nruntime/lib/a.mts,99,1,Survived,ConditionalExpression,"false"\n`,
    });

    // Act
    const status = runChanged(io);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(logs, ["changedModules=1 newSurvivors=0"]);
});

test("selectTestFiles drops a named exclusion and sorts by codepoint", () => {
    // Arrange — b before a, and one excluded file between them.
    const listFiles = (): string =>
        "b.test.mts\nfixture.test.mts\na.test.mts\n";

    // Act
    const testFiles = selectTestFiles({
        listFiles,
        excluded: new Set(["fixture.test.mts"]),
    });

    // Assert
    assert.deepEqual(testFiles, ["a.test.mts", "b.test.mts"]);
});

test("selectTestFiles trims padded lines before excluding and sorting", () => {
    // Arrange
    const listFiles = (): string =>
        " a.test.mts \n\r\n fixture.test.mts \nb.test.mts\r\n";

    // Act
    const testFiles = selectTestFiles({
        listFiles,
        excluded: new Set(["fixture.test.mts"]),
    });

    // Assert
    assert.deepEqual(testFiles, ["a.test.mts", "b.test.mts"]);
});

test("auditConfig returns the whole audit options shape", () => {
    // Act
    const options = auditConfig({
        scope: { mutate: ["lib/**/*.mts"], excludedTests: {} },
        testFiles: ["a.test.mts"],
        concurrency: 3,
    });

    // Assert — changing any pin makes two audits incomparable.
    assert.deepEqual(options, {
        testRunner: "tap",
        tap: { testFiles: ["a.test.mts"] },
        mutate: ["lib/**/*.mts"],
        coverageAnalysis: "perTest",
        reporters: ["json", "clear-text"],
        concurrency: 3,
        timeoutMS: 10000,
        timeoutFactor: 0.1,
        dryRunTimeoutMinutes: 20,
        thresholds: { high: 100, low: 0, break: null },
        incremental: false,
        incrementalFile: ".mutation-testing/incremental.json",
        jsonReporter: { fileName: ".mutation-testing/report.json" },
        tempDirName: ".mutation-testing/sandbox",
        ignorePatterns: [
            ".mutation-testing/**",
            "coverage/**",
            ".git/**",
            "**/node_modules/**",
        ],
    });
});

test("changedRunConfig returns the whole changed-run options shape", () => {
    // Act
    const options = changedRunConfig({
        testFiles: ["a.test.mts"],
        modules: ["lib/a.mts"],
        concurrency: 2,
    });

    // Assert — only the run-specific artefacts differ from the full audit.
    assert.deepEqual(options, {
        testRunner: "tap",
        tap: { testFiles: ["a.test.mts"] },
        mutate: ["lib/a.mts"],
        coverageAnalysis: "perTest",
        reporters: ["json"],
        concurrency: 2,
        timeoutMS: 10000,
        timeoutFactor: 0.1,
        dryRunTimeoutMinutes: 20,
        thresholds: { high: 100, low: 0, break: null },
        incremental: false,
        incrementalFile: ".mutation-testing/changed-incremental.json",
        jsonReporter: { fileName: ".mutation-testing/changed.json" },
        tempDirName: ".mutation-testing/changed-sandbox",
        ignorePatterns: [
            ".mutation-testing/**",
            "coverage/**",
            ".git/**",
            "**/node_modules/**",
        ],
    });
});

test("changedRunConfig mirrors the full audit comparability pins", () => {
    // Arrange
    const full = auditConfig({
        scope: { mutate: ["lib/**/*.mts"], excludedTests: {} },
        testFiles: ["a.test.mts"],
        concurrency: 2,
    });
    const sharedPins = (options: Record<string, unknown>) => ({
        testRunner: options["testRunner"],
        tap: options["tap"],
        coverageAnalysis: options["coverageAnalysis"],
        timeoutMS: options["timeoutMS"],
        timeoutFactor: options["timeoutFactor"],
        dryRunTimeoutMinutes: options["dryRunTimeoutMinutes"],
        thresholds: options["thresholds"],
        incremental: options["incremental"],
        ignorePatterns: options["ignorePatterns"],
    });

    // Act
    const changed = changedRunConfig({
        testFiles: ["a.test.mts"],
        modules: ["lib/a.mts"],
        concurrency: 2,
    });

    // Assert
    assert.deepEqual(sharedPins(changed), sharedPins(full));
});
