// Tests for lib/ratchet-run.mts: the base config opened for a gate run.
// Run: node --test runtime/lib/ratchet-run.test.mts
//
// A real temporary git repository (no network) so the base revision is read
// the way CI reads it; `env: {}` keeps an ambient DEFINED_BASE_REF out.

import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
    cleanupTempDirs,
    makeGitFixture,
    makeTempDir,
} from "../test-helpers.mts";
import { baseCommit } from "./base-session.mts";
import { loadConfig } from "./config.mts";
import { openRatchet } from "./ratchet-run.mts";

afterEach(cleanupTempDirs);

function configText(overrides: Record<string, unknown>): string {
    return `${JSON.stringify(overrides, null, 4)}\n`;
}

test("openRatchet registers the resolved base commit", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-commit-",
        originHead: true,
        files: { "a.txt": "a\n" },
    });

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.equal(baseCommit(), fixture.commit);
    } finally {
        await session.dispose();
    }
});

test("openRatchet clears the base commit on dispose", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-commit-reset-",
        originHead: true,
        files: { "a.txt": "a\n" },
    });
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });

    // Act
    await session.dispose();

    // Assert
    assert.equal(baseCommit(), null);
});

test("openRatchet enforces the base coverage floor over a lowered branch", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: {
                        command: "coverage",
                        minimums: { line: 90 },
                        fileMinimums: { line: 90 },
                    },
                },
            }),
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            coverage: {
                node: {
                    command: "coverage",
                    minimums: { line: 60 },
                    fileMinimums: { line: 85 },
                },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
        assert.deepEqual(effective.coverage?.node?.fileMinimums, { line: 90 });
    } finally {
        await session.dispose();
    }
});

test("openRatchet applies a coverage tightening from the branch", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: { command: "coverage", minimums: { line: 90 } },
                },
            }),
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            coverage: {
                node: { command: "coverage", minimums: { line: 95 } },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.deepEqual(effective.coverage?.node?.minimums, { line: 95 });
    } finally {
        await session.dispose();
    }
});

test("openRatchet ignores a raised complexity ceiling", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: {
            ".defined.json": configText({
                eslint: { complexityMax: 10 },
            }),
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({ eslint: { complexityMax: 20 } }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.equal(effective.eslint?.complexityMax, 10);
    } finally {
        await session.dispose();
    }
});

test("openRatchet keeps a step enabled when the branch disables it", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: { ".defined.json": configText({ seed: ["editorconfig"] }) },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({ eslint: { disable: true } }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.equal(effective.eslint?.disable, undefined);
    } finally {
        await session.dispose();
    }
});

test("openRatchet reports first adoption when the base declares no config", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: { "a.txt": "a\n" },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            coverage: {
                node: { command: "coverage", minimums: { line: 60 } },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.equal(session.notices.length, 1);
        assert.match(session.notices[0]!.message, /first adoption/u);
        assert.deepEqual(effective.coverage?.node?.minimums, { line: 60 });
    } finally {
        await session.dispose();
    }
});

test("openRatchet resets the effective config on dispose", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: { command: "coverage", minimums: { line: 90 } },
                },
            }),
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            coverage: {
                node: { command: "coverage", minimums: { line: 60 } },
            },
        }),
    );
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });

    // Act
    await session.dispose();

    // Assert
    assert.deepEqual(
        (await loadConfig({ repoRoot: fixture.dir })).coverage?.node?.minimums,
        { line: 60 },
    );
});

test("openRatchet refuses a checkout with no base revision", async () => {
    // Arrange
    const dir = await makeTempDir("ratchet-run-");

    // Act & Assert
    await assert.rejects(
        () => openRatchet({ repoRoot: dir, env: {} }),
        /no base revision/u,
    );
});

test("openRatchet names a malformed base config", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: { ".defined.json": "{ not json" },
    });

    // Act & Assert
    await assert.rejects(
        () => openRatchet({ repoRoot: fixture.dir, env: {} }),
        /base \.defined\.json: invalid JSON/u,
    );
});

test("openRatchet keeps the base config when the branch deletes the file", async () => {
    // Arrange
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: { command: "coverage", minimums: { line: 90 } },
                },
            }),
        },
    });
    await rm(join(fixture.dir, ".defined.json"));

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        const effective = await loadConfig({ repoRoot: fixture.dir });

        // Assert
        assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
    } finally {
        await session.dispose();
    }
});
