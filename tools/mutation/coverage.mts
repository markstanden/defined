// tools/mutation/coverage.mts — produce the audit's lcov copy from the repo's
// declared coverage command.
//
// The gate's `.defined.json` owns the coverage command and the fixed report
// path. Duplicating that command in the harness would let the audit's
// covered-survivor column drift from the gate's own run, so this script reads
// the config and executes it.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const LCOV = "coverage/lcov.info";
const COPY = ".mutation-testing/lcov.info";

const config = JSON.parse(
    readFileSync(join(ROOT, ".defined.json"), "utf8"),
) as { coverage?: { node?: { command?: string } } };
const command = config.coverage?.node?.command;
if (command === undefined) {
    console.error("no coverage.node.command in .defined.json");
    process.exit(2);
}

execFileSync("sh", ["-c", command], { cwd: ROOT, stdio: "inherit" });
mkdirSync(join(ROOT, ".mutation-testing"), { recursive: true });
copyFileSync(join(ROOT, LCOV), join(ROOT, COPY));
