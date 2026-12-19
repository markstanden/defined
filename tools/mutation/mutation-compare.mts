// tools/mutation/mutation-compare.mts — the compare command's effect adapter.
//
// The command's logic and tests live in runtime/core/mutation-commands.mts; this
// file only binds the effects.
//
// Usage:
//   node tools/mutation/mutation-compare.mts <before.json|before.csv> <after.json|after.csv> [out-dir]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCompare } from "../../runtime/core/mutation-commands.mts";

if (import.meta.main) {
    process.exitCode = runCompare({
        argv: process.argv.slice(2),
        paths: { join },
        readFile: (path) => readFileSync(path, "utf8"),
        exists: (path) => existsSync(path),
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        writeFile: (path, content) => writeFileSync(path, content),
        log: (line) => console.log(line),
        error: (line) => console.error(line),
    });
}
