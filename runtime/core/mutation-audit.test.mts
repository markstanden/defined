// Tests for runtime/core/mutation-audit.mts: full audit step order,
// fail-fast propagation and argument handling.
// Run: node --test runtime/core/mutation-audit.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    runMutationAuditCli,
    type MutationAuditEnvironment,
    type MutationCommandOptions,
    type MutationCommandResult,
    type MutationCommandRunner,
} from "./mutation-audit.mts";

interface RecordedCall {
    readonly command: string;
    readonly args: readonly string[];
    readonly options?: MutationCommandOptions;
}

function fakeEnvironment({
    args = [] as readonly string[],
    failOn,
}: {
    args?: readonly string[];
    failOn?: string;
} = {}): {
    environment: MutationAuditEnvironment;
    calls: RecordedCall[];
    stdout: string[];
    stderr: string[];
    mkdirs: string[];
} {
    const calls: RecordedCall[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];
    const mkdirs: string[] = [];
    const runner: MutationCommandRunner = (
        command,
        commandArgs,
        options,
    ): MutationCommandResult => {
        calls.push({ command, args: commandArgs, options });
        const line = `${command} ${commandArgs.join(" ")}`;
        return {
            status: failOn !== undefined && line.startsWith(failOn) ? 9 : 0,
            stdout: "",
            stderr: "",
        };
    };
    return {
        calls,
        stdout,
        stderr,
        mkdirs,
        environment: {
            root: "/repo",
            args,
            env: { PATH: "/usr/bin" },
            runner,
            mkdir: (path) => mkdirs.push(path),
            stdout: { write: (chunk) => stdout.push(chunk) },
            stderr: { write: (chunk) => stderr.push(chunk) },
        },
    };
}

for (const arg of ["--help", "-h"]) {
    test(`runMutationAuditCli ${arg} prints usage without running steps`, () => {
        // Arrange
        const fake = fakeEnvironment({ args: [arg] });

        // Act
        const status = runMutationAuditCli(fake.environment);

        // Assert
        assert.equal(status, 0);
        assert.equal(fake.calls.length, 0);
        assert.equal(
            fake.stdout.join(""),
            "usage: tools/mutation/run-audit.sh [--force|-f] [--help|-h]\n",
        );
    });
}

test("runMutationAuditCli unknown argument returns two without running steps", () => {
    // Arrange
    const fake = fakeEnvironment({ args: ["--wat"] });

    // Act
    const status = runMutationAuditCli(fake.environment);

    // Assert
    assert.equal(status, 2);
    assert.equal(fake.calls.length, 0);
    assert.match(fake.stderr.join(""), /^unknown argument: --wat\n/u);
    assert.match(
        fake.stderr.join(""),
        /usage: tools\/mutation\/run-audit\.sh/u,
    );
});

test("runMutationAuditCli default run executes coverage, audit, summary and baseline", () => {
    // Arrange
    const fake = fakeEnvironment();

    // Act
    const status = runMutationAuditCli(fake.environment);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(fake.mkdirs, ["/repo/.mutation-testing"]);
    assert.deepEqual(
        fake.calls.map((call) => ({
            command: call.command,
            args: call.args,
            cwd: call.options?.cwd,
            env: call.options?.env,
            stream: call.options?.stream,
        })),
        [
            {
                command: "npm",
                args: [
                    "--prefix",
                    "tools/mutation",
                    "run",
                    "mutation:coverage",
                ],
                cwd: "/repo",
                env: { PATH: "/usr/bin" },
                stream: true,
            },
            {
                command: "bash",
                args: [
                    "-o",
                    "pipefail",
                    "-c",
                    "npm --prefix tools/mutation run mutation 2>&1 | tee .mutation-testing/run.log",
                ],
                cwd: "/repo",
                env: { PATH: "/usr/bin" },
                stream: true,
            },
            {
                command: "npm",
                args: ["--prefix", "tools/mutation", "run", "mutation:summary"],
                cwd: "/repo",
                env: { PATH: "/usr/bin" },
                stream: true,
            },
            {
                command: "npm",
                args: [
                    "--prefix",
                    "tools/mutation",
                    "run",
                    "mutation:baseline",
                ],
                cwd: "/repo",
                env: { PATH: "/usr/bin" },
                stream: true,
            },
        ],
    );
});

test("runMutationAuditCli force run forwards force to the Stryker step", () => {
    // Arrange
    const fake = fakeEnvironment({ args: ["--force"] });

    // Act
    const status = runMutationAuditCli(fake.environment);

    // Assert
    assert.equal(status, 0);
    assert.deepEqual(fake.calls[1]?.args, [
        "-o",
        "pipefail",
        "-c",
        "npm --prefix tools/mutation run mutation -- --force 2>&1 | tee .mutation-testing/run.log",
    ]);
});

test("runMutationAuditCli short force run forwards force to the Stryker step", () => {
    // Arrange
    const fake = fakeEnvironment({ args: ["-f"] });

    // Act
    const status = runMutationAuditCli(fake.environment);

    // Assert
    assert.equal(status, 0);
    assert.match(
        String(fake.calls[1]?.args[3]),
        /mutation -- --force 2>&1 \| tee \.mutation-testing\/run\.log/u,
    );
});

test("runMutationAuditCli failing step returns its status and stops later steps", () => {
    // Arrange
    const fake = fakeEnvironment({
        failOn: "npm --prefix tools/mutation run mutation:coverage",
    });

    // Act
    const status = runMutationAuditCli(fake.environment);

    // Assert
    assert.equal(status, 9);
    assert.equal(fake.calls.length, 1);
    assert.equal(
        fake.stderr.join(""),
        "mutation audit step failed: coverage (status 9)\n",
    );
});
