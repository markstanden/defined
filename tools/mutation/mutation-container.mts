#!/usr/bin/env node
// tools/mutation/mutation-container.mts — effect adapter for run-container.sh.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

import {
    DEFAULT_MUTATION_CONTAINER,
    DEFAULT_MUTATION_IMAGE,
    MUTATION_AUDIT_TMP,
    runMutationContainerCli,
    type MutationCommandRunner,
} from "../../runtime/core/mutation-container.mts";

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

function currentUserId(): number {
    return typeof process.getuid === "function" ? process.getuid() : -1;
}

function currentGroupId(): number {
    return typeof process.getgid === "function" ? process.getgid() : -1;
}

function run(): number {
    const hostTmp = process.env.MUTATION_AUDIT_HOST_TMP;
    if (hostTmp === undefined) {
        process.stderr.write(
            "MUTATION_AUDIT_HOST_TMP is required; run through tools/mutation/run-container.sh\n",
        );
        return 1;
    }
    return runMutationContainerCli({
        root: ROOT,
        args: process.argv.slice(2),
        image: process.env.MUTATION_IMAGE ?? DEFAULT_MUTATION_IMAGE,
        name: process.env.MUTATION_CONTAINER ?? DEFAULT_MUTATION_CONTAINER,
        hostTmp,
        auditTmp: MUTATION_AUDIT_TMP,
        concurrency: process.env.MUTATION_CONCURRENCY,
        uid: currentUserId(),
        gid: currentGroupId(),
        runner,
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        stdout: { write: (chunk) => process.stdout.write(chunk) },
        stderr: { write: (chunk) => process.stderr.write(chunk) },
    });
}

if (import.meta.main) {
    process.exitCode = run();
}
