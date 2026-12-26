// Tests for steps/node-coverage.mts: lcov parser + minimum gate.
// Runner injected, so no host binaries are needed here.
// Run: node --test runtime/steps/node-coverage.test.mts

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { afterEach, test } from "node:test";

import type { CommandResult } from "../../lib/proc.mts";
import {
    applyBaseConfig,
    applyBaseFiles,
    resetBaseConfig,
    resetBaseFiles,
} from "../core/base-session.mts";
import { escapeRegex } from "../core/regex-escape.mts";
import { normaliseCoveragePath } from "../core/coverage.mts";
import {
    checkFileMinimums,
    checkMinimums,
    parseLcov,
    parseLcovReport,
    runNodeCoverageStep,
} from "./node-coverage.mts";
import type { LcovFileSummary } from "./node-coverage.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import {
    cleanupTempDirs,
    makeTempDir,
    runCoverageScenario,
    setupCoverageRepo,
    TEST_SHA,
} from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(resetBaseFiles);
afterEach(resetBaseConfig);

/**
 * A runner that simulates the consumer's coverage command: on `sh` it writes
 * the given lcov report into `cwd` (the repo in fix mode, the scratch in
 * no-fix) and records every call.
 */
function reportWriterRunner({
    calls,
    lcov,
}: {
    calls: string[][];
    lcov: string;
}): typeof import("../../lib/proc.mts").run {
    return (async ({ cmd, args, cwd }) => {
        calls.push([cmd, ...(args ?? []), cwd ?? ""]);
        if (cmd === "sh") {
            const target = join(cwd!, "coverage/lcov.info");
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, lcov);
        }
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../../lib/proc.mts").run;
}

// --- parseLcov ---

test("parseLcov extracts line totals from lcov content", () => {
    // Arrange
    const content = [
        "SF:/src/index.ts",
        "DA:1,5",
        "DA:2,0",
        "DA:3,10",
        "end_of_record",
        "LF:3",
        "LH:2",
        "BRF:4",
        "BRH:3",
        "FNF:5",
        "FNH:4",
    ].join("\n");

    // Act
    const summary = parseLcov({ content });

    // Assert
    assert.equal(summary.linesFound, 3);
    assert.equal(summary.linesHit, 2);
    assert.equal(summary.branchesFound, 4);
    assert.equal(summary.branchesHit, 3);
    assert.equal(summary.functionsFound, 5);
    assert.equal(summary.functionsHit, 4);
});

test("parseLcov aggregates across multiple source files", () => {
    // Arrange
    const content = [
        "SF:/src/a.ts",
        "DA:1,5",
        "LF:2",
        "LH:1",
        "BRF:2",
        "BRH:1",
        "FNF:2",
        "FNH:1",
        "end_of_record",
        "SF:/src/b.ts",
        "DA:1,3",
        "LF:3",
        "LH:3",
        "BRF:4",
        "BRH:4",
        "FNF:3",
        "FNH:3",
        "end_of_record",
    ].join("\n");

    // Act
    const summary = parseLcov({ content });

    // Assert
    assert.equal(summary.linesFound, 5);
    assert.equal(summary.linesHit, 4);
    assert.equal(summary.branchesFound, 6);
    assert.equal(summary.branchesHit, 5);
    assert.equal(summary.functionsFound, 5);
    assert.equal(summary.functionsHit, 4);
});

test("parseLcov returns zeros for empty content", () => {
    // Act
    const summary = parseLcov({ content: "" });

    // Assert
    assert.equal(summary.linesFound, 0);
    assert.equal(summary.linesHit, 0);
    assert.equal(summary.branchesFound, 0);
    assert.equal(summary.branchesHit, 0);
    assert.equal(summary.functionsFound, 0);
    assert.equal(summary.functionsHit, 0);
});

test("parseLcov rejects a malformed hit counter (the reported reproduction)", () => {
    // Act & Assert
    assert.throws(
        () => parseLcov({ content: "LF:10\nLH:garbage\n" }),
        /LH counter 'garbage' is not a non-negative integer/u,
    );
});

/** The message a rejected call throws, or "accepted" when it does not. */
function rejectionMessage(fn: () => unknown): string {
    try {
        fn();
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    return "accepted";
}

test("parseLcov rejects negative, fractional and infinite counters", () => {
    // Arrange
    const badCounters = ["-1", "1.5", "Infinity", "NaN", "0x10", ""];

    // Act
    const messages = badCounters.map((bad) =>
        rejectionMessage(() => parseLcov({ content: `LF:10\nLH:${bad}\n` })),
    );

    // Assert
    assert.deepEqual(
        messages,
        badCounters.map((bad) => `LH counter '${bad}' is not a non-negative integer`),
    );
});

test("parseLcov rejects a hit count exceeding found in any record", () => {
    // Act & Assert
    assert.throws(
        () => parseLcov({ content: "LF:10\nLH:11\n" }),
        /line hit count 11 exceeds found count 10/u,
    );

    // Arrange
    // Aggregate is 15/15 (valid), but the second record alone is inconsistent —
    // per-record validation must not let the total hide it.
    const content = ["LF:10", "LH:10", "end_of_record", "LF:5", "LH:6", "end_of_record"].join("\n");

    // Act & Assert
    assert.throws(() => parseLcov({ content }), /line hit count 6 exceeds found count 5/u);
});

test("parseLcov rejects a malformed branch counter", () => {
    // Act & Assert
    assert.throws(() => parseLcov({ content: "BRF:4\nBRH:oops\n" }), /BRH counter 'oops'/u);
});

test("parseLcov rejects a malformed function counter", () => {
    // Act & Assert
    assert.throws(() => parseLcov({ content: "FNF:2\nFNH:-3\n" }), /FNH counter '-3'/u);
});

// --- checkMinimums ---

test("checkMinimums passes when above minimum", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 100,
            linesHit: 90,
            branchesFound: 0,
            branchesHit: 0,
            functionsFound: 0,
            functionsHit: 0,
        },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, true);
    assert.equal(result.failures.length, 0);
});

test("checkMinimums fails when below minimum", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 100,
            linesHit: 70,
            branchesFound: 0,
            branchesHit: 0,
            functionsFound: 0,
            functionsHit: 0,
        },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /line:.*70\.0%.*80%/u);
});

test("checkMinimums checks branch when configured", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 100,
            linesHit: 90,
            branchesFound: 50,
            branchesHit: 30,
            functionsFound: 0,
            functionsHit: 0,
        },
        minimums: { line: 80, branch: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /branch:.*60\.0%.*70%/u);
});

test("checkMinimums checks function when configured", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 100,
            linesHit: 90,
            branchesFound: 0,
            branchesHit: 0,
            functionsFound: 10,
            functionsHit: 5,
        },
        minimums: { line: 80, function: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /function:.*50\.0%.*70%/u);
});

test("checkMinimums reports multiple failures", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 100,
            linesHit: 50,
            branchesFound: 100,
            branchesHit: 50,
            functionsFound: 10,
            functionsHit: 4,
        },
        minimums: { line: 80, branch: 70, function: 60 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 3);
});

test("checkMinimums reports the exact counter pair with a floored percentage", () => {
    // 724/2500 lines is 28.96%; a rounded one-decimal percentage printed
    // "29.0% < 29%", contradicting the verdict.
    // Arrange
    const summary = {
        linesFound: 2500,
        linesHit: 724,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };

    // Act
    const result = checkMinimums({ summary, minimums: { line: 29 } });

    // Assert
    assert.deepEqual(result.failures, ["line: 28.96% (724/2500) < 29% minimum"]);
});

test("a failure message never rounds its percentage up to the minimum", () => {
    // 899,999 of 1,000,000 lines is 89.9999%; rounding to four decimal places
    // would read 90.0000 and contradict the verdict.
    // Arrange
    const summary = {
        linesFound: 1_000_000,
        linesHit: 899_999,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };

    // Act
    const result = checkMinimums({ summary, minimums: { line: 90 } });

    // Assert
    assert.deepEqual(result.failures, ["line: 89.9999% (899999/1000000) < 90% minimum"]);
});

test("checkMinimums treats zero lines found as 0%", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 0,
            linesHit: 0,
            branchesFound: 0,
            branchesHit: 0,
            functionsFound: 0,
            functionsHit: 0,
        },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, false);
});

test("checkMinimums rejects a non-finite summary instead of passing it", () => {
    // Act
    const result = checkMinimums({
        summary: {
            linesFound: 10,
            linesHit: Number.NaN,
            branchesFound: 0,
            branchesHit: 0,
            functionsFound: 0,
            functionsHit: 0,
        },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.match(result.failures[0]!, /invalid counters/u);
});

test("checkMinimums rejects a negative found count", () => {
    // Act & Assert
    assert.equal(
        checkMinimums({
            summary: {
                linesFound: -1,
                linesHit: 5,
                branchesFound: 0,
                branchesHit: 0,
                functionsFound: 0,
                functionsHit: 0,
            },
            minimums: { line: 80 },
        }).pass,
        false,
    );
});

test("checkMinimums rejects a hit count exceeding found", () => {
    // Act & Assert
    assert.equal(
        checkMinimums({
            summary: {
                linesFound: 10,
                linesHit: 11,
                branchesFound: 0,
                branchesHit: 0,
                functionsFound: 0,
                functionsHit: 0,
            },
            minimums: { line: 80 },
        }).pass,
        false,
    );
});

test("checkMinimums passes when coverage exactly meets the minimum", () => {
    // Regression: 29 of 100 lines at a 29% minimum computed 28.999999999999996
    // in floating point and failed, printing "29.0% < 29% minimum". Shrunk
    // from the property below, which found it before the fix.
    // Arrange
    const summary = {
        linesFound: 100,
        linesHit: 29,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };

    // Act
    const result = checkMinimums({ summary, minimums: { line: 29 } });

    // Assert
    assert.equal(result.pass, true);
    assert.deepEqual(result.failures, []);
});

// --- parseLcovReport ---

test("parseLcovReport keeps one record per source file", () => {
    // Arrange
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "LF:4",
        "LH:4",
        "BRF:2",
        "BRH:1",
        "end_of_record",
        "SF:src/b.mts",
        "LF:2",
        "LH:1",
        "BRF:0",
        "BRH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(
        report.files.map((file) => file.path),
        ["src/a.mts", "src/b.mts"],
    );
    assert.equal(report.files[0]?.linesHit, 4);
    assert.equal(report.files[1]?.linesFound, 2);
    assert.equal(report.totals.linesFound, 6);
    assert.equal(report.totals.linesHit, 5);
});

test("parseLcovReport leaves a record without SF out of the file list", () => {
    // Arrange — an unsourced record still counts toward the aggregate.
    const content = ["LF:10", "LH:9", "end_of_record"].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files, []);
    assert.equal(report.totals.linesFound, 10);
});

test("parseLcovReport unions duplicate records for one source file", () => {
    // Arrange — a module imported by two test processes lands as two records.
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "LF:1",
        "LH:1",
        "end_of_record",
        "SF:src/a.mts",
        "DA:2,1",
        "LF:1",
        "LH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(
        report.files.map((file) => file.path),
        ["src/a.mts"],
    );
    assert.equal(report.files[0]?.linesFound, 2);
    assert.equal(report.files[0]?.linesHit, 2);
    assert.equal(report.totals.linesFound, 2);
});

test("parseLcovReport lists uncovered lines from DA detail", () => {
    // Arrange — lines 3 and 10 are unhit; line 7 is hit.
    const content = [
        "SF:src/a.mts",
        "DA:10,0",
        "DA:3,0",
        "DA:7,5",
        "LF:3",
        "LH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredLines, [3, 10]);
});

test("parseLcovReport counts a line covered by any duplicate record", () => {
    // Arrange — the same line is uncovered in one process and hit in another.
    const content = [
        "SF:src/a.mts",
        "DA:1,0",
        "LF:1",
        "LH:0",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,4",
        "LF:1",
        "LH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.linesFound, 1);
    assert.equal(report.files[0]?.linesHit, 1);
    assert.deepEqual(report.files[0]?.uncoveredLines, []);
});

test("parseLcovReport leaves a line uncovered when every duplicate record misses it", () => {
    // Arrange — line 1 is uncovered in one record and covered in another; line
    // 2 is uncovered in both.
    const content = [
        "SF:src/a.mts",
        "DA:1,0",
        "DA:2,0",
        "LF:2",
        "LH:0",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,4",
        "DA:2,0",
        "LF:2",
        "LH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredLines, [2]);
});

test("parseLcovReport counts a branch taken by any duplicate record", () => {
    // Arrange — the same branch is untaken in one process and taken in another.
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "BRDA:1,0,0,0",
        "BRF:1",
        "BRH:0",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,1",
        "BRDA:1,0,0,3",
        "BRF:1",
        "BRH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.branchesFound, 1);
    assert.equal(report.files[0]?.branchesHit, 1);
});

test("parseLcovReport lists uncovered branch lines from BRDA detail", () => {
    // Arrange — one uncovered branch on line 10, one taken on the same line,
    // and two uncovered branches sharing line 3.
    const content = [
        "SF:src/a.mts",
        "DA:3,1",
        "BRDA:10,0,0,0",
        "BRDA:10,0,1,1",
        "BRDA:3,0,0,-",
        "BRDA:3,0,1,0",
        "BRF:4",
        "BRH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.branchesFound, 4);
    assert.equal(report.files[0]?.branchesHit, 1);
    assert.deepEqual(report.files[0]?.uncoveredBranchLines, [3, 10]);
});

test("parseLcovReport omits uncovered branch lines a duplicate record takes", () => {
    // Arrange — line 1 is uncovered in one record and covered in another; line
    // 2 is uncovered in both.
    const content = [
        "SF:src/a.mts",
        "BRDA:1,0,0,0",
        "BRDA:2,0,0,0",
        "BRF:2",
        "BRH:0",
        "end_of_record",
        "SF:src/a.mts",
        "BRDA:1,0,0,3",
        "BRDA:2,0,0,-",
        "BRF:2",
        "BRH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.branchesHit, 1);
    assert.deepEqual(report.files[0]?.uncoveredBranchLines, [2]);
});

test("parseLcovReport returns no uncovered branch lines for a summary-only report", () => {
    // Arrange
    const content = ["SF:src/a.mts", "LF:1", "LH:1", "BRF:2", "BRH:1", "end_of_record"].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.branchesFound, 2);
    assert.deepEqual(report.files[0]?.uncoveredBranchLines, []);
});

test("parseLcovReport returns no uncovered line or function detail for a summary-only report", () => {
    // Arrange — no DA, FN or FNDA detail lines are present.
    const content = ["SF:src/a.mts", "LF:1", "LH:1", "FNF:1", "FNH:0", "end_of_record"].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredLines, []);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, []);
});

test("parseLcovReport lists uncovered functions with their FN lines", () => {
    // Arrange — write and format are uncalled; read was called twice.
    const content = [
        "SF:src/a.mts",
        "FN:30,write",
        "FNDA:0,write",
        "FN:10,read",
        "FNDA:2,read",
        "FN:20,format",
        "FNDA:0,format",
        "FNF:3",
        "FNH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.functionsFound, 3);
    assert.equal(report.files[0]?.functionsHit, 1);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [
        { name: "format", line: 20 },
        { name: "write", line: 30 },
    ]);
});

test("parseLcovReport sorts uncovered functions by line then name", () => {
    // Arrange — three functions share line 20, one sits on line 10, and one
    // has no FN line and sorts last.
    const content = [
        "SF:src/a.mts",
        "FN:20,beta",
        "FNDA:0,beta",
        "FN:20,zeta",
        "FNDA:0,zeta",
        "FN:20,alpha",
        "FNDA:0,alpha",
        "FN:10,mid",
        "FNDA:0,mid",
        "FNDA:0,anon",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [
        { name: "mid", line: 10 },
        { name: "alpha", line: 20 },
        { name: "beta", line: 20 },
        { name: "zeta", line: 20 },
        { name: "anon", line: null },
    ]);
});

test("parseLcovReport counts a function called by any duplicate record", () => {
    // Arrange — the same function is uncalled in one process and called in another.
    const content = [
        "SF:src/a.mts",
        "FN:3,read",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
        "SF:src/a.mts",
        "FN:3,read",
        "FNDA:2,read",
        "FNF:1",
        "FNH:1",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.functionsFound, 1);
    assert.equal(report.files[0]?.functionsHit, 1);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, []);
});

test("parseLcovReport fills an FN line from a duplicate record", () => {
    // Arrange — the first record names the function by FNDA only.
    const content = [
        "SF:src/a.mts",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
        "SF:src/a.mts",
        "FN:5,read",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [{ name: "read", line: 5 }]);
});

test("parseLcovReport keeps an FN line when a duplicate record omits it", () => {
    // Arrange — the second record reports the function by FNDA only.
    const content = [
        "SF:src/a.mts",
        "FN:5,read",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
        "SF:src/a.mts",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [{ name: "read", line: 5 }]);
});

test("parseLcovReport merges a function first seen in a later record", () => {
    // Arrange — the first record has no function detail; the second adds read.
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "LF:1",
        "LH:1",
        "FNF:0",
        "FNH:0",
        "end_of_record",
        "SF:src/a.mts",
        "FN:5,read",
        "FNDA:0,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.functionsFound, 1);
    assert.equal(report.files[0]?.functionsHit, 0);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [{ name: "read", line: 5 }]);
});

test("parseLcovReport records an FN line after an FNDA line", () => {
    // Arrange — FNDA names the function before FN supplies its line.
    const content = [
        "SF:src/a.mts",
        "FNDA:0,read",
        "FN:5,read",
        "FNF:1",
        "FNH:0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.functionsHit, 0);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [{ name: "read", line: 5 }]);
});

test("parseLcovReport falls back to counters when a duplicate has no detail", () => {
    // Arrange — a summary-only reporter repeats a path with no DA records.
    const content = [
        "SF:src/a.mts",
        "LF:4",
        "LH:3",
        "end_of_record",
        "SF:src/a.mts",
        "LF:6",
        "LH:2",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.linesFound, 6);
    assert.equal(report.files[0]?.linesHit, 3);
});

test("parseLcovReport rejects a malformed detail record", () => {
    // Arrange
    const content = ["SF:src/a.mts", "DA:not-a-line,1", "end_of_record"].join("\n");

    // Act & Assert
    assert.throws(() => parseLcovReport({ content }), /DA line/);
});

// Why not use property here: fixed malformed-recording cases, not a generated domain
const MALFORMED_DETAIL = [
    ["BRDA", "BRDA:1,0,0"],
    ["FN", "FN:3"],
    ["FN", "FN:3,   "],
    ["FNDA", "FNDA:three,read"],
    ["FNDA", "FNDA:2,   "],
] as const;

for (const [field, line] of MALFORMED_DETAIL) {
    test(`parseLcovReport rejects a malformed ${field} line`, () => {
        // Arrange
        const content = ["SF:src/a.mts", line, "end_of_record"].join("\n");

        // Act & Assert
        assert.throws(() => parseLcovReport({ content }), new RegExp(escapeRegex(field)));
    });
}

test("parseLcovReport leaves a line uncovered when no record hits it", () => {
    // Arrange
    const content = [
        "SF:src/a.mts",
        "DA:1,0",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.linesFound, 1);
    assert.equal(report.files[0]?.linesHit, 0);
});

test("parseLcovReport treats a dash branch as untaken", () => {
    // Arrange — the same branch is `-` in one record and `0` in another.
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "BRDA:1,0,0,-",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,1",
        "BRDA:1,0,0,0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.branchesFound, 1);
    assert.equal(report.files[0]?.branchesHit, 0);
});

test("parseLcovReport registers a function first named by FNDA", () => {
    // Arrange — no `FN` line, so the function exists only in the hit records.
    const content = [
        "SF:src/a.mts",
        "DA:1,1",
        "FNDA:0,read",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,1",
        "FNDA:0,read",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.functionsFound, 1);
    assert.equal(report.files[0]?.functionsHit, 0);
    assert.deepEqual(report.files[0]?.uncoveredFunctions, [{ name: "read", line: null }]);
});

test("parseLcovReport merges detail onto a summary-only first record", () => {
    // Arrange
    const content = [
        "SF:src/a.mts",
        "LF:4",
        "LH:3",
        "end_of_record",
        "SF:src/a.mts",
        "DA:1,1",
        "DA:2,0",
        "end_of_record",
    ].join("\n");

    // Act
    const report = parseLcovReport({ content });

    // Assert
    assert.equal(report.files[0]?.linesFound, 2);
    assert.equal(report.files[0]?.linesHit, 1);
});

// --- checkFileMinimums ---

/** One per-file lcov record, with branch, function and detail fields optional. */
function lcovFile({
    path,
    linesFound,
    linesHit,
    branchesFound = 0,
    branchesHit = 0,
    functionsFound = 0,
    functionsHit = 0,
    uncoveredLines = [],
    uncoveredBranchLines = [],
    uncoveredFunctions = [],
}: {
    path: string;
    linesFound: number;
    linesHit: number;
    branchesFound?: number;
    branchesHit?: number;
    functionsFound?: number;
    functionsHit?: number;
    uncoveredLines?: readonly number[];
    uncoveredBranchLines?: readonly number[];
    uncoveredFunctions?: LcovFileSummary["uncoveredFunctions"];
}): LcovFileSummary {
    return {
        path,
        linesFound,
        linesHit,
        branchesFound,
        branchesHit,
        functionsFound,
        functionsHit,
        uncoveredLines,
        uncoveredBranchLines,
        uncoveredFunctions,
    };
}

test("checkFileMinimums passes when every file meets the floor", () => {
    // Arrange
    const files = [
        lcovFile({ path: "src/a.mts", linesFound: 10, linesHit: 10 }),
        lcovFile({ path: "src/b.mts", linesFound: 20, linesHit: 18 }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { line: 90 } });

    // Assert
    assert.deepEqual(result, { pass: true, failedFiles: 0, failures: [] });
});

test("checkFileMinimums names the file, metric and shortfall", () => {
    // Arrange
    const files = [lcovFile({ path: "src/a.mts", linesFound: 10, linesHit: 8 })];

    // Act
    const result = checkFileMinimums({ files, minimums: { line: 90 } });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failedFiles, 1);
    assert.deepEqual(result.failures[0], {
        file: "src/a.mts",
        metric: "line",
        hit: 8,
        found: 10,
        minimum: 90,
        needed: 1,
        message: "line 80.0% (8/10) < 90% minimum — 1 more line hit needed",
    });
});

test("checkFileMinimums names uncovered branch lines in a branch failure", () => {
    // Arrange — the report carries BRDA detail for the untaken branches.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            branchesFound: 2,
            branchesHit: 1,
            uncoveredBranchLines: [11, 24],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { branch: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "branch 50.0% (1/2) < 100% minimum — 1 more branch hit needed; uncovered branch lines: 11, 24",
    );
});

test("checkFileMinimums omits uncovered branch line names without detail", () => {
    // Arrange — a summary-only report has no BRDA lines to name.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            branchesFound: 2,
            branchesHit: 1,
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { branch: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "branch 50.0% (1/2) < 100% minimum — 1 more branch hit needed",
    );
});

test("checkFileMinimums keeps five uncovered branch lines uncounted", () => {
    // Arrange — exactly the message cap names every line.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            branchesFound: 5,
            branchesHit: 0,
            uncoveredBranchLines: [1, 2, 3, 4, 5],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { branch: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "branch 0.0% (0/5) < 100% minimum — 5 more branch hits needed; uncovered branch lines: 1, 2, 3, 4, 5",
    );
});

test("checkFileMinimums caps uncovered branch line names beyond five", () => {
    // Arrange — one line over the cap is counted rather than named.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            branchesFound: 6,
            branchesHit: 0,
            uncoveredBranchLines: [1, 2, 3, 4, 5, 6],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { branch: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "branch 0.0% (0/6) < 100% minimum — 6 more branch hits needed; uncovered branch lines: 1, 2, 3, 4, 5 (+1 more)",
    );
});

test("checkFileMinimums names uncovered lines in a line failure", () => {
    // Arrange — the report carries DA detail for the unhit lines.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 8,
            uncoveredLines: [3, 7],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { line: 90 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "line 80.0% (8/10) < 90% minimum — 1 more line hit needed; uncovered lines: 3, 7",
    );
});

test("checkFileMinimums caps uncovered line names beyond five", () => {
    // Arrange — one line over the cap is counted rather than named.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 6,
            linesHit: 0,
            uncoveredLines: [1, 2, 3, 4, 5, 6],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { line: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "line 0.0% (0/6) < 100% minimum — 6 more line hits needed; uncovered lines: 1, 2, 3, 4, 5 (+1 more)",
    );
});

test("checkFileMinimums names uncovered functions with their lines in a function failure", () => {
    // Arrange — the report carries FN/FNDA detail for the uncalled functions.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            functionsFound: 4,
            functionsHit: 2,
            uncoveredFunctions: [
                { name: "read", line: 3 },
                { name: "format", line: 12 },
            ],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { function: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "function 50.0% (2/4) < 100% minimum — 2 more function hits needed; uncovered functions: read (line 3), format (line 12)",
    );
});

test("checkFileMinimums names an uncovered function without a line", () => {
    // Arrange — FNDA named the function without a preceding FN line.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            functionsFound: 1,
            functionsHit: 0,
            uncoveredFunctions: [{ name: "read", line: null }],
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { function: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "function 0.0% (0/1) < 100% minimum — 1 more function hit needed; uncovered functions: read",
    );
});

test("checkFileMinimums caps uncovered function names beyond five", () => {
    // Arrange — one function over the cap is counted rather than named.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            functionsFound: 6,
            functionsHit: 0,
            uncoveredFunctions: [1, 2, 3, 4, 5, 6].map((line) => ({
                name: `f${line}`,
                line,
            })),
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { function: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "function 0.0% (0/6) < 100% minimum — 6 more function hits needed; uncovered functions: f1 (line 1), f2 (line 2), f3 (line 3), f4 (line 4), f5 (line 5) (+1 more)",
    );
});

test("checkFileMinimums omits uncovered function names without detail", () => {
    // Arrange — a summary-only report has no FN/FNDA lines to name.
    const files = [
        lcovFile({
            path: "src/a.mts",
            linesFound: 10,
            linesHit: 10,
            functionsFound: 2,
            functionsHit: 1,
        }),
    ];

    // Act
    const result = checkFileMinimums({ files, minimums: { function: 100 } });

    // Assert
    assert.equal(
        result.failures[0]?.message,
        "function 50.0% (1/2) < 100% minimum — 1 more function hit needed",
    );
});

test("checkFileMinimums exempts a declared adapter path", () => {
    // Arrange — the adapter's uncovered branches are its effect boundary.
    const files = [lcovFile({ path: "lib/git.mts", linesFound: 10, linesHit: 5 })];

    // Act
    const result = checkFileMinimums({
        files,
        minimums: { line: 90 },
        exempt: new Set(["lib/git.mts"]),
    });

    // Assert
    assert.deepEqual(result, { pass: true, failedFiles: 0, failures: [] });
});

test("checkFileMinimums skips a metric with nothing to cover", () => {
    // Arrange — a branch-free module cannot fail a branch floor.
    const files = [lcovFile({ path: "src/a.mts", linesFound: 4, linesHit: 4 })];

    // Act
    const result = checkFileMinimums({ files, minimums: { branch: 90 } });

    // Assert
    assert.deepEqual(result, { pass: true, failedFiles: 0, failures: [] });
});

test("checkFileMinimums caps the files it lists and counts the rest", () => {
    // Arrange
    const files = Array.from({ length: 12 }, (_, index) =>
        lcovFile({
            path: `src/f${index}.mts`,
            linesFound: 10,
            linesHit: 0,
        }),
    );

    // Act
    const result = checkFileMinimums({ files, minimums: { line: 90 } });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failedFiles, 12);
    assert.equal(result.failures.length, 10);
    assert.equal(result.failures[0]?.file, "src/f0.mts");
});

// --- normaliseCoveragePath ---

test("normaliseCoveragePath yields a repo-relative path", () => {
    // Arrange — the shapes a coverage reporter writes, absolute first.
    const cases: [string, string][] = [
        ["/repo/src/a.mts", "src/a.mts"],
        ["file:///repo/src/a.mts", "src/a.mts"],
        ["./src/a.mts", "src/a.mts"],
        ["src/a.mts", "src/a.mts"],
    ];

    // Act
    const found = cases.map(([raw]) =>
        normaliseCoveragePath({
            path: raw,
            root: "/repo",
            paths: { isAbsolute, relative },
        }),
    );

    // Assert
    assert.deepEqual(
        found,
        cases.map(([, expected]) => expected),
    );
});

test("normaliseCoveragePath resolves a package-relative report against its root", () => {
    // Arrange — a frontend package writes `src/...`, not `frontend/src/...`.
    const cases: [string, string][] = [
        ["src/a.ts", "frontend/src/a.ts"],
        ["./src/a.ts", "frontend/src/a.ts"],
        ["frontend/src/a.ts", "frontend/src/a.ts"],
        ["/repo/frontend/src/a.ts", "frontend/src/a.ts"],
    ];

    // Act
    const found = cases.map(([raw]) =>
        normaliseCoveragePath({
            path: raw,
            root: "/repo",
            coverageRoot: "frontend",
            paths: { isAbsolute, relative },
        }),
    );

    // Assert
    assert.deepEqual(
        found,
        cases.map(([, expected]) => expected),
    );
});

// --- runNodeCoverageStep ---

test("skips when no coverage.node in config", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({ root: dir, config: { version: TEST_SHA } });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("skips when no .defined.json exists", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("fails when the coverage command fails", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { node: { command: "false" } } },
    });

    // Act
    const { result, notes } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
        runnerOutcomes: { sh: { status: 1, stderr: "boom" } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        `node-coverage: coverage command failed: exit 1 (working root ${dir}) — failing command: false`,
    );
    assert.deepEqual(notes, ["defined: command output tail:", "boom"]);
});

test("names captured-empty output as possibly consumed by the reporter", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { node: { command: "false" } } },
    });

    // Act
    const { result, notes } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
        runnerOutcomes: { sh: { status: 1 } },
    });

    // Assert
    assert.match(
        result.notice ?? "",
        /coverage command failed: exit 1: no output \(working root .*\) — failing command: false — no diagnostics captured; a coverage reporter may have consumed them/u,
    );
    assert.ok(
        (result.notice ?? "").includes(`working root ${dir}`),
        "the notice names the tree the command ran in",
    );
    assert.deepEqual(notes, []);
});

test("fails when the command writes no lcov.info", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "echo ok" } },
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no coverage report/u);
});

test("repair skips coverage generation entirely (verification-only, #65)", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm t" } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["LF:100", "LH:90"].join("\n"),
    });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        mode: "fix",
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /deferred to verification/u);
    assert.equal(calls.length, 0);
});

test("write-capable no-fix runs in the repo so the report survives (#65)", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm t" } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["LF:100", "LH:90"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        mode: "no-fix",
        repoWritable: true,
        trackedFiles: ["package.json"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    // The report lives only in the repo; a discarded scratch would not find it.
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /90\.0%/u);
});

test("the pass notice shows the exact line percentage, floored", async () => {
    // Arrange — 724/2500 passes a 20% minimum; a one-decimal notice would read
    // "29.0%", the rounding the failure message refuses.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm t", minimums: { line: 20 } } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["LF:2500", "LH:724"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "node-coverage: 28.96% line (724/2500)");
});

test("the pass notice names branch, function and a lowered adapter floor", async () => {
    // Arrange — one pure file above the floor, one declared adapter on 80%.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    minimums: { line: 80 },
                    fileMinimums: { line: 90 },
                    adapterMinimums: { line: 80 },
                },
            },
            purity: {
                effects: {
                    scope: ["src/**"],
                    allow: { "src/io.mts": ["fs"] },
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/pure.mts",
            "LF:16",
            "LH:16",
            "BRF:2",
            "BRH:2",
            "FNF:2",
            "FNH:2",
            "end_of_record",
            "SF:src/io.mts",
            "LF:4",
            "LH:4",
            "BRF:2",
            "BRH:1",
            "FNF:2",
            "FNH:0",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        result.notice,
        "node-coverage: 100.0% line (20/20), 75.0% branch (3/4), 50.0% function (2/4); 1 adapter file(s) on a floor below the house 100",
    );
});

/** One adapter-count row's step result, shaped for the table assertion. */
async function coverageNoticeRow(
    row: { readonly label: string },
    dir: string,
): Promise<{ label: string; status: string; notice: string | undefined }> {
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });
    return { label: row.label, status: result.status, notice: result.notice };
}

test("the adapter count follows a declared adapter floor and skips an exclusion", async () => {
    // Arrange — only a declared adapter floor below 100 is counted.
    const CASES = [
        {
            label: "adapter floor declared",
            adapterMinimums: { line: 80 },
            adapterHit: 10,
            exclude: false,
            counted: true,
        },
        {
            label: "adapter floor at the house default",
            adapterMinimums: { line: 100 },
            adapterHit: 10,
            exclude: false,
            counted: false,
        },
        {
            label: "excluded from coverage",
            adapterMinimums: { line: 80 },
            adapterHit: 0,
            exclude: true,
            counted: false,
        },
    ];
    const runs: Array<{
        label: string;
        status: string;
        notice: string | undefined;
    }> = [];
    for (const row of CASES) {
        const dir = await makeTempDir("quality-nc-");
        await setupCoverageRepo({
            root: dir,
            config: {
                version: TEST_SHA,
                coverage: {
                    node: {
                        command: "npm t",
                        minimums: { line: 10 },
                        fileMinimums: { line: 90 },
                        adapterMinimums: row.adapterMinimums,
                        ...(row.exclude ? { exclude: ["src/io.mts"] } : {}),
                    },
                },
                purity: {
                    effects: {
                        scope: ["src/**"],
                        allow: { "src/io.mts": ["fs"] },
                    },
                },
            },
            reportPath: "coverage/lcov.info",
            reportContent: [
                "SF:src/pure.mts",
                "LF:10",
                "LH:10",
                "end_of_record",
                "SF:src/io.mts",
                "LF:10",
                `LH:${row.adapterHit}`,
                "end_of_record",
            ].join("\n"),
        });

        // Act
        runs.push(await coverageNoticeRow(row, dir));
    }

    // Assert
    assert.deepEqual(
        runs.map((run) => ({
            label: run.label,
            status: run.status,
            counted:
                run.notice?.includes("; 1 adapter file(s) on a floor below the house 100") ?? false,
        })),
        CASES.map((row) => ({
            label: row.label,
            status: "pass",
            counted: row.counted,
        })),
    );
});

test("gates line coverage against the effective minimum", async () => {
    // Arrange
    const SCENARIOS = [
        {
            label: "meets default 80%",
            minimums: undefined,
            lh: 85,
            re: /85\.0%/u,
            status: "pass",
        },
        {
            label: "below default 80%",
            minimums: undefined,
            lh: 50,
            re: /50\.0%.*80%/u,
            status: "fail",
        },
        {
            label: "meets custom 50%",
            minimums: { line: 50 },
            lh: 60,
            re: /60\.0%/u,
            status: "pass",
        },
    ] as const;

    // Act
    const outcomes = await Promise.all(
        SCENARIOS.map(async ({ minimums, lh }) => {
            const config: Record<string, unknown> = {
                version: TEST_SHA,
                coverage: { node: { command: "npm t" } },
            };
            if (minimums) {
                (config.coverage as { node: { minimums?: unknown } }).node.minimums = minimums;
            }
            const dir = await makeTempDir("quality-nc-");
            await setupCoverageRepo({
                root: dir,
                config,
                reportPath: "coverage/lcov.info",
                reportContent: ["LF:100", `LH:${lh}`].join("\n"),
            });
            const { result } = await runCoverageScenario({
                step: runNodeCoverageStep,
                repoRoot: dir,
                scratchDir: dir,
                trackedFiles: ["package.json"],
            });
            return { status: result.status, notice: result.notice ?? "" };
        }),
    );

    // Assert
    assert.deepEqual(
        outcomes.map(({ status }) => status),
        SCENARIOS.map(({ status }) => status),
    );
    assert.deepEqual(
        outcomes.map(({ notice }, index) => SCENARIOS[index]?.re.test(notice)),
        SCENARIOS.map(() => true),
    );
});

test("no-fix runs the coverage command in a scratch workspace, isolated from the repo", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { node: { command: "npm t" } } },
        // A report in the repo must NOT satisfy the pass: no-fix runs the
        // command in the scratch (left empty by the fake) and reads the report
        // from there too, so the repo's report is invisible.
        reportPath: "coverage/lcov.info",
        reportContent: ["LF:100", "LH:90"].join("\n"),
    });
    await writeFile(join(dir, "package.json"), "{}");
    const calls: string[][] = [];
    const scratch = { dir: null as string | null };
    try {
        const runner = (async ({ cmd, args, cwd }) => {
            calls.push([cmd, ...(args ?? []), cwd ?? ""]);
            return {
                status: 0,
                stdout: "",
                stderr: "",
                signal: null,
                timedOut: false,
                cancelled: false,
                truncated: false,
            } satisfies CommandResult;
        }) as typeof import("../../lib/proc.mts").run;
        // Act
        const result = await runNodeCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["package.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.match(result.notice ?? "", /no coverage report/u);
        assert.equal(calls.length, 1);
        assert.equal(calls[0]![0], "sh");
        const runCwd = calls[0]!.at(-1)!;
        assert.notEqual(runCwd, dir);
        assert.equal(scratch.dir, runCwd);
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix validates the report the command writes into the scratch", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { node: { command: "npm t" } } },
    });
    await writeFile(join(dir, "package.json"), "{}");
    const calls: string[][] = [];
    const scratch = { dir: null as string | null };
    try {
        // Act
        const result = await runNodeCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["package.json"],
            runner: reportWriterRunner({
                calls,
                lcov: ["LF:100", "LH:90"].join("\n"),
            }),
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.match(result.notice ?? "", /90\.0%/u);
        assert.equal(scratch.dir, calls[0]!.at(-1));
    } finally {
        cleanupScratch(scratch);
    }
});

test("reports a malformed lcov report as an execution error", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-bad-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { node: { command: "npm t" } } },
        reportPath: "coverage/lcov.info",
        reportContent: "LF:10\nLH:garbage\n",
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /invalid lcov report/u);
});

test("no-fix runs the consumer command once", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm run test:coverage" } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["LF:100", "LH:90"].join("\n"),
    });

    // Act
    const { calls } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.equal(calls[0]![0], "sh");
    assert.equal(calls[0]![1], "-c");
    assert.equal(calls[0]![2], "npm run test:coverage");
});

test("per-file minimums fail a file the aggregate hides", async () => {
    // Arrange — 18 of 20 lines passes the 80% aggregate while one file sits
    // at 80% of its own, below the 90% per-file floor.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    minimums: { line: 80 },
                    fileMinimums: { line: 90 },
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
            "SF:src/b.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert — the failure is a named diagnostic, not a prose notice.
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 file below the floor/u);
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/b.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 80.0% (8/10) < 90% minimum — 1 more line hit needed",
        },
    ]);
});

/** A report whose second file falls below a floor the aggregate hides. */
function hiddenGapReport({ secondHit }: { secondHit: number }): string {
    return [
        "SF:src/a.mts",
        "LF:10",
        "LH:10",
        "end_of_record",
        "",
        "SF:src/b.mts",
        "LF:10",
        `LH:${secondHit}`,
        "end_of_record",
    ].join("\n");
}

/**
 * A repo with one aggregate minimum and optionally a per-file floor: the
 * per-file floor must default to the house 100/100/100 when it is absent.
 */
async function defaultFloorRepo({
    minimums,
    fileMinimums,
    adapterMinimums,
    reportContent,
    extra = {},
}: {
    minimums?: { line?: number; branch?: number; function?: number };
    fileMinimums?: { line?: number; branch?: number; function?: number };
    adapterMinimums?: { line: number; branch?: number; function?: number };
    reportContent: string;
    extra?: Record<string, unknown>;
}): Promise<string> {
    const dir = await makeTempDir("quality-nc-");
    const node: Record<string, unknown> = { command: "npm t" };
    if (minimums !== undefined) {
        node.minimums = minimums;
    }
    if (fileMinimums !== undefined) {
        node.fileMinimums = fileMinimums;
    }
    if (adapterMinimums !== undefined) {
        node.adapterMinimums = adapterMinimums;
    }
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node },
            ...extra,
        },
        reportPath: "coverage/lcov.info",
        reportContent,
    });
    return dir;
}

/** A base config whose node coverage stages one line migration. */
function baseConfigWithMigration({
    fileMinimums = 80,
    to = 95,
}: {
    fileMinimums?: number;
    to?: number;
} = {}) {
    return {
        version: TEST_SHA,
        coverage: {
            node: {
                command: "npm t",
                minimums: { line: 80 },
                fileMinimums: { line: fileMinimums },
            },
        },
        legacyCodebase: {
            migrations: [
                {
                    rule: "coverage.fileMinimums.line",
                    from: 80,
                    to,
                    owner: "mark",
                    ticket: "#28",
                    due: "2099-12-31",
                },
            ],
        },
    };
}

test("an absent fileMinimums defaults the file floor to the house 100", async () => {
    // Arrange — src/b sits exactly on 100%, the house default; the aggregate passes.
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: hiddenGapReport({ secondHit: 10 }),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("an absent fileMinimums fails a file below the house 100", async () => {
    // Arrange — 7/10 is below the default floor while the aggregate still passes.
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: hiddenGapReport({ secondHit: 7 }),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/b.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 70.0% (7/10) < 100% minimum — 3 more line hits needed",
        },
    ]);
});

test("an absent fileMinimums does not cap the floor at a low aggregate", async () => {
    // Arrange — an 18% aggregate still gets the 100% file floor.
    const dir = await defaultFloorRepo({
        minimums: { line: 18 },
        reportContent: [
            "SF:src/a.mts",
            "LF:20",
            "LH:18",
            "end_of_record",
            "",
            "SF:src/b.mts",
            "LF:80",
            "LH:0",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert — the 18/100 report passes 18%, and src/b fails the 100% file floor.
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 100% minimum/u);
});

test("an absent fileMinimums keeps the 100 floor below a high aggregate", async () => {
    // Arrange — a 97% aggregate no longer caps the file floor at 80.
    const dir = await defaultFloorRepo({
        minimums: { line: 97 },
        reportContent: [
            "SF:src/a.mts",
            "LF:100",
            "LH:79",
            "end_of_record",
            "",
            "SF:src/b.mts",
            "LF:3000",
            "LH:3000",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert — 3079/3100 passes 97%, and src/a fails the 100% file floor.
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 100% minimum/u);
});

test("an absent aggregate minimum still applies the house file floor", async () => {
    // Arrange — no minimums key: the aggregate defaults to 80, the file floor to 100.
    const dir = await defaultFloorRepo({
        reportContent: hiddenGapReport({ secondHit: 7 }),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 100% minimum/u);
});

test("an explicit fileMinimums overrides the default floor", async () => {
    // Arrange — 8/10 passes the default 80 but fails the declared 90.
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: hiddenGapReport({ secondHit: 8 }),
    });
    const configPath = join(dir, ".defined.json");
    const config = JSON.parse(await readFile(configPath, "utf8")) as {
        coverage: { node: { fileMinimums?: { line: number } } };
    };
    config.coverage.node.fileMinimums = { line: 90 };
    await writeFile(configPath, `${JSON.stringify(config)}\n`);

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 90% minimum/u);
});

test("an undeclared adapter floor falls back to the house default", async () => {
    // Arrange — src/b is the declared adapter and sits below the 100 default.
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: hiddenGapReport({ secondHit: 7 }),
        extra: {
            purity: {
                effects: {
                    scope: ["src/**"],
                    allow: { "src/b.mts": ["fs"] },
                },
            },
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 100% minimum/u);
});

test("a migration keeps a base file low while new code meets the target", async () => {
    // Arrange — the legacy file is at 80; the new file is also at 80.
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 80 },
        reportContent: [
            "SF:src/legacy.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
            "",
            "SF:src/new.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
        ].join("\n"),
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — only the new file is below its 97% target.
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/new.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 80.0% (8/10) < 97% minimum — 2 more line hits needed",
        },
    ]);
});

test("a migration passes with the base file low and reports the remaining gap", async () => {
    // Arrange — the legacy file at 80 is the only gap.
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 80 },
        reportContent: [
            "SF:src/legacy.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
            "",
            "SF:src/new.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
        ].join("\n"),
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base file\(s\) below the 97% target/u);
    assert.match(result.notice ?? "", /due 2099-12-31/u);
});

test("a past-due migration applies the target to the base file too", async () => {
    // Arrange
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 80 },
        reportContent: [
            "SF:src/legacy.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
            "",
            "SF:src/new.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
        ].join("\n"),
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2020-01-01",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — src/legacy is now held to 97 despite being a base file.
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 97% minimum/u);
});

test("a migration grandfathers a base file below the house 100 floor", async () => {
    // Arrange — no declared floor; the house default is 100/100/100.
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: [
            "SF:src/legacy.mts",
            "LF:100",
            "LH:95",
            "end_of_record",
            "",
            "SF:src/new.mts",
            "LF:100",
            "LH:95",
            "end_of_record",
        ].join("\n"),
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 90,
                        to: 100,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — the base file keeps its 90% `from` floor; new code hits 100.
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/new.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 95.0% (95/100) < 100% minimum — 5 more line hits needed",
        },
    ]);
    assert.match(result.notice ?? "", /1 base file\(s\) below the 100% target/u);
});

test("a migration grandfathers a base file when the ratchet omits fileMinimums", async () => {
    // Arrange — base and working both omit fileMinimums; the house floor is
    // 100 and the migration stages 90 -> 100.
    const legacyCodebase = {
        migrations: [
            {
                rule: "coverage.fileMinimums.line",
                from: 90,
                to: 100,
                owner: "mark",
                ticket: "#123",
                due: "2099-12-31",
            },
        ],
    };
    applyBaseConfig({
        version: TEST_SHA,
        coverage: { node: { command: "npm t", minimums: { line: 80 } } },
        legacyCodebase,
    });
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: [
            "SF:src/legacy.mts",
            "LF:100",
            "LH:95",
            "end_of_record",
            "",
            "SF:src/new.mts",
            "LF:100",
            "LH:95",
            "end_of_record",
        ].join("\n"),
        extra: { legacyCodebase },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — the base file keeps its 90% `from` floor; new code hits 100.
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/new.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 95.0% (95/100) < 100% minimum — 5 more line hits needed",
        },
    ]);
    assert.match(result.notice ?? "", /1 base file\(s\) below the 100% target/u);
});

test("a stale migration fails when no base file is below the target", async () => {
    // Arrange — the base file already meets the 97% target.
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: ["SF:src/legacy.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        "node-coverage: stale migration: coverage.fileMinimums.line — the working report has no base file below the target",
    );
    assert.equal(
        result.errors?.[0]?.message,
        "stale migration coverage.fileMinimums.line: the working report has no base file below the 100% target — remove it from .defined.json",
    );
    assert.equal(result.errors?.[0]?.rule, "legacyCodebase");
});

test("a branch retires a base coverage migration the working config omits", async () => {
    // Arrange — the base staged 80 -> 95; the branch declares 95 and drops it.
    applyBaseConfig(baseConfigWithMigration());
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 95 },
        reportContent: ["SF:src/legacy.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — the base file meets the raised floor, and the run says why the
    // migration disappeared rather than failing it as stale.
    assert.equal(result.status, "pass");
    assert.equal(result.errors, undefined);
    assert.match(
        result.notice ?? "",
        /retired migration coverage\.fileMinimums\.line in the working \.defined\.json/u,
    );
    assert.deepEqual(result.notices, [
        {
            kind: "migration",
            file: ".defined.json",
            message:
                "retired migration coverage.fileMinimums.line in the working .defined.json — the base revision still carries it until merge",
        },
    ]);
});

test("a migration still declared by the working config stays stale", async () => {
    // Arrange — the base and the branch both declare it, and no base file is
    // below the target.
    const base = baseConfigWithMigration();
    applyBaseConfig(base);
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        reportContent: ["SF:src/legacy.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
        extra: { legacyCodebase: base.legacyCodebase },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /stale migration/u);
    assert.equal(result.errors?.[0]?.rule, "legacyCodebase");
});

test("retiring a migration while lowering fileMinimums keeps the base floor", async () => {
    // Arrange — the base floor is 95; the branch removes the migration and
    // lowers its declared per-file floor to 50.
    applyBaseConfig(baseConfigWithMigration({ fileMinimums: 95, to: 95 }));
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 85 },
        reportContent: ["SF:src/legacy.mts", "LF:10", "LH:8", "end_of_record"].join("\n"),
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — the ratchet keeps the base's 95 floor.
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 95% minimum/u);
    assert.match(result.notice ?? "", /retired migration/u);
});

test("an absent working config keeps the base coverage migration", async () => {
    // Arrange — no working .defined.json; the base stages 80 -> 95 over an 80% file.
    applyBaseConfig(baseConfigWithMigration());
    applyBaseFiles(["src/legacy.mts"]);
    const dir = await makeTempDir("quality-nc-");
    mkdirSync(join(dir, "coverage"), { recursive: true });
    writeFileSync(
        join(dir, "coverage/lcov.info"),
        ["SF:src/legacy.mts", "LF:10", "LH:8", "end_of_record"].join("\n"),
    );

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — a missing file is a broken checkout, not a retirement.
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base file\(s\) below the 95% target/u);
    assert.doesNotMatch(result.notice ?? "", /retired migration/u);
});

test("a migration gap ignores an adapter on its declared floor", async () => {
    // Arrange — the only base file below target is a declared adapter with its
    // own floor, so the file migration has nothing to grandfather.
    applyBaseFiles(["src/adapter.mts"]);
    const dir = await defaultFloorRepo({
        minimums: { line: 80 },
        adapterMinimums: { line: 80 },
        reportContent: ["SF:src/adapter.mts", "LF:10", "LH:8", "end_of_record"].join("\n"),
        extra: {
            purity: {
                effects: {
                    scope: ["src/**"],
                    allow: { "src/adapter.mts": ["fs"] },
                },
            },
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    }).then((scenario) => scenario.result);

    // Assert — the adapter cannot keep a stale migration alive.
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /stale migration/u);
});

/** Config naming one effect adapter, with optional node-floor overrides. */
function adapterConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        version: TEST_SHA,
        coverage: {
            node: {
                command: "npm t",
                minimums: { line: 80 },
                fileMinimums: { line: 90 },
                ...overrides,
            },
        },
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/b.mts": ["fs"] },
            },
        },
    };
}

test("per-file minimums judge a declared effect adapter", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: adapterConfig(),
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
            "SF:src/b.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/b.mts",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 80.0% (8/10) < 90% minimum — 1 more line hit needed",
        },
    ]);
});

test("adapterMinimums lower a declared adapter's floor", async () => {
    // Arrange — the same 8/10 adapter passes the declared 80% adapter floor.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: adapterConfig({ adapterMinimums: { line: 80 } }),
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
            "SF:src/b.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("an adapter floor states only the metrics it declares", async () => {
    // Arrange — the file floor carries a 90% branch floor; the adapter floor
    // declares the line only, so the branch metric is unchecked for it.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: adapterConfig({ adapterMinimums: { line: 80 } }),
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:10",
            "BRF:2",
            "BRH:2",
            "end_of_record",
            "SF:src/b.mts",
            "LF:10",
            "LH:8",
            "BRF:4",
            "BRH:0",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("an absolute SF path still matches its adapter declaration", async () => {
    // Arrange — a reporter may write the absolute path it ran from.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: adapterConfig({ adapterMinimums: { line: 80 } }),
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:10",
            "end_of_record",
            `SF:${join(dir, "src/b.mts")}`,
            "LF:10",
            "LH:8",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

/** A two-file report: one short on lines, one on branches. */
async function unevenReportRepo(): Promise<string> {
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    minimums: { line: 70 },
                    fileMinimums: { line: 90, branch: 90 },
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "LF:10",
            "LH:8",
            "end_of_record",
            "SF:src/b.mts",
            "LF:10",
            "LH:10",
            "BRF:4",
            "BRH:2",
            "end_of_record",
        ].join("\n"),
    });
    return dir;
}

test("per-file failures name each file's metric", async () => {
    // Arrange
    const dir = await unevenReportRepo();

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert — each metric carries its own rule id and file.
    assert.deepEqual(
        result.errors?.map((error) => ({ rule: error.rule, file: error.file })),
        [
            { rule: "coverage/line", file: "src/a.mts" },
            { rule: "coverage/branch", file: "src/b.mts" },
        ],
    );
});

test("a per-file branch failure names uncovered branch lines", async () => {
    // Arrange — src/b has one of its two branches taken on line 7.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm t" } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/b.mts",
            "DA:7,1",
            "LF:1",
            "LH:1",
            "BRDA:7,0,0,1",
            "BRDA:7,0,1,0",
            "BRF:2",
            "BRH:1",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(
        result.errors?.[0]?.message,
        "branch 50.0% (1/2) < 100% minimum — 1 more branch hit needed; uncovered branch lines: 7",
    );
});

test("a per-file line failure names uncovered lines", async () => {
    // Arrange — src/a has one of its two lines unhit on line 4; the aggregate
    // floor passes so the per-file finding is the result.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    minimums: { line: 40 },
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "DA:1,1", "DA:4,0", "LF:2", "LH:1", "end_of_record"].join(
            "\n",
        ),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(
        result.errors?.[0]?.message,
        "line 50.0% (1/2) < 100% minimum — 1 more line hit needed; uncovered lines: 4",
    );
});

test("a per-file function failure names uncovered functions", async () => {
    // Arrange — src/a calls one of its two functions; read on line 2 is uncalled.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { node: { command: "npm t" } },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:src/a.mts",
            "DA:1,1",
            "LF:1",
            "LH:1",
            "FN:2,read",
            "FNDA:0,read",
            "FNDA:1,called",
            "FNF:2",
            "FNH:1",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(
        result.errors?.[0]?.message,
        "function 50.0% (1/2) < 100% minimum — 1 more function hit needed; uncovered functions: read (line 2)",
    );
});

test("the per-file notice counts the failing files", async () => {
    // Arrange
    const dir = await unevenReportRepo();

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /2 files below the floor/u);
});

test("a declared source population passes when the report contains it", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["src/**/*.mts"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("a source file absent from the report fails by name", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["src/**/*.mts"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts", "src/b.mts"],
    });

    // Assert — the missing module is the finding, not an invisible gap.
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 source file is absent/u);
    assert.deepEqual(
        result.errors?.map((error) => ({
            rule: error.rule,
            file: error.file,
        })),
        [{ rule: "coverage/source", file: "src/b.mts" }],
    );
    assert.match(result.errors?.[0]?.message ?? "", /type-only module/u);
});

test("a missing source names a runner-agnostic reporting remedy", async () => {
    // Arrange — the report omits a declared source file.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["src/**/*.mts"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts", "src/b.mts"],
    });

    // Assert — the remedy fits any runner, not just Node's flag.
    const message = result.errors?.[0]?.message ?? "";
    assert.match(message, /report every source file in coverage\.node\.command/u);
    assert.doesNotMatch(message, /include-all in the coverage command/u);
});

test("a branch coverage command cannot hide a file in the base source population", async () => {
    // Arrange — the base declares the population; the branch narrows its own
    // command so the report it produces omits `src/b.mts`.
    applyBaseConfig({
        version: TEST_SHA,
        coverage: {
            node: { command: "npm t", source: ["src/**/*.mts"] },
        },
    });
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm run test:narrow",
                    source: ["src/**/*.mts"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts", "src/b.mts"],
    });

    // Assert — the working command ran, and the base population still fails.
    assert.ok(
        calls.some((call) => call.includes("npm run test:narrow")),
        "the working command governs once the base declares a population",
    );
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => ({
            rule: error.rule,
            file: error.file,
        })),
        [{ rule: "coverage/source", file: "src/b.mts" }],
    );
});

test("a declared source exclusion passes when the file is absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["src/**/*.mts"],
                    exclude: ["src/generated/**"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts", "src/generated/b.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("a source selector matching no tracked file fails as a config error", async () => {
    // Arrange
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["missing/**/*.mts"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.mts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "src/a.mts"],
    });

    // Assert — an empty population is never a clean run.
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /matches no tracked file/u);
    assert.equal(result.errors?.[0]?.rule, "coverage/source");
});

test("a coverage root maps a package-relative report onto the population", async () => {
    // Arrange — Vitest ran in `frontend/`, so the report says `src/a.ts`.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    source: ["frontend/src/**/*.ts"],
                    root: "frontend",
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: ["SF:src/a.ts", "LF:10", "LH:10", "end_of_record"].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json", "frontend/src/a.ts"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("a declared coverage exclusion is not held to the per-file floor", async () => {
    // Arrange — audit tooling is in the report but outside the product graph.
    const dir = await makeTempDir("quality-nc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                node: {
                    command: "npm t",
                    minimums: { line: 0 },
                    fileMinimums: { line: 90 },
                    exclude: ["tools/**"],
                },
            },
        },
        reportPath: "coverage/lcov.info",
        reportContent: [
            "SF:tools/mutation/stryker.config.mts",
            "LF:10",
            "LH:0",
            "end_of_record",
        ].join("\n"),
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runNodeCoverageStep,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.equal(result.status, "pass");
});
