// tools/mutation/mutation-summary.mts — the audit's summary command.
//
// Reads a Stryker JSON report and a fresh lcov report, writes the per-module
// table and the survivor/no-coverage ledger, and prints the console summary.
// The pure parsing and rendering live in runtime/lib/mutation-report.mts.
//
// Usage:
//   node tools/mutation/mutation-summary.mts <stryker.json> <lcov.info> <out-dir> [run.log]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
    parseDryRunNetMs,
    summariseMutation,
    type MutationReport,
} from "../../runtime/lib/mutation-report.mts";

const USAGE =
    "usage: node mutation-summary.mts <stryker.json> <lcov.info> <out-dir> [run.log]";

const [reportPath, lcovPath, outDir, logPath] = process.argv.slice(2);
if (
    reportPath === undefined ||
    lcovPath === undefined ||
    outDir === undefined
) {
    console.error(USAGE);
    process.exit(2);
}

const report = JSON.parse(readFileSync(reportPath, "utf8")) as MutationReport;
const lcov = readFileSync(lcovPath, "utf8");
const dryRunNetMs =
    logPath !== undefined && existsSync(logPath)
        ? parseDryRunNetMs(readFileSync(logPath, "utf8"))
        : null;

const summary = summariseMutation({ report, lcov, dryRunNetMs });

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "module-summary.md"), summary.markdown);
writeFileSync(join(outDir, "survivors.csv"), summary.ledger);

for (const line of summary.console) {
    console.log(line);
}
