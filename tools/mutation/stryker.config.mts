// tools/mutation/stryker.config.mts — the whole-repo audit's Stryker config.
//
// Consumer-owned: binds this checkout's scope, test selection, pins and
// artefact paths for the shared mutation-harness engine. `tools/mutation/` is
// an isolated tool package: it is not product code, not gate config and not
// part of any repo package's dependency graph.
//
// The audit is on demand and audit-only: `.defined.json` carries no mutation
// entry, and no score enters the gate. `stryker-trial.conf.json` is the frozen
// regex-trial control arm (pinned concurrency 12); this file is the
// reproducible baseline. Scope and test exclusions live in `scope.json`.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface MutationScope {
    mutate: string[];
    excludedTests: Record<string, string>;
}

const DEFAULT_CONCURRENCY = 4;
const repoRoot = resolve(import.meta.dirname, "../..");
const scope = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8"),
) as MutationScope;

function invalidConcurrency(raw: string): Error {
    return new Error(
        `MUTATION_CONCURRENCY must be a positive integer; got: ${raw}`,
    );
}

function parseConcurrency(raw: string | undefined): number {
    if (raw === undefined || raw === "") {
        return DEFAULT_CONCURRENCY;
    }
    if (!/^[1-9]\d*$/u.test(raw)) {
        throw invalidConcurrency(raw);
    }
    const concurrency = Number(raw);
    if (!Number.isSafeInteger(concurrency)) {
        throw invalidConcurrency(raw);
    }
    return concurrency;
}

function codepointOrder(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    return left > right ? 1 : 0;
}

const gitFiles = execFileSync(
    "/usr/bin/git",
    ["ls-files", "-co", "--exclude-standard", "*.test.mts", "*.test.ts"],
    { cwd: repoRoot, encoding: "utf8" },
);
const excludedTests = new Set(Object.keys(scope.excludedTests));
const testFiles = gitFiles
    .split("\n")
    .map((file) => file.trim())
    .filter((file) => file.length > 0 && !excludedTests.has(file))
    .sort(codepointOrder);

export default {
    testRunner: "tap",
    tap: { testFiles },
    mutate: scope.mutate,
    coverageAnalysis: "perTest",
    reporters: ["json", "clear-text"],
    concurrency: parseConcurrency(process.env.MUTATION_CONCURRENCY),
    // Audit-comparability pins: a mutant timeout is
    // timeoutFactor * dry-run net time + timeoutMS, so changing either makes
    // two runs incomparable. Pin them per campaign; 10,000 ms matches the
    // 2026-12-13 estate default.
    timeoutMS: 10000,
    timeoutFactor: 0.1,
    // The tap runner's dry run is sequential over every selected file; a wide
    // suite on a loaded host can exceed the 5-minute default.
    dryRunTimeoutMinutes: 20,
    thresholds: { high: 100, low: 0, break: null },
    incremental: false,
    incrementalFile: ".mutation-testing/incremental.json",
    jsonReporter: { fileName: ".mutation-testing/report.json" },
    // Stryker deletes tempDirName wholesale on success, so the sandbox is a
    // subdirectory; putting it at `.mutation-testing/` would take the reports
    // with it.
    tempDirName: ".mutation-testing/sandbox",
    ignorePatterns: [
        ".mutation-testing/**",
        "coverage/**",
        ".git/**",
        "**/node_modules/**",
    ],
};
