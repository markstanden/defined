// tools/mutation/mutation-summary.mts — the summary command's effect adapter.
//
// The command's logic and tests live in runtime/lib/mutation-commands.mts; this
// file only binds the effects.
//
// Usage:
//   node tools/mutation/mutation-summary.mts <stryker.json> <lcov.info> <out-dir> [run.log]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { runSummary } from "../../runtime/lib/mutation-commands.mts";

if (import.meta.main) {
    process.exitCode = runSummary({
        argv: process.argv.slice(2),
        readFile: (path) => readFileSync(path, "utf8"),
        exists: (path) => existsSync(path),
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        writeFile: (path, content) => writeFileSync(path, content),
        log: (line) => console.log(line),
        error: (line) => console.error(line),
    });
}
