// tools/mutation/changed.mts — the changed-module mutation job.
//
// Separate from `defined verify` because the verify scratch has no `.git`: a
// changed-file list cannot be computed there. Run it on a pull request, after
// a fresh lcov and against the base revision:
//
//   node tools/mutation/changed.mts origin/main
//
// It mutates only the changed modules, reads the base revision's committed
// survivor ledger, and fails only on a survivor the base did not already
// carry. A moved survivor is unchanged (identity is file + mutator +
// replacement); a new survivor is the work list. No percentage, no gate score.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

import {
    changedModules,
    newSurvivors,
} from "../../runtime/lib/mutation-changed.mts";
import {
    parseSurvivorsCsv,
    summariseMutation,
    type MutationReport,
} from "../../runtime/lib/mutation-report.mts";

const USAGE = "usage: node tools/mutation/changed.mts <base-ref>";
const BASELINE = "tools/mutation/baseline-survivors.csv";
const ROOT = resolve(import.meta.dirname, "../..");

const base = process.argv[2];
if (base === undefined) {
    console.error(USAGE);
    process.exit(2);
}

const scope = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8"),
) as {
    mutate: string[];
    excludedTests: Record<string, string>;
};

const changedFiles = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`],
    { cwd: ROOT, encoding: "utf8" },
)
    .trim()
    .split("\n")
    .filter((file) => file.length > 0);

const modules = changedModules({
    changedFiles,
    mutate: scope.mutate,
});
if (modules.length === 0) {
    console.log("changedModules=0");
    process.exit(0);
}

let baselineCsv: string;
try {
    baselineCsv = execFileSync("git", ["show", `${base}:${BASELINE}`], {
        cwd: ROOT,
        encoding: "utf8",
    });
} catch {
    console.error(
        `no baseline at ${base}:${BASELINE} — run the full audit on the base branch and commit the survivor ledger`,
    );
    process.exit(2);
}

const lcovPath = join(ROOT, ".mutation-testing/lcov.info");
if (!existsSync(lcovPath)) {
    console.error(
        "missing .mutation-testing/lcov.info — run `npm --prefix tools/mutation run mutation:coverage` first",
    );
    process.exit(2);
}

const excludedTests = new Set(Object.keys(scope.excludedTests));
const testFiles = execFileSync(
    'git ls-files -co --exclude-standard "*.test.mts" "*.test.ts"',
    {
        cwd: ROOT,
        encoding: "utf8",
    },
)
    .trim()
    .split("\n")
    .filter((file) => file.length > 0 && !excludedTests.has(file))
    .sort();

// The changed job mirrors the full audit's pins; change them together so the
// two ledgers stay comparable.
const configPath = join(ROOT, ".mutation-testing/changed.config.json");
writeFileSync(
    configPath,
    `${JSON.stringify(
        {
            testRunner: "tap",
            tap: { testFiles },
            mutate: modules,
            coverageAnalysis: "perTest",
            reporters: ["json"],
            concurrency: Math.max(1, cpus().length - 4),
            timeoutMS: 5000,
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
        },
        null,
        4,
    )}\n`,
);

const run = spawnSync(
    join(ROOT, "tools/mutation/node_modules/.bin/stryker"),
    ["run", configPath],
    { cwd: ROOT, stdio: "inherit" },
);
if (run.status !== 0) {
    console.error(`mutation run failed with status ${run.status ?? "unknown"}`);
    process.exit(run.status ?? 1);
}

const report = JSON.parse(
    readFileSync(join(ROOT, ".mutation-testing/changed.json"), "utf8"),
) as MutationReport;
const summary = summariseMutation({
    report,
    lcov: readFileSync(lcovPath, "utf8"),
});
const added = newSurvivors({
    baseline: parseSurvivorsCsv(baselineCsv),
    current: parseSurvivorsCsv(summary.ledger),
    modules,
});

for (const survivor of added) {
    console.log(
        `new survivor: ${survivor.file}:${survivor.line} ${survivor.mutator} -> ${survivor.replacement}`,
    );
}
console.log(`changedModules=${modules.length} newSurvivors=${added.length}`);
process.exit(added.length === 0 ? 0 : 1);
