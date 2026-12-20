#!/usr/bin/env node
// tools/mutation/mutation-audit.mts — effect adapter for run-audit.sh.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

import {
    runMutationAuditCli,
    type MutationCommandRunner,
} from "../../runtime/core/mutation-audit.mts";

const ROOT = resolve(import.meta.dirname, "../..");

const runner: MutationCommandRunner = (command, args, options = {}) => {
    const result = spawnSync(command, [...args], {
        cwd: options.cwd,
        env: options.env,
        stdio: options.stream === true ? "inherit" : undefined,
        encoding: "utf8",
    });
    return {
        status: result.status ?? 1,
        stdout: typeof result.stdout === "string" ? result.stdout : "",
        stderr:
            typeof result.stderr === "string"
                ? result.stderr
                : (result.error?.message ?? ""),
    };
};

if (import.meta.main) {
    process.exitCode = runMutationAuditCli({
        root: ROOT,
        args: process.argv.slice(2),
        env: process.env,
        runner,
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        stdout: { write: (chunk) => process.stdout.write(chunk) },
        stderr: { write: (chunk) => process.stderr.write(chunk) },
    });
}
