// Tests for core/ctx.mts: pure scan-file path resolution.
// Run: node --test runtime/core/ctx.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveScanPath, type ScanPathOperations } from "./ctx.mts";

function scanOps(
    overrides: Partial<ScanPathOperations> = {},
): ScanPathOperations {
    return {
        resolve: (startDir, file) => `${startDir}/${file}`,
        relative: () => "tests/a.test.ts",
        isAbsolute: () => false,
        sep: "/",
        exists: () => true,
        isDirectory: () => false,
        ...overrides,
    };
}

test("resolveScanPath resolves a repo-relative file", () => {
    // Act & Assert
    assert.deepEqual(
        resolveScanPath({
            repoRoot: "/repo",
            startDir: "/repo",
            file: "tests/a.test.ts",
            ops: scanOps(),
        }),
        { path: "tests/a.test.ts", directory: false },
    );
});

test("resolveScanPath resolves a repo-relative directory", () => {
    // Act & Assert
    assert.deepEqual(
        resolveScanPath({
            repoRoot: "/repo",
            startDir: "/repo",
            file: "lib/adapters",
            ops: scanOps({
                relative: () => "lib/adapters",
                isDirectory: () => true,
            }),
        }),
        { path: "lib/adapters", directory: true },
    );
});

test("resolveScanPath resolves the repository root as dot", () => {
    // Act & Assert
    assert.deepEqual(
        resolveScanPath({
            repoRoot: "/repo",
            startDir: "/repo",
            file: ".",
            ops: scanOps({
                relative: () => "",
                isDirectory: () => true,
            }),
        }),
        { path: ".", directory: true },
    );
});

test("resolveScanPath normalises Windows separators", () => {
    // Act & Assert
    assert.deepEqual(
        resolveScanPath({
            repoRoot: "/repo",
            startDir: "/repo",
            file: "lib\\adapters",
            ops: scanOps({
                sep: "\\",
                relative: () => "lib\\adapters",
                isDirectory: () => true,
            }),
        }),
        { path: "lib/adapters", directory: true },
    );
});

test("resolveScanPath rejects a Windows parent escape", () => {
    // Act & Assert
    assert.throws(
        () =>
            resolveScanPath({
                repoRoot: "/repo",
                startDir: "/repo",
                file: "..\\outside.test.ts",
                ops: scanOps({
                    sep: "\\",
                    relative: () => "..\\outside.test.ts",
                }),
            }),
        {
            message:
                "--files: no such file in the repository: ..\\outside.test.ts",
        },
    );
});

test("resolveScanPath rejects a missing file", () => {
    // Act & Assert
    assert.throws(
        () =>
            resolveScanPath({
                repoRoot: "/repo",
                startDir: "/repo",
                file: "missing.test.ts",
                ops: scanOps({ exists: () => false }),
            }),
        { message: "--files: no such file: missing.test.ts" },
    );
});

test("resolveScanPath rejects a path outside the repository", () => {
    // Act & Assert
    assert.throws(
        () =>
            resolveScanPath({
                repoRoot: "/repo",
                startDir: "/repo",
                file: "../outside.test.ts",
                ops: scanOps({ relative: () => "../outside.test.ts" }),
            }),
        {
            message:
                "--files: no such file in the repository: ../outside.test.ts",
        },
    );
});

test("resolveScanPath rejects an absolute path from a different root", () => {
    // Act & Assert
    assert.throws(
        () =>
            resolveScanPath({
                repoRoot: "/repo",
                startDir: "/repo",
                file: "/elsewhere/a.test.ts",
                ops: scanOps({
                    relative: () => "/elsewhere/a.test.ts",
                    isAbsolute: () => true,
                }),
            }),
        {
            message:
                "--files: no such file in the repository: /elsewhere/a.test.ts",
        },
    );
});
