// tools/mutation/coverage.mts — the coverage command's effect adapter.
//
// The command's logic and tests live in runtime/core/mutation-commands.mts; this
// file only binds the effects. It produces the audit's lcov copy from the
// repo's declared coverage command, so the audit's covered-survivor column can
// never drift from the gate's own run.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { runCoverage } from "../../runtime/core/mutation-commands.mts";

const ROOT = resolve(import.meta.dirname, "../..");

if (import.meta.main) {
    process.exitCode = runCoverage({
        root: ROOT,
        paths: { join },
        readFile: (path) => readFileSync(path, "utf8"),
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        copyFile: (from, to) => copyFileSync(from, to),
        // A fixed shell path, not PATH: the command is repo config, so the only
        // untrusted link would be whichever `sh` the PATH named.
        runCommand: (command, cwd) => {
            execFileSync("/bin/sh", ["-c", command], {
                cwd,
                stdio: "inherit",
            });
        },
        error: (line) => console.error(line),
    });
}
