// tools/mutation/mutation-baseline.mts — the baseline command's effect adapter.
//
// The command's logic and tests live in runtime/core/mutation-commands.mts;
// this file only binds the effects.
//
// Usage:
//   node tools/mutation/mutation-baseline.mts <stryker.json> <lcov.info> <out.md> [run.log]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runBaseline } from "../../runtime/core/mutation-commands.mts";

if (import.meta.main) {
    process.exitCode = runBaseline({
        argv: process.argv.slice(2),
        paths: { join },
        readFile: (path) => readFileSync(path, "utf8"),
        exists: (path) => existsSync(path),
        mkdir: () => undefined,
        writeFile: (path, content) => writeFileSync(path, content),
        log: (line) => console.log(line),
        error: (line) => console.error(line),
    });
}
