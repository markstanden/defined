// tools/mutation/mutation-compare.mts — the compare command's effect adapter.
//
// The command's logic and tests live in runtime/lib/mutation-commands.mts; this
// file only binds the effects.
//
// Usage:
//   node tools/mutation/mutation-compare.mts <before.json|before.csv> <after.json|after.csv> [out-dir]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { runCompare } from "../../runtime/lib/mutation-commands.mts";

if (import.meta.main) {
    process.exitCode = runCompare({
        argv: process.argv.slice(2),
        readFile: (path) => readFileSync(path, "utf8"),
        exists: (path) => existsSync(path),
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        writeFile: (path, content) => writeFileSync(path, content),
        log: (line) => console.log(line),
        error: (line) => console.error(line),
    });
}
