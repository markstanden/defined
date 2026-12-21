// Tests for core/audit-scope.mts: git changed-file scope for `defined audit --diff`.
// Run: node --test runtime/core/audit-scope.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { CommandResult, run } from "../../lib/proc.mts";
import {
    collectDiffScope,
    markerScanFiles,
    parseNameStatus,
    parseUntrackedFiles,
} from "./audit-scope.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);

function result({
    status = 0,
    stdout = "",
    stderr = "",
}: {
    status?: number;
    stdout?: string;
    stderr?: string;
} = {}): CommandResult {
    return {
        status,
        stdout,
        stderr,
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

test("parseNameStatus_addedModifiedDeletedTypechange_returnsEntriesInOrder", () => {
    // Arrange
    const text =
        "A\0added.ts\0M\0modified.ts\0D\0deleted.ts\0T\0typechanged.ts\0";

    // Act & Assert
    assert.deepEqual(parseNameStatus({ text }), [
        { status: "A", path: "added.ts" },
        { status: "M", path: "modified.ts" },
        { status: "D", path: "deleted.ts" },
        { status: "T", path: "typechanged.ts" },
    ]);
});

test("parseNameStatus_emptyOutput_returnsEmpty", () => {
    // Act & Assert
    assert.deepEqual(parseNameStatus({ text: "" }), []);
});

test("parseNameStatus_emptyStatusOrPathTokens_areSkipped", () => {
    // Act & Assert
    assert.deepEqual(parseNameStatus({ text: "A\0\0\0path\0" }), []);
});

test("parseUntrackedFiles_nulSeparatedPaths_areReturnedInOrder", () => {
    // Arrange
    const text = "new.ts\0dir/other.ts\0";

    // Act & Assert
    assert.deepEqual(parseUntrackedFiles({ text }), [
        { status: "?", path: "new.ts" },
        { status: "?", path: "dir/other.ts" },
    ]);
});

test("parseUntrackedFiles_emptyOutput_returnsEmpty", () => {
    // Act & Assert
    assert.deepEqual(parseUntrackedFiles({ text: "" }), []);
});

test("collectDiffScope_runsDocumentedGitCommandsAndMergesUntrackedFiles", async () => {
    // Arrange
    const calls: string[] = [];
    const runner = (async ({
        cmd,
        args = [],
    }: {
        cmd: string;
        args?: string[];
    }) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        if (args[0] === "rev-parse") {
            return result({
                stdout: `${args[3] === "HEAD^{commit}" ? HEAD : BASE}\n`,
            });
        }
        if (args[0] === "merge-base") {
            return result({ stdout: `${MERGE_BASE}\n` });
        }
        if (args[0] === "--no-optional-locks") {
            return result({
                stdout: "A\0added.ts\0M\0modified.ts\0D\0deleted.ts\0T\0typechanged.ts\0",
            });
        }
        if (args[0] === "ls-files") {
            return result({ stdout: "untracked.ts\0" });
        }
        return result({ status: 1, stderr: "unexpected command" });
    }) as typeof run;

    // Act
    const scope = await collectDiffScope({
        repoRoot: "/repo",
        baseRef: "main",
        runner,
    });

    // Assert
    assert.deepEqual(scope, {
        base: BASE,
        mergeBase: MERGE_BASE,
        head: HEAD,
        entries: [
            { status: "A", path: "added.ts" },
            { status: "M", path: "modified.ts" },
            { status: "D", path: "deleted.ts" },
            { status: "T", path: "typechanged.ts" },
            { status: "?", path: "untracked.ts" },
        ],
    });
    assert.deepEqual(calls, [
        "git rev-parse --verify --quiet main^{commit}",
        "git rev-parse --verify --quiet HEAD^{commit}",
        `git merge-base ${BASE} HEAD`,
        `git --no-optional-locks diff --name-status -z --no-renames ${MERGE_BASE}`,
        "git ls-files -o --exclude-standard -z",
    ]);
});

test("collectDiffScope_emptyDiff_returnsNoEntries", async () => {
    // Arrange
    const runner = (async ({ args = [] }: { args?: string[] }) => {
        if (args[0] === "rev-parse") {
            return result({
                stdout: `${args[3] === "HEAD^{commit}" ? HEAD : BASE}\n`,
            });
        }
        if (args[0] === "merge-base") {
            return result({ stdout: `${MERGE_BASE}\n` });
        }
        return result();
    }) as typeof run;

    // Act & Assert
    assert.deepEqual(
        await collectDiffScope({ repoRoot: "/repo", baseRef: "main", runner }),
        { base: BASE, mergeBase: MERGE_BASE, head: HEAD, entries: [] },
    );
});

test("collectDiffScope_gitFailure_throwsWithTheCommandInTheMessage", async () => {
    // Arrange
    const runner = (async ({ args = [] }: { args?: string[] }) => {
        if (args[0] === "rev-parse") {
            return result({
                stdout: `${args[3] === "HEAD^{commit}" ? HEAD : BASE}\n`,
            });
        }
        if (args[0] === "merge-base") {
            return result({ status: 1, stderr: "fatal: no merge base" });
        }
        return result();
    }) as typeof run;
    const expectedMessage = `git merge-base ${BASE} HEAD failed (exit 1): fatal: no merge base`;

    // Act
    const thrown = await collectDiffScope({
        repoRoot: "/repo",
        baseRef: "main",
        runner,
    }).then(
        () => new Error("expected collectDiffScope to reject"),
        (error: Error) => error,
    );

    // Assert
    assert.equal(thrown.message, expectedMessage);
});

test("markerScanFiles_listsAddedModifiedTypechangedUntrackedAndSkipsDeleted", () => {
    // Arrange
    const entries = [
        { status: "A", path: "added.ts" },
        { status: "M", path: "modified.ts" },
        { status: "D", path: "deleted.ts" },
        { status: "T", path: "typechanged.ts" },
        { status: "?", path: "untracked.ts" },
    ];

    // Act & Assert
    assert.deepEqual(markerScanFiles({ entries }), [
        "added.ts",
        "modified.ts",
        "typechanged.ts",
        "untracked.ts",
    ]);
});
