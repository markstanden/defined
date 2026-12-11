// tools/mutation/mutation-compare.mts — diff two mutation audits' ledgers.
//
// Usage:
//   node tools/mutation/mutation-compare.mts <before.csv> <after.csv> [out-dir]
//
// The audit is comparable only when the inputs are pinned (timeouts, test set,
// coverage) and survivor identity ignores line and column, so a refactor that
// moves a live mutant is neutral rather than scored as a fix. The pure parsing
// and rendering live in runtime/lib/mutation-report.mts.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
    compareReport,
    compareSurvivors,
    parseSurvivorsCsv,
} from "../../runtime/lib/mutation-report.mts";

const USAGE =
    "usage: node mutation-compare.mts <before-survivors.csv> <after-survivors.csv> [out-dir]";

const [beforePath, afterPath, outDir] = process.argv.slice(2);
if (beforePath === undefined || afterPath === undefined) {
    console.error(USAGE);
    process.exit(2);
}

const before = parseSurvivorsCsv(readFileSync(beforePath, "utf8"));
const after = parseSurvivorsCsv(readFileSync(afterPath, "utf8"));
const report = compareReport(compareSurvivors(before, after));

for (const line of report.console) {
    console.log(line);
}
if (outDir !== undefined) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "compare.md"), report.markdown);
}
