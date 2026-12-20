// tools/mutation/stryker.config.mts — the whole-repo audit's Stryker config.
//
// The config's shape, its tests and the test-list selection live in
// runtime/core/mutation-commands.mts; this file only binds the checkout.
//
// Run from the repository root (the npm scripts do this) so the relative globs
// and report paths resolve as written. `tools/mutation/` is an isolated tool
// package: it is not product code, not gate config and not part of any repo
// package's dependency graph.
//
// The audit is on demand and audit-only: `.defined.json` carries no mutation
// entry, and no score enters the gate. `stryker-trial.conf.json` is the scoped
// control-arm config; this file is the reproducible baseline. Scope and test
// exclusions live in `scope.json`, shared with the changed-module job.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
    auditConfig,
    selectTestFiles,
    type MutationScope,
} from "../../runtime/core/mutation-commands.mts";
import { parseMutationConcurrency } from "../../runtime/core/mutation-concurrency.mts";

const repoRoot = resolve(import.meta.dirname, "../..");
const scope = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8"),
) as MutationScope;
const parsedConcurrency = parseMutationConcurrency(
    process.env.MUTATION_CONCURRENCY,
);
if (parsedConcurrency.kind === "error") {
    throw new Error(parsedConcurrency.message);
}

export default auditConfig({
    scope,
    testFiles: selectTestFiles({
        // A fixed git path, not PATH: the audit must run the git the host trusts.
        listFiles: () =>
            execFileSync(
                "/usr/bin/git",
                [
                    "ls-files",
                    "-co",
                    "--exclude-standard",
                    "*.test.mts",
                    "*.test.ts",
                ],
                { cwd: repoRoot, encoding: "utf8" },
            ),
        excluded: new Set(Object.keys(scope.excludedTests)),
    }),
    concurrency: parsedConcurrency.concurrency,
});
