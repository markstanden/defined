// tools/mutation/changed.mts — the changed-module mutation job's effect adapter.
//
// The job's logic and tests live in runtime/core/mutation-commands.mts; this file
// only binds git, the filesystem and Stryker.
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
import { join, resolve } from "node:path";

import {
    runChanged,
    type MutationScope,
} from "../../runtime/core/mutation-commands.mts";
import { parseMutationConcurrency } from "../../runtime/core/mutation-concurrency.mts";

const ROOT = resolve(import.meta.dirname, "../..");

if (import.meta.main) {
    const parsedConcurrency = parseMutationConcurrency(
        process.env.MUTATION_CONCURRENCY,
    );
    if (parsedConcurrency.kind === "error") {
        console.error(parsedConcurrency.message);
        process.exitCode = 2;
    } else {
        process.exitCode = runChanged({
            root: ROOT,
            paths: { join },
            scope: JSON.parse(
                readFileSync(
                    resolve(import.meta.dirname, "scope.json"),
                    "utf8",
                ),
            ) as MutationScope,
            argv: process.argv.slice(2),
            concurrency: parsedConcurrency.concurrency,
            // A fixed git path, not PATH: the job must run the git the host trusts.
            git: (args) =>
                execFileSync("/usr/bin/git", args, {
                    cwd: ROOT,
                    encoding: "utf8",
                }),
            readFile: (path) => readFileSync(path, "utf8"),
            writeFile: (path, content) => writeFileSync(path, content),
            exists: (path) => existsSync(path),
            runStryker: (configPath) =>
                spawnSync(
                    join(ROOT, "tools/mutation/node_modules/.bin/stryker"),
                    ["run", configPath],
                    { cwd: ROOT, stdio: "inherit" },
                ).status ?? 1,
            log: (line) => console.log(line),
            error: (line) => console.error(line),
        });
    }
}
