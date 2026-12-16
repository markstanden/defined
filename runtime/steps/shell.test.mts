// Tests for steps/shell.mts: shfmt + shellcheck over tracked shell scripts.
// The runner is injected, so no host binaries are needed here.
// Run: node --test runtime/steps/shell.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    filterShellScripts,
    parseShellcheck,
    parseShfmtFiles,
    runShellStep,
    SHELLCHECK_DEFAULT_FLOOR,
    splitShellcheckChunks,
} from "./shell.mts";
import { baseCtx, fakeRunner } from "../test-helpers.mts";

test("filterShellScripts keeps only *.sh anywhere in the path", () => {
    // Act & Assert
    assert.deepEqual(
        filterShellScripts({
            files: ["a.sh", "deep/nested/b.sh", "c.bash", "d", "e.sh.txt"],
        }),
        ["a.sh", "deep/nested/b.sh"],
    );
});

test("runShellStep skips cleanly when no shell scripts are tracked", async () => {
    // Arrange
    const { runner } = fakeRunner({});

    // Act
    const result = await runShellStep({
        ctx: baseCtx,
        trackedFiles: ["readme.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
});

test("check mode fails when shfmt lists an unformatted file", async () => {
    // Arrange
    const { runner } = fakeRunner({
        shfmt: { status: 0, stdout: "broken.sh\n" },
        shellcheck: { status: 0 },
    });

    // Act
    const result = await runShellStep({
        ctx: baseCtx,
        trackedFiles: ["broken.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.ok((result.notice ?? "").includes("shfmt"));
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "broken.sh",
            message: "not shfmt-formatted (run shfmt -w)",
        },
    ]);
});

test("a nonzero shfmt exit is an execution error, not a finding", async () => {
    // Arrange
    const { runner } = fakeRunner({
        shfmt: { status: 2, stderr: "cannot parse broken.sh" },
    });

    // Act
    const result = await runShellStep({
        ctx: baseCtx,
        trackedFiles: ["broken.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /shfmt failed/u);
});

test("parseShfmtFiles ignores blank lines", () => {
    // Act & Assert
    assert.deepEqual(parseShfmtFiles({ stdout: "a.sh\n\nb.sh\n" }), [
        {
            kind: "finding",
            file: "a.sh",
            message: "not shfmt-formatted (run shfmt -w)",
        },
        {
            kind: "finding",
            file: "b.sh",
            message: "not shfmt-formatted (run shfmt -w)",
        },
    ]);
});

test("parseShellcheck reads gcc format", () => {
    // Act & Assert
    assert.deepEqual(
        parseShellcheck({ text: "a.sh:2:5: warning: quote it [SC2086]\n" }),
        [
            {
                kind: "finding",
                file: "a.sh",
                line: 2,
                column: 5,
                rule: "SC2086",
                message: "quote it",
            },
        ],
    );
});

test("fix mode runs shfmt -w only, never the check (repair-only, #65)", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({});

    // Act
    const result = await runShellStep({
        ctx: { ...baseCtx, mode: "fix" },
        trackedFiles: ["fixable.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair mutation only: one shfmt -w. No shfmt -l and no shellcheck — those
    // run once in the authoritative no-fix pass (#65).
    assert.deepEqual(calls, [["shfmt", "-w", "fixable.sh"]]);
});

test("shellcheck violations at or above the floor fail the step", async () => {
    // Arrange
    const { runner } = fakeRunner({
        shfmt: { status: 0 },
        shellcheck: {
            status: 1,
            stdout: "bad.sh:1:1: error: note [SC1234]\n",
        },
    });

    // Act
    const result = await runShellStep({
        ctx: baseCtx,
        trackedFiles: ["bad.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.ok((result.notice ?? "").includes("shellcheck"));
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "bad.sh",
            line: 1,
            column: 1,
            rule: "SC1234",
            message: "note",
        },
    ]);
});

test("the default shellcheck floor is style, passed to shellcheck as -S", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({});

    // Act
    await runShellStep({ ctx: baseCtx, trackedFiles: ["ok.sh"], runner });

    // Assert
    const floorArg = calls.find((c) => c[0] === "shellcheck")?.[
        calls.find((c) => c[0] === "shellcheck")!.indexOf("-S") + 1
    ];
    assert.equal(SHELLCHECK_DEFAULT_FLOOR, "style");
    assert.equal(floorArg, "style");
});

test("a raised project floor reaches shellcheck as -S", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({ shellcheck: { status: 0 } });

    // Act
    const result = await runShellStep({
        ctx: baseCtx,
        trackedFiles: ["ok.sh"],
        runner,
        floor: "warning",
    });

    // Assert
    assert.equal(result.status, "pass");
    const args = calls.find((c) => c[0] === "shellcheck")!;
    assert.equal(args[args.indexOf("-S") + 1], "warning");
});

test("splitShellcheckChunks keeps contiguous order across the requested chunks", () => {
    // Act
    const chunks = splitShellcheckChunks({
        scripts: ["a.sh", "b.sh", "c.sh", "d.sh", "e.sh"],
        chunks: 2,
    });

    // Assert
    assert.deepEqual(chunks, [
        ["a.sh", "b.sh", "c.sh"],
        ["d.sh", "e.sh"],
    ]);
});

test("splitShellcheckChunks caps the chunk count at the script count", () => {
    // Act
    const chunks = splitShellcheckChunks({
        scripts: ["a.sh", "b.sh"],
        chunks: 8,
    });

    // Assert
    assert.deepEqual(chunks, [["a.sh"], ["b.sh"]]);
});

test("splitShellcheckChunks clamps a non-positive chunk count to one chunk", () => {
    // Act
    const chunks = splitShellcheckChunks({
        scripts: ["a.sh", "b.sh", "c.sh"],
        chunks: 0,
    });

    // Assert
    assert.deepEqual(chunks, [["a.sh", "b.sh", "c.sh"]]);
});

test("splitShellcheckChunks returns no chunks for no scripts", () => {
    // Act
    const chunks = splitShellcheckChunks({ scripts: [], chunks: 4 });

    // Assert
    assert.deepEqual(chunks, []);
});

test("shellcheck runs in parallel chunks and merges findings in file-list order", async () => {
    // Arrange — each chunk reports its files in reverse so only a merge in
    // script order produces the baseline ordering.
    const calls: string[][] = [];
    const runner = (async ({ cmd, args }: { cmd: string; args: string[] }) => {
        calls.push([cmd, ...args]);
        if (cmd === "shfmt") {
            return {
                status: 0,
                stdout: "",
                stderr: "",
                signal: null,
                timedOut: false,
                cancelled: false,
                truncated: false,
            };
        }
        const files = args.slice(5);
        return {
            status: 1,
            stdout: files.includes("c.sh")
                ? `extra.sh:1:1: warning: outside [SC1234]\n${files
                      .slice()
                      .reverse()
                      .map((file) => `${file}:1:1: warning: issue [SC1234]\n`)
                      .join("")}`
                : files
                      .slice()
                      .reverse()
                      .map((file) => `${file}:1:1: warning: issue [SC1234]\n`)
                      .join(""),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runShellStep({
        ctx: { ...baseCtx, concurrency: 2 },
        trackedFiles: ["a.sh", "b.sh", "c.sh", "d.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        calls
            .filter((call) => call[0] === "shellcheck")
            .map((call) => call.slice(6)),
        [
            ["a.sh", "b.sh"],
            ["c.sh", "d.sh"],
        ],
    );
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["a.sh", "b.sh", "c.sh", "d.sh", "extra.sh"],
    );
    assert.equal(
        result.notice,
        "shell: 5 shellcheck finding(s) at or above 'style'",
    );
});

test("a failing shellcheck chunk with no parsable findings fails without diagnostics", async () => {
    // Arrange
    const { runner } = fakeRunner({
        shfmt: { status: 0 },
        shellcheck: { status: 1, stdout: "boom\n" },
    });

    // Act
    const result = await runShellStep({
        ctx: { ...baseCtx, concurrency: 2 },
        trackedFiles: ["a.sh", "b.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        "shell: shellcheck violations at or above 'style'",
    );
    assert.equal(result.errors, undefined);
});
