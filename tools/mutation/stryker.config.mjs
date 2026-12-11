import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";

/**
 * StrykerJS config for the `defined` whole-repo mutation audit.
 *
 * Run from the repository root (the npm scripts do this) so the relative globs
 * and report paths resolve as written. `tools/mutation/` is an isolated tool
 * package: it is not product code, not gate config and not part of any repo
 * package's dependency graph.
 *
 * The audit is on demand and audit-only: `.defined.json` carries no mutation
 * entry, and no score enters the gate. `stryker-trial.conf.json` is the scoped
 * control-arm config; this file is the reproducible baseline. Scope and test
 * exclusions live in `scope.json`, shared with the changed-module job.
 */

const repoRoot = resolve(import.meta.dirname, "../..");
const scope = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8"),
);

const excludedTests = new Map(Object.entries(scope.excludedTests));

const testFiles = execSync(
    'git ls-files -co --exclude-standard "*.test.mts" "*.test.ts"',
    {
        cwd: repoRoot,
        encoding: "utf8",
    },
)
    .trim()
    .split("\n")
    .filter((file) => file.length > 0 && !excludedTests.has(file))
    .sort();

/**
 * The audit's Stryker options: scope, coverage, timeouts and artefact paths.
 *
 * @type {import("@stryker-mutator/api/core").PartialStrykerOptions}
 */
export default {
    testRunner: "tap",
    tap: { testFiles },
    mutate: scope.mutate,
    coverageAnalysis: "perTest",
    reporters: ["json", "clear-text"],
    // Run 6 measured 12 on 16 cores; leave headroom for the host.
    concurrency: Math.max(1, cpus().length - 4),
    // Audit-comparability pins: a mutant timeout is
    // timeoutFactor * dry-run net time + timeoutMS, so changing either makes
    // two runs incomparable. Pin them per campaign.
    timeoutMS: 5000,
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
