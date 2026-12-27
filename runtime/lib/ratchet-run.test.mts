// Tests for lib/ratchet-run.mts: the base config opened for a gate run.
// Run: node --test runtime/lib/ratchet-run.test.mts
//
// A real temporary git repository (no network) so the base revision is read
// the way CI reads it; `env: {}` keeps an ambient DEFINED_BASE_REF out.

import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeGitFixture, makeTempDir } from "../test-helpers.mts";
import { baseCommit } from "../core/base-session.mts";
import { loadConfig } from "./config.mts";
import { openRatchet } from "./ratchet-run.mts";

// The gate's read-only verify lends GIT_DIR/GIT_WORK_TREE/GIT_OPTIONAL_LOCKS
// to scratch children; this fixture suite removes them from the test process so
// its git commands target their own temporary repositories.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OPTIONAL_LOCKS"]) {
    delete process.env[key];
}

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
    await writeFile(join(fixture.dir, ".defined.json"), configText({ eslint: { disable: true } }));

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
    assert.deepEqual((await loadConfig({ repoRoot: fixture.dir })).coverage?.node?.minimums, {
        line: 60,
    });
});

test("openRatchet refuses a checkout with no base revision", async () => {
    // Arrange
    const dir = await makeTempDir("ratchet-run-");

    // Act & Assert
    await assert.rejects(() => openRatchet({ repoRoot: dir, env: {} }), /no base revision/u);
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

test("openRatchet notices working entries the base-commit ratchet ignored", async () => {
    // Arrange — the base pins the population; the branch adds an exclusion.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-ignored-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: {
                        command: "coverage",
                        source: ["src/**"],
                        exclude: ["gen/**"],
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
                    source: ["src/**"],
                    exclude: ["gen/**", "dist/**"],
                },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, [
            {
                kind: "config",
                file: ".defined.json",
                message:
                    "working .defined.json entries ignored by the base-commit ratchet until pushed (coverage) — commit and push them, or set DEFINED_BASE_REF=HEAD to ratchet against HEAD",
            },
        ]);
    } finally {
        await session.dispose();
    }
});

test("openRatchet names a base-tracked allow entry's ignored capabilities", async () => {
    // Arrange — the base tracks the adapter path; the branch widens its allow entry.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-allow-",
        originHead: true,
        files: {
            ".defined.json": configText({
                purity: {
                    effects: {
                        scope: ["lib/**"],
                        allow: { "lib/io.mts": ["fs"] },
                    },
                },
            }),
            "lib/io.mts": "export const read = () => 1;\n",
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            purity: {
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/io.mts": ["fs", "env"] },
                },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, [
            {
                kind: "config",
                file: ".defined.json",
                message:
                    'working .defined.json purity.effects.allow for base-tracked path "lib/io.mts" is ignored by the base-commit ratchet: the path keeps base capabilities (fs), not the working (fs, env); a base-tracked path inside the base scope keeps base capabilities, while a new adapter file path or a path outside the base scope takes the new capability on the branch',
            },
        ]);
    } finally {
        await session.dispose();
    }
});

test("openRatchet does not notice a purity change after a declared pure file moves", async () => {
    // Arrange — the base declares one pure file; the branch moves it and widens the selector.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-moved-pure-",
        originHead: true,
        files: {
            ".defined.json": configText({
                purity: { pureModules: ["runtime/lib/severities.mts"] },
            }),
            "runtime/lib/severities.mts": "export const rank = 1;\n",
        },
    });
    await rm(join(fixture.dir, "runtime/lib/severities.mts"));
    await mkdir(join(fixture.dir, "runtime/core"), { recursive: true });
    await writeFile(join(fixture.dir, "runtime/core/severities.mts"), "export const rank = 1;\n");
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            purity: { pureModules: ["runtime/core/**"] },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, []);
    } finally {
        await session.dispose();
    }
});

test("openRatchet does not notice working pureModules additions", async () => {
    // Arrange — the branch adds a pure selector after the base selector.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-pure-add-",
        originHead: true,
        files: {
            ".defined.json": configText({
                purity: { pureModules: ["lib/b.mts"] },
            }),
            "lib/b.mts": "export const b = 1;\n",
        },
    });
    await writeFile(join(fixture.dir, "lib/a.mts"), "export const a = 1;\n");
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            purity: { pureModules: ["lib/a.mts", "lib/b.mts"] },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, []);
    } finally {
        await session.dispose();
    }
});

test("openRatchet ignores a reordered allow capability list", async () => {
    // Arrange — the branch reorders the same base capability set.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-allow-order-",
        originHead: true,
        files: {
            ".defined.json": configText({
                purity: {
                    effects: {
                        scope: ["lib/**"],
                        allow: { "lib/x.mts": ["env", "fs"] },
                    },
                },
            }),
            "lib/x.mts": "export const x = 1;\n",
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            purity: {
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/x.mts": ["fs", "env"] },
                },
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, []);
    } finally {
        await session.dispose();
    }
});

test("openRatchet notices a removed node check the base-commit ratchet kept", async () => {
    // Arrange — the base declares two checks; the branch omits one.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-node-removed-",
        originHead: true,
        files: {
            ".defined.json": configText({
                node: {
                    packages: [
                        {
                            dir: "",
                            checks: [
                                { name: "lint", command: "eslint ." },
                                { name: "tests", command: "npm test" },
                            ],
                        },
                    ],
                },
            }),
        },
    });
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            node: {
                packages: [
                    {
                        dir: "",
                        checks: [{ name: "lint", command: "eslint ." }],
                    },
                ],
            },
        }),
    );

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, [
            {
                kind: "config",
                file: ".defined.json",
                message:
                    'working .defined.json removed node check "tests", ignored by the base-commit ratchet until pushed — commit and push the removal, or set DEFINED_BASE_REF=HEAD to ratchet against HEAD',
            },
        ]);
    } finally {
        await session.dispose();
    }
});

test("openRatchet uses the working HEAD as base when DEFINED_BASE_REF=HEAD", async () => {
    // Arrange — commit the working config on a feature branch; origin/HEAD
    // still points at the main base, while HEAD names the committed working config.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-head-base-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: {
                        command: "coverage",
                        source: ["src/**"],
                        exclude: ["gen/**"],
                    },
                },
            }),
        },
    });
    await fixture.git(["switch", "-c", "feature"]);
    await writeFile(
        join(fixture.dir, ".defined.json"),
        configText({
            coverage: {
                node: {
                    command: "coverage",
                    source: ["src/**"],
                    exclude: ["gen/**", "dist/**"],
                },
            },
        }),
    );
    await fixture.git(["add", "-A"]);
    await fixture.git(["commit", "-qm", "adds working config entry"]);

    // Act
    const session = await openRatchet({
        repoRoot: fixture.dir,
        env: { DEFINED_BASE_REF: "HEAD" },
    });
    try {
        // Assert
        assert.deepEqual(session.notices, []);
    } finally {
        await session.dispose();
    }
});

test("openRatchet skips ignored-config notices when the working config is malformed", async () => {
    // Arrange — steps report a malformed working config; the ratchet itself
    // still opens against the valid base.
    const fixture = await makeGitFixture({
        prefix: "ratchet-run-malformed-working-",
        originHead: true,
        files: {
            ".defined.json": configText({
                coverage: {
                    node: { command: "coverage", minimums: { line: 90 } },
                },
            }),
        },
    });
    await writeFile(join(fixture.dir, ".defined.json"), "{ not json");

    // Act
    const session = await openRatchet({ repoRoot: fixture.dir, env: {} });
    try {
        // Assert
        assert.deepEqual(session.notices, []);
    } finally {
        await session.dispose();
    }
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
