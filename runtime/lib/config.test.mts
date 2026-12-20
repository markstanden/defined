// Tests for lib/config.mts: .defined.json reader and typed configuration.
// Run: node --test runtime/lib/config.test.mts

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { afterEach, test } from "node:test";

import { loadConfig, loadWorkingConfig } from "./config.mts";
import { SEED_TOKENS } from "../core/config-parse.mts";
import { escapeRegex } from "../core/regex-escape.mts";
import {
    applyBaseConfig,
    applyBaseFiles,
    resetBaseConfig,
    resetBaseFiles,
} from "../core/base-session.mts";
import { cleanupTempDirs, makeTempDir, TEST_SHA } from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(resetBaseConfig);
afterEach(resetBaseFiles);

async function writeConfig(dir: string, content: string): Promise<void> {
    await writeFile(`${dir}/.defined.json`, content);
}

/** Load a config declaring one `seed` allowlist, from a fresh temp repo. */
async function loadSeed(
    seed: unknown,
): Promise<Awaited<ReturnType<typeof loadConfig>>> {
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ seed }));
    return loadConfig({ repoRoot: dir });
}

async function assertLoadRejects({
    dir,
    config,
    re,
    message,
}: {
    dir: string;
    config: Record<string, unknown>;
    re: RegExp;
    message?: string;
}): Promise<void> {
    await writeConfig(dir, JSON.stringify(config));
    await assert.rejects(() => loadConfig({ repoRoot: dir }), re, message);
}

const SHA = TEST_SHA;

test("loadConfig returns empty config when file is absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.version, "");
    assert.equal(config.coverage, undefined);
    assert.equal(config.seed, undefined);
});

test("loadConfig parses version-only config", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ version: SHA }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.version, SHA);
    assert.equal(config.coverage, undefined);
});

test("loadConfig parses full config with coverage minimums", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm run test:coverage",
                minimums: { line: 80, branch: 70, function: 90 },
            },
            dotnet: {
                command: "dotnet test --collect:XPlat",
                minimums: { line: 85 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.version, SHA);
    assert.equal(config.coverage?.node?.command, "npm run test:coverage");
    assert.equal(config.coverage?.node?.minimums?.line, 80);
    assert.equal(config.coverage?.node?.minimums?.branch, 70);
    assert.equal(config.coverage?.node?.minimums?.function, 90);
    assert.equal(
        config.coverage?.dotnet?.command,
        "dotnet test --collect:XPlat",
    );
    assert.equal(config.coverage?.dotnet?.minimums?.line, 85);
    assert.equal(config.coverage?.dotnet?.minimums?.branch, undefined);
});

test("loadConfig parses coverage entry without minimums", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: { command: "npm run test:coverage" },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.coverage?.node?.command, "npm run test:coverage");
    assert.equal(config.coverage?.node?.minimums, undefined);
    assert.equal(config.coverage?.node?.fileMinimums, undefined);
});

test("loadConfig parses per-file coverage minimums", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm run test:coverage",
                fileMinimums: { line: 90, branch: 90 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.coverage?.node?.fileMinimums?.line, 90);
    assert.equal(config.coverage?.node?.fileMinimums?.branch, 90);
});

test("loadConfig rejects an unknown per-file minimum metric", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm t",
                fileMinimums: { statements: 90 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /unknown minimum metric "statements" in "coverage\.node\.fileMinimums"/u,
    );
});

test("loadConfig parses adapter coverage minimums", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm run test:coverage",
                adapterMinimums: { line: 80, branch: 85 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.coverage?.node?.adapterMinimums, {
        line: 80,
        branch: 85,
    });
});

test("loadConfig rejects adapter minimums without a line floor", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm t",
                adapterMinimums: { branch: 80 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /coverage\.node\.adapterMinimums.*must state a line floor/u,
    );
});

test("loadConfig rejects a per-file floor below the house 80", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm t",
                fileMinimums: { line: 79 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /coverage\.node\.fileMinimums\.line.*at least 80/u,
    );
});

test("loadConfig rejects an adapter floor below the house 80", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm t",
                adapterMinimums: { line: 79 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /coverage\.node\.adapterMinimums\.line.*at least 80/u,
    );
});

test("loadConfig rejects adapter minimums on the .NET entry", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            dotnet: {
                command: "dotnet test",
                adapterMinimums: { line: 80 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /unknown coverage\.dotnet key "adapterMinimums"/u,
    );
});

test("loadConfig rejects invalid JSON", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, "{ not valid json }");

    // Act & Assert
    await assert.rejects(() => loadConfig({ repoRoot: dir }), /invalid JSON/u);
});

test("loadConfig rejects non-object root", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify("just a string"));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /must be a JSON object/u,
    );
});

test("loadConfig rejects array root", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify([1, 2, 3]));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /must be a JSON object/u,
    );
});

// Why use assertion-in-loop here: the loop covers one table of version shapes,
// and each row's label is the assertion message, so a failure names the case.
test("loadConfig rejects invalid version values", async () => {
    // Arrange
    const BAD_VERSIONS = [
        { label: "too short", config: { version: "abc123" } },
        {
            label: "non-hex",
            config: { version: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" },
        },
        {
            label: "uppercase",
            config: { version: "A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5F6A1B2" },
        },
        { label: "non-string", config: { version: 1234567 } },
        { label: "empty string", config: { version: "" } },
        { label: "null", config: { version: null } },
        { label: "latest", config: { version: "latest" } },
    ] as const;

    for (const { label, config } of BAD_VERSIONS) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config,
            re: /"version" must be a 7–40 character hex SHA/u,
            message: `rejects ${label}`,
        });
    }
});

test("loadConfig parses the flat node checks form", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        node: {
            install: "npm ci",
            checks: [
                { name: "lint", command: "eslint ." },
                {
                    name: "test",
                    command: "vitest run",
                    fix: "vitest run --update",
                },
            ],
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.node?.packages.length, 1);
    const pkg = config.node!.packages[0]!;
    assert.equal(pkg.dir, undefined);
    assert.equal(pkg.install, "npm ci");
    assert.deepEqual(pkg.checks, [
        { name: "lint", command: "eslint .", fix: undefined },
        { name: "test", command: "vitest run", fix: "vitest run --update" },
    ]);
});

test("loadConfig parses a multi-package node config and normalises dirs", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        node: {
            packages: [
                {
                    dir: "packages/a/",
                    install: false,
                    checks: [{ name: "a", command: "eslint ." }],
                },
                {
                    dir: ".",
                    checks: [{ name: "root", command: "tsc --noEmit" }],
                },
            ],
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.node?.packages[0]?.dir, "packages/a");
    assert.equal(config.node?.packages[0]?.install, false);
    assert.equal(config.node?.packages[1]?.dir, "");
});

test("loadConfig treats a node key without checks as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ node: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.node, undefined);
});

test("loadConfig parses a coverage.satisfies relationship", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            node: { checks: [{ name: "test", command: "vitest run" }] },
            coverage: {
                node: {
                    command: "vitest run --coverage",
                    satisfies: { package: "", check: "test" },
                },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.coverage?.node?.satisfies, {
        package: "",
        check: "test",
    });
});

test("loadConfig defaults satisfies.package to the repo root", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            coverage: {
                node: { command: "c", satisfies: { check: "test" } },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.coverage?.node?.satisfies, {
        package: "",
        check: "test",
    });
});

// Why use assertion-in-loop here: the loop covers one table of malformed
// relationships, and the case is the assertion message.
test("loadConfig rejects a malformed satisfies relationship", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const bad: unknown[] = ["test", { check: "" }, { package: 1 }, {}];
    for (const satisfies of bad) {
        await writeConfig(
            dir,
            JSON.stringify({ coverage: { node: { command: "c", satisfies } } }),
        );

        // Act & Assert
        await assert.rejects(
            () => loadConfig({ repoRoot: dir }),
            /satisfies/u,
            `rejects ${JSON.stringify(satisfies)}`,
        );
    }
});

test("loadConfig treats a node key without checks as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ node: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.node, undefined);
});

test("loadConfig rejects malformed node configs", async () => {
    // Arrange
    const cases: Array<{ config: unknown; re: RegExp }> = [
        { config: { node: "lint" }, re: /"node" must be an object/u },
        {
            config: { node: { packages: [] } },
            re: /"node\.packages" must be a non-empty array/u,
        },
        {
            config: { node: { packages: [], checks: [] } },
            re: /cannot set both "packages" and "checks"/u,
        },
        {
            config: { node: { checks: [] } },
            re: /"node\.checks" must be a non-empty array/u,
        },
        {
            config: { node: { checks: [{ name: "", command: "x" }] } },
            re: /"node\.checks\[0\]\.name" must be a non-empty string/u,
        },
        {
            config: { node: { checks: [{ name: "x", command: " " }] } },
            re: /"node\.checks\[0\]\.command" must be a non-empty string/u,
        },
        {
            config: { node: { checks: [{ name: "x", command: "y", fix: 1 }] } },
            re: /"node\.checks\[0\]\.fix" must be a non-empty string/u,
        },
        {
            config: {
                node: { install: 7, checks: [{ name: "x", command: "y" }] },
            },
            re: /"node\.install" must be a non-empty string or false/u,
        },
        {
            config: {
                node: { typo: true, checks: [{ name: "x", command: "y" }] },
            },
            re: /unknown node key "typo"/u,
        },
    ];
    for (const { config, re } of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: config as Record<string, unknown>,
            re,
        });
    }
});

test("loadConfig accepts a config with no version and keeps coverage", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        coverage: {
            node: { command: "npm run test:coverage" },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.version, "");
    assert.equal(config.coverage?.node?.command, "npm run test:coverage");
});

test("loadConfig rejects coverage with unknown ecosystem", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: { rust: { command: "cargo tarpaulin" } },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /unknown coverage ecosystem "rust"/u,
    );
});

test("loadConfig rejects coverage command that is not non-empty", async () => {
    for (const command of [undefined, "  "]) {
        // Arrange
        const coverage = command === undefined ? {} : { command };

        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { version: SHA, coverage: { node: coverage } },
            re: /"coverage.node.command" must be a non-empty string/u,
        });
    }
});

test("loadConfig rejects minimum outside 0–100", async () => {
    // Arrange — the loop walks the out-of-range values.
    for (const line of [101, -5]) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: {
                version: SHA,
                coverage: { node: { command: "npm t", minimums: { line } } },
            },
            re: /must be an integer 0–100/u,
        });
    }
});

test("loadConfig rejects a fractional minimum", async () => {
    // Arrange — the loop walks the fractional values.
    for (const line of [90.5, 0.07]) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: {
                version: SHA,
                coverage: { node: { command: "npm t", minimums: { line } } },
            },
            re: /must be an integer 0–100/u,
        });
    }
});

test("loadConfig rejects unknown minimum metric", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: { node: { command: "npm t", minimums: { statements: 80 } } },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /unknown minimum metric "statements"/u,
    );
});

test("loadConfig parses naming rules with an optional fix", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        naming: { command: "check-names.sh", fix: "fix-names.sh" },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.naming?.command, "check-names.sh");
    assert.equal(config.naming?.fix, "fix-names.sh");
});

test("loadConfig treats a naming key without rules as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ naming: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.naming, undefined);
});

test("loadConfig rejects malformed naming configs", async () => {
    // Arrange
    const cases: Array<{ config: unknown; re: RegExp }> = [
        { config: { naming: "check" }, re: /"naming" must be an object/u },
        {
            config: { naming: { command: " " } },
            re: /"naming\.command" must be a non-empty string/u,
        },
        {
            config: { naming: { command: "check", fix: 7 } },
            re: /"naming\.fix" must be a non-empty string/u,
        },
        {
            config: { naming: { fix: "fix-names.sh" } },
            re: /"naming\.fix" requires "naming\.command"/u,
        },
        {
            config: { naming: { command: "check", typo: true } },
            re: /unknown naming key "typo"/u,
        },
    ];
    for (const { config, re } of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: config as Record<string, unknown>,
            re,
        });
    }
});

test("loadConfig parses tofu.dirs and normalises each entry", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            tofu: { dirs: ["./infrastructure", "modules/net/"] },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.tofu?.dirs, ["infrastructure", "modules/net"]);
});

test("loadConfig treats a tofu key without dirs as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ tofu: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.tofu, undefined);
});

test("loadConfig rejects malformed tofu configs", async () => {
    // Arrange
    const cases: Array<{ config: unknown; re: RegExp }> = [
        { config: { tofu: "infra" }, re: /"tofu" must be an object/u },
        {
            config: { tofu: { dirs: [] } },
            re: /"tofu\.dirs" must be a non-empty array/u,
        },
        {
            config: { tofu: { dirs: [" "] } },
            re: /"tofu\.dirs\[0\]" must be a non-empty string/u,
        },
        {
            config: { tofu: { dirs: ["../outside"] } },
            re: /"tofu\.dirs\[0\]" must be a repo-relative directory/u,
        },
        {
            config: { tofu: { dirs: ["/abs"] } },
            re: /"tofu\.dirs\[0\]" must be a repo-relative directory/u,
        },
        {
            config: { tofu: { dirs: ["infra"], typo: true } },
            re: /unknown tofu key "typo"/u,
        },
    ];
    for (const { config, re } of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: config as Record<string, unknown>,
            re,
        });
    }
});

// Why use assertion-in-loop here: the loop covers the two boundary values of
// one contract, and the message names the minimum under test.
test("loadConfig accepts minimum at the boundary of 0 and 100", async () => {
    for (const line of [0, 100]) {
        // Arrange
        const dir = await makeTempDir("quality-config-");
        await writeConfig(
            dir,
            JSON.stringify({
                version: SHA,
                coverage: { node: { command: "npm t", minimums: { line } } },
            }),
        );

        // Act
        const config = await loadConfig({ repoRoot: dir });

        // Assert
        assert.equal(
            config.coverage?.node?.minimums?.line,
            line,
            `line minimum ${line}`,
        );
    }
});

test("loadConfig parses the eslint disable flag", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ eslint: { disable: true } }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.eslint?.disable, true);
});

test("loadConfig treats an empty eslint key as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ eslint: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.eslint, undefined);
});

test("loadConfig rejects an unknown eslint key or non-boolean disable", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { eslint: { rules: {} } },
        re: /unknown eslint key "rules"/,
    });

    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { eslint: { disable: "yes" } },
        re: /"eslint\.disable" must be a boolean/,
    });
});

test("loadConfig parses the typecheck disable flag", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ typecheck: { disable: true } }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.typecheck?.disable, true);
});

test("loadConfig treats an empty typecheck key as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ typecheck: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.typecheck, undefined);
});

test("loadConfig rejects an unknown typecheck key or non-boolean disable", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { typecheck: { max: 1 } },
        re: /unknown typecheck key "max"/,
    });

    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { typecheck: { disable: "yes" } },
        re: /"typecheck\.disable" must be a boolean/,
    });
});

// Why use assertion-in-loop here: the loop covers one override's accepted
// values, and the message names the value.
test("loadConfig parses the eslint complexityMax override", async () => {
    for (const complexityMax of [10, 1, false] as const) {
        // Arrange
        const dir = await makeTempDir("quality-config-");
        await writeConfig(dir, JSON.stringify({ eslint: { complexityMax } }));

        // Act
        const config = await loadConfig({ repoRoot: dir });

        // Assert
        assert.equal(
            config.eslint?.complexityMax,
            complexityMax,
            `complexityMax ${String(complexityMax)}`,
        );
    }
});

test("loadConfig rejects a malformed eslint complexityMax", async () => {
    // Arrange — the loop walks the malformed values.
    for (const complexityMax of [0, -3, 2.5, "12", true]) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { eslint: { complexityMax } },
            re: /"eslint\.complexityMax" must be a positive integer or false/u,
        });
    }
});

// Why use assertion-in-loop here: the loop covers one override's accepted
// values, and the message names the value.
test("loadConfig parses the eslint cognitiveComplexityMax override", async () => {
    for (const cognitiveComplexityMax of [10, 1, false] as const) {
        // Arrange
        const dir = await makeTempDir("quality-config-");
        await writeConfig(
            dir,
            JSON.stringify({ eslint: { cognitiveComplexityMax } }),
        );

        // Act
        const config = await loadConfig({ repoRoot: dir });

        // Assert
        assert.equal(
            config.eslint?.cognitiveComplexityMax,
            cognitiveComplexityMax,
            `cognitiveComplexityMax ${String(cognitiveComplexityMax)}`,
        );
    }
});

test("loadConfig rejects a malformed eslint cognitiveComplexityMax", async () => {
    // Arrange — the loop walks the malformed values.
    for (const cognitiveComplexityMax of [0, -3, 2.5, "12", true]) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { eslint: { cognitiveComplexityMax } },
            re: /"eslint\.cognitiveComplexityMax" must be a positive integer or false/u,
        });
    }
});

// Why use assertion-in-loop here: the loop covers one flag's two values, and
// the message names the value.
test("loadConfig parses the eslint recommended override", async () => {
    for (const recommended of [true, false] as const) {
        // Arrange
        const dir = await makeTempDir("quality-config-");
        await writeConfig(dir, JSON.stringify({ eslint: { recommended } }));

        // Act
        const config = await loadConfig({ repoRoot: dir });

        // Assert
        assert.equal(
            config.eslint?.recommended,
            recommended,
            `recommended ${String(recommended)}`,
        );
    }
});

test("loadConfig rejects a non-boolean eslint recommended", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { eslint: { recommended: "off" } },
        re: /"eslint\.recommended" must be a boolean/u,
    });
});

test("loadConfig parses the seed allowlist", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({ seed: ["dotnetProps", "workflow"] }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.seed, ["dotnetProps", "workflow"]);
});

test("loadConfig accepts every seed token", async () => {
    // Arrange
    const configs: Awaited<ReturnType<typeof loadConfig>>[] = [];

    // Act
    for (const token of SEED_TOKENS) {
        configs.push(await loadSeed([token]));
    }

    // Assert
    assert.deepEqual(
        configs.map((config) => config.seed?.[0]),
        [...SEED_TOKENS],
    );
});

test("loadConfig treats an absent seed as nothing opted in", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ eslint: { disable: true } }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.seed, undefined);
});

test("loadConfig dedupes repeated seed entries", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({ seed: ["workflow", "editorconfig", "workflow"] }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.seed, ["workflow", "editorconfig"]);
});

test("loadConfig rejects an empty seed list", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { seed: [] },
        re: /"seed" must be a non-empty array/u,
    });
});

test("loadConfig rejects a seed that is not an array", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { seed: "workflow" },
        re: /"seed" must be a non-empty array/u,
    });
});

// Why use assertion-in-loop here: the loop walks one vocabulary's malformed
// values, and the message names the case.
test("loadConfig rejects an unknown or mis-cased seed token", async () => {
    // Arrange
    const bad: unknown[] = [["workflows"], ["Editorconfig"], [42]];
    for (const seed of bad) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { seed },
            re: /"seed\[0\]" must be one of editorconfig, gitattributes, eslintConfig, dotnetProps, tsconfig, agentsBlock, workflow/u,
            message: `rejects ${JSON.stringify(seed)}`,
        });
    }
});

test("loadConfig allows dotnet.disable beside seed dotnetProps", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            dotnet: { disable: true },
            seed: ["dotnetProps"],
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.dotnet?.disable, true);
    assert.deepEqual(config.seed, ["dotnetProps"]);
});

test("loadConfig rejects the retired workflow key", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { workflow: { disable: true } },
        re: /retired — remove the key to install nothing, or add "workflow" to "seed"/u,
    });
});

test("loadConfig parses the dotnet disable flag", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ dotnet: { disable: true } }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.dotnet?.disable, true);
});

test("loadConfig treats an empty dotnet key as absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ dotnet: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.dotnet, undefined);
});

test("loadConfig rejects an unknown dotnet key or non-boolean disable", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { dotnet: { framework: "net10.0" } },
        re: /unknown dotnet key "framework"/,
    });

    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { dotnet: { disable: "yes" } },
        re: /"dotnet\.disable" must be a boolean/,
    });
});

test("loadConfig rejects dotnet.disable combined with coverage.dotnet", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: {
            coverage: { dotnet: { command: "dotnet test" } },
            dotnet: { disable: true },
        },
        re: /"dotnet\.disable" cannot be combined with "coverage\.dotnet"/u,
    });
});

const PURITY_JS_TS =
    "a repo-relative JS/TS file (.js, .mjs, .cjs, .jsx, .ts, .mts, .cts, .tsx)";

test("loadConfig parses a purity policy with every list", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const purity = {
        pureModules: ["lib/system-status.mts", "lib/derive/**/*.ts"],
        commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
        queries: [{ file: "lib/receipts.mts", name: "readReceipt" }],
    };
    await writeConfig(dir, JSON.stringify({ purity }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity, purity);
});

test("loadConfig parses each purity list on its own", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: { queries: [{ file: "q.ts", name: "read" }] },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.purity?.pureModules, undefined);
    assert.equal(config.purity?.commands, undefined);
    assert.deepEqual(config.purity, {
        queries: [{ file: "q.ts", name: "read" }],
    });
});

test("loadConfig treats an empty purity object as opted out", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ purity: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.purity, undefined);
});

test("loadConfig normalises a leading ./ on purity selectors and target files", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                pureModules: ["./lib/a.ts"],
                commands: [{ file: "./lib/b.ts", name: "save" }],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.pureModules, ["lib/a.ts"]);
    assert.deepEqual(config.purity?.commands, [
        { file: "lib/b.ts", name: "save" },
    ]);
});

test("loadConfig dedupes repeated purity targets and selectors", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                pureModules: ["lib/a.ts", "lib/a.ts"],
                commands: [
                    { file: "lib/b.ts", name: "save" },
                    { file: "lib/b.ts", name: "save" },
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.pureModules, ["lib/a.ts"]);
    assert.deepEqual(config.purity?.commands, [
        { file: "lib/b.ts", name: "save" },
    ]);
});

test("loadConfig rejects unknown purity keys and non-object purity", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { purity: [] },
        re: /"purity" must be an object/u,
    });

    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { purity: { modules: ["lib/a.ts"] } },
        re: /unknown purity key "modules"/u,
    });
});

test("loadConfig rejects empty or non-array purity lists", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { purity: { pureModules: [] } },
        re: /"purity\.pureModules" must be a non-empty array/u,
    });

    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { purity: { commands: "lib/b.ts" } },
        re: /"purity\.commands" must be a non-empty array/u,
    });
});

test("loadConfig rejects absolute, escaping and unsupported purity selectors", async () => {
    // Arrange
    for (const [selector] of [
        ["/lib/a.ts", "absolute"],
        ["../a.ts", "parent escape"],
        ["lib/../../a.ts", "nested escape"],
        ["lib\\a.ts", "backslash"],
        ["lib/", "trailing slash"],
        ["lib//a.ts", "empty segment"],
    ] as const) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { pureModules: [selector] } },
            re: /"purity\.pureModules\[0\]" must be a repo-relative path or glob/u,
        });
    }
    for (const selector of ["", "   "]) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { pureModules: [selector] } },
            re: /"purity\.pureModules\[0\]" must be a non-empty string/u,
        });
    }
});

test("loadConfig rejects malformed purity targets", async () => {
    // Arrange
    const cases: Array<[unknown, RegExp]> = [
        ["lib/b.ts", /"purity\.commands\[0\]" must be an object/u],
        [
            { file: "lib/b.ts", name: "save", role: "command" },
            /unknown purity\.commands\[0\] key "role"/u,
        ],
        [
            { file: "", name: "save" },
            /"purity\.commands\[0\]\.file" must be a non-empty string/u,
        ],
        [
            { file: "/lib/b.ts", name: "save" },
            new RegExp(
                `"purity\\.commands\\[0\\]\\.file" must be ${escapeRegex(PURITY_JS_TS)}`,
                "u",
            ),
        ],
        [
            { file: "lib/../b.ts", name: "save" },
            new RegExp(
                `"purity\\.commands\\[0\\]\\.file" must be ${escapeRegex(PURITY_JS_TS)}`,
                "u",
            ),
        ],
        [
            { file: "lib/b.py", name: "save" },
            new RegExp(
                `"purity\\.commands\\[0\\]\\.file" must be ${escapeRegex(PURITY_JS_TS)}`,
                "u",
            ),
        ],
        [
            { file: "lib/b.ts", name: "not a name" },
            /"purity\.commands\[0\]\.name" must be a JS identifier/u,
        ],
        [
            { file: "lib/b.ts", name: 42 },
            /"purity\.commands\[0\]\.name" must be a JS identifier/u,
        ],
    ];
    for (const [entry, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { commands: [entry] } },
            re,
        });
    }
});

test("loadConfig rejects one symbol declared as both a command and a query", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: {
            purity: {
                commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
                queries: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
            },
        },
        re: /"saveReceipt" in "lib\/receipts\.mts" is declared as both a command and a query/u,
    });
});

test("loadConfig parses an effect policy with its frontier and adapters", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const effects = {
        scope: ["./lib/**"],
        allow: {
            "lib/proc.mts": ["subprocess", "timer"],
            "lib/lock.mts": ["clock", "fs"],
        },
    };
    await writeConfig(dir, JSON.stringify({ purity: { effects } }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.effects, {
        scope: ["lib/**"],
        allow: {
            "lib/proc.mts": ["subprocess", "timer"],
            "lib/lock.mts": ["clock", "fs"],
        },
    });
    assert.deepEqual(config.purity?.pureModules, undefined);
});

test("loadConfig dedupes repeated effect capabilities and keeps declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/a.mts": ["clock", "timer", "clock"] },
                },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.effects?.allow, {
        "lib/a.mts": ["clock", "timer"],
    });
});

test("loadConfig rejects malformed effect policies", async () => {
    // Arrange
    const cases: Array<[unknown, RegExp]> = [
        [[], /"purity\.effects" must be an object/u],
        [
            { scope: ["lib/**"] },
            /"purity\.effects\.allow" must be a non-empty object/u,
        ],
        [{ allow: {} }, /"purity\.effects\.scope" must be a non-empty array/u],
        [
            { scope: [], allow: { "lib/a.ts": ["clock"] } },
            /"purity\.effects\.scope" must be a non-empty array/u,
        ],
        [
            { scope: "lib/**", allow: { "lib/a.ts": ["clock"] } },
            /"purity\.effects\.scope" must be a non-empty array/u,
        ],
        [
            { scope: [""], allow: { "lib/a.ts": ["clock"] } },
            /"purity\.effects\.scope\[0\]" must be a non-empty string/u,
        ],
        [
            { scope: ["/lib/**"], allow: { "lib/a.ts": ["clock"] } },
            /"purity\.effects\.scope\[0\]" must be a repo-relative path or glob/u,
        ],
        [
            { scope: ["lib/**"], allow: { "lib/a.ts": [] } },
            /"purity\.effects\.allow\["lib\/a\.ts"\]" must be a non-empty array/u,
        ],
        [
            { scope: ["lib/**"], allow: { "lib/a.ts": "clock" } },
            /"purity\.effects\.allow\["lib\/a\.ts"\]" must be a non-empty array/u,
        ],
        [
            { scope: ["lib/**"], allow: { "lib/a.py": ["clock"] } },
            /"purity\.effects\.allow\["lib\/a\.py"\]" must be a repo-relative JS\/TS file/u,
        ],
        [
            { scope: ["lib/**"], allow: { "lib/a.ts": ["clock"] }, files: [] },
            /unknown purity\.effects key "files"/u,
        ],
    ];
    for (const [effects, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { effects } },
            re,
        });
    }
});

test("loadConfig rejects an unknown effect capability and names the vocabulary", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: {
            purity: {
                effects: { scope: ["lib/**"], allow: { "lib/a.ts": ["time"] } },
            },
        },
        re: /unknown effect "time" for "lib\/a\.ts" — expected one of clock, timer, random, console, env, process, fetch, fs, subprocess, network/u,
    });
});

test("loadConfig parses import boundaries in declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                boundaries: [
                    { from: ["./lib/**"], deny: ["runtime/**", "cli/**"] },
                    { from: ["runtime/lib/**"], deny: ["runtime/steps/**"] },
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.boundaries, [
        { from: ["lib/**"], deny: ["runtime/**", "cli/**"] },
        { from: ["runtime/lib/**"], deny: ["runtime/steps/**"] },
    ]);
});

test("loadConfig parses an import allow boundary in declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                boundaries: [
                    { from: ["lib/**"], allow: ["./lib/core/**"] },
                    { from: ["runtime/**"], allow: ["runtime/lib/**"] },
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.boundaries, [
        { from: ["lib/**"], allow: ["lib/core/**"] },
        { from: ["runtime/**"], allow: ["runtime/lib/**"] },
    ]);
});

test("loadConfig rejects malformed import boundaries", async () => {
    // Arrange
    const cases: Array<[unknown, RegExp]> = [
        [{}, /"purity\.boundaries" must be a non-empty array/u],
        [[], /"purity\.boundaries" must be a non-empty array/u],
        [["lib/**"], /"purity\.boundaries\[0\]" must be an object/u],
        [
            [{ from: ["lib/**"] }],
            /"purity\.boundaries\[0\]" must declare exactly one of "deny" or "allow"/u,
        ],
        [
            [{ from: ["lib/**"], deny: ["cli/**"], allow: ["cli/**"] }],
            /"purity\.boundaries\[0\]" must declare exactly one of "deny" or "allow"/u,
        ],
        [
            [{ deny: ["cli/**"] }],
            /"purity\.boundaries\[0\]\.from" must be a non-empty array/u,
        ],
        [
            [{ from: [], deny: ["cli/**"] }],
            /"purity\.boundaries\[0\]\.from" must be a non-empty array/u,
        ],
        [
            [{ from: ["lib/**"], deny: ["cli/**"], why: "x" }],
            /unknown purity\.boundaries\[0\] key "why"/u,
        ],
        [
            [{ from: ["/lib/**"], deny: ["cli/**"] }],
            /"purity\.boundaries\[0\]\.from\[0\]" must be a repo-relative path or glob/u,
        ],
        [
            [{ from: ["lib/**"], deny: [""] }],
            /"purity\.boundaries\[0\]\.deny\[0\]" must be a non-empty string/u,
        ],
        [
            [{ from: ["lib/**"], allow: [""] }],
            /"purity\.boundaries\[0\]\.allow\[0\]" must be a non-empty string/u,
        ],
    ];
    for (const [boundaries, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { boundaries } },
            re,
        });
    }
});

test("loadConfig parses ranked layers in declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            purity: {
                layers: [
                    { rank: 1, selectors: ["./app/**"] },
                    { rank: 0, selectors: ["lib/**", "shared/**"] },
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.purity?.layers, [
        { rank: 1, selectors: ["app/**"] },
        { rank: 0, selectors: ["lib/**", "shared/**"] },
    ]);
});

test("loadConfig rejects malformed ranked layers", async () => {
    // Arrange
    const cases: Array<[unknown, RegExp]> = [
        [{}, /"purity\.layers" must be a non-empty array/u],
        [[], /"purity\.layers" must be a non-empty array/u],
        [["lib/**"], /"purity\.layers\[0\]" must be an object/u],
        [
            [{ selectors: ["lib/**"] }],
            /"purity\.layers\[0\]\.rank" must be a non-negative integer/u,
        ],
        [
            [{ rank: -1, selectors: ["lib/**"] }],
            /"purity\.layers\[0\]\.rank" must be a non-negative integer/u,
        ],
        [
            [{ rank: 1.5, selectors: ["lib/**"] }],
            /"purity\.layers\[0\]\.rank" must be a non-negative integer/u,
        ],
        [
            [{ rank: "0", selectors: ["lib/**"] }],
            /"purity\.layers\[0\]\.rank" must be a non-negative integer/u,
        ],
        [
            [{ rank: 0 }],
            /"purity\.layers\[0\]\.selectors" must be a non-empty array/u,
        ],
        [
            [{ rank: 0, selectors: [] }],
            /"purity\.layers\[0\]\.selectors" must be a non-empty array/u,
        ],
        [
            [{ rank: 0, selectors: [""] }],
            /"purity\.layers\[0\]\.selectors\[0\]" must be a non-empty string/u,
        ],
        [
            [{ rank: 0, selectors: ["/lib/**"] }],
            /"purity\.layers\[0\]\.selectors\[0\]" must be a repo-relative path or glob/u,
        ],
        [
            [{ rank: 0, selectors: ["lib/**"], name: "core" }],
            /unknown purity\.layers\[0\] key "name"/u,
        ],
        [
            [
                { rank: 0, selectors: ["lib/**"] },
                { rank: 0, selectors: ["app/**"] },
            ],
            /"purity\.layers" must declare each rank once/u,
        ],
    ];
    for (const [layers, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { purity: { layers } },
            re,
        });
    }
});

test("loadConfig parses dotnet.workspaces in declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            dotnet: {
                workspaces: ["tests/App.Tests/App.Tests.csproj", "./App.sln"],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.dotnet?.workspaces, [
        "tests/App.Tests/App.Tests.csproj",
        "App.sln",
    ]);
});

test("loadConfig dedupes repeated dotnet.workspaces entries", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({ dotnet: { workspaces: ["app.sln", "app.sln"] } }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.dotnet?.workspaces, ["app.sln"]);
});

test("loadConfig rejects malformed dotnet.workspaces entries", async () => {
    // Arrange
    const cases: [unknown, RegExp][] = [
        [[], /"dotnet\.workspaces" must be a non-empty array/u],
        [
            ["../escape.sln"],
            /"dotnet\.workspaces\[0\]" must be a repo-relative/u,
        ],
        [
            ["/abs/app.sln"],
            /"dotnet\.workspaces\[0\]" must be a repo-relative/u,
        ],
        [["src/app.txt"], /"dotnet\.workspaces\[0\]" must be a repo-relative/u],
        [
            ["src/*.csproj"],
            /"dotnet\.workspaces\[0\]" must be a repo-relative/u,
        ],
        [[42], /"dotnet\.workspaces\[0\]" must be a non-empty string/u],
        ["app.sln", /"dotnet\.workspaces" must be a non-empty array/u],
    ];
    for (const [workspaces, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { dotnet: { workspaces } },
            re,
        });
    }
});

test("loadConfig rejects dotnet.workspaces combined with dotnet.disable", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: { dotnet: { disable: true, workspaces: ["app.sln"] } },
        re: /"dotnet\.disable" cannot be combined with "dotnet\.workspaces"/u,
    });
});

test("loadConfig parses dotnet.testProjects in declared order and dedupes", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            dotnet: {
                testProjects: [
                    "tests/Unit/Unit.csproj",
                    "./tests/Api/Api.csproj",
                    "tests/Unit/Unit.csproj",
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.dotnet?.testProjects, [
        "tests/Unit/Unit.csproj",
        "tests/Api/Api.csproj",
    ]);
});

test("loadConfig rejects malformed dotnet.testProjects entries", async () => {
    // Arrange
    const cases: [unknown, RegExp][] = [
        [[], /"dotnet\.testProjects" must be a non-empty array/u],
        [
            ["../escape.csproj"],
            /"dotnet\.testProjects\[0\]" must be a repo-relative \*\.csproj path/u,
        ],
        [
            ["/abs/app.csproj"],
            /"dotnet\.testProjects\[0\]" must be a repo-relative \*\.csproj path/u,
        ],
        [
            ["src/app.txt"],
            /"dotnet\.testProjects\[0\]" must be a repo-relative \*\.csproj path/u,
        ],
        [
            ["src/*.csproj"],
            /"dotnet\.testProjects\[0\]" must be a repo-relative \*\.csproj path/u,
        ],
        [
            ["app.sln"],
            /"dotnet\.testProjects\[0\]" must be a repo-relative \*\.csproj path/u,
        ],
        [[42], /"dotnet\.testProjects\[0\]" must be a non-empty string/u],
        ["app.csproj", /"dotnet\.testProjects" must be a non-empty array/u],
    ];
    for (const [testProjects, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { dotnet: { testProjects } },
            re,
        });
    }
});

test("loadConfig rejects dotnet.testProjects combined with dotnet.disable", async () => {
    // Act & Assert
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: {
            dotnet: { disable: true, testProjects: ["tests/Unit/Unit.csproj"] },
        },
        re: /"dotnet\.disable" cannot be combined with "dotnet\.testProjects"/u,
    });
});

test("loadConfig parses scope.include and normalises a trailing slash", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            scope: {
                include: ["./src/App/**", "tests/App.Tests/"],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.scope?.include, [
        "src/App/**",
        "tests/App.Tests/**",
    ]);
});

test("loadConfig treats an empty scope key as the whole git scope", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ scope: {} }));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.scope, undefined);
});

test("loadConfig rejects a malformed scope declaration", async () => {
    // Arrange
    const cases: [Record<string, unknown>, RegExp][] = [
        [{ include: [] }, /"scope\.include" must be a non-empty array/u],
        [{ include: "src/**" }, /"scope\.include" must be a non-empty array/u],
        [
            { include: ["../escape"] },
            /"scope\.include\[0\]" must be a repo-relative/u,
        ],
        [
            { include: ["/abs/path"] },
            /"scope\.include\[0\]" must be a repo-relative/u,
        ],
        [
            { include: ["src\\win"] },
            /"scope\.include\[0\]" must be a repo-relative/u,
        ],
        [
            { include: [""] },
            /"scope\.include\[0\]" must be a non-empty string/u,
        ],
        [{ paths: ["src"] }, /unknown scope key "paths"/u],
    ];
    for (const [scope, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: { scope },
            re,
        });
    }
});

test("loadConfig rejects a non-object scope", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ scope: [] }));

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /"scope" must be an object/u,
    );
});

test("loadConfig dedupes repeated scope.include selectors", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({ scope: { include: ["src/**", "src/**"] } }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.scope?.include, ["src/**"]);
});

test("loadConfig parses a staged migration with its promise fields", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            legacyCodebase: {
                purpose: "staged coverage raise",
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2026-12-31",
                        legacy: "base tree at 2026-12-10",
                    },
                ],
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.legacyCodebase?.migrations, [
        {
            rule: "coverage.fileMinimums.line",
            from: 80,
            to: 97,
            owner: "mark",
            ticket: "#123",
            due: "2026-12-31",
            legacy: "base tree at 2026-12-10",
        },
    ]);
});

test("loadConfig rejects a migration that lowers a ratchet", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.minimums.line",
                        from: 90,
                        to: 60,
                        owner: "mark",
                        ticket: "#123",
                        due: "2026-12-31",
                    },
                ],
            },
        }),
    );

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /must tighten the ratchet/u,
    );
});

test("loadConfig rejects a migration that raises a complexity ceiling", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            legacyCodebase: {
                migrations: [
                    {
                        rule: "eslint.complexityMax",
                        from: 10,
                        to: 20,
                        owner: "mark",
                        ticket: "#123",
                        due: "2026-12-31",
                    },
                ],
            },
        }),
    );

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /must tighten the ratchet/u,
    );
});

test("loadConfig rejects a migration without a promise", async () => {
    // Arrange
    const cases: [Record<string, unknown>, RegExp][] = [
        [{ owner: "" }, /"legacyCodebase\.migrations\[0\]\.owner"/u],
        [{ ticket: "" }, /"legacyCodebase\.migrations\[0\]\.ticket"/u],
        [{ due: "next year" }, /"legacyCodebase\.migrations\[0\]\.due"/u],
        [
            { due: "2026-02-31" },
            /"legacyCodebase\.migrations\[0\]\.due" is not a calendar date/u,
        ],
    ];
    for (const [overrides, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: {
                legacyCodebase: {
                    migrations: [
                        {
                            rule: "coverage.fileMinimums.line",
                            from: 80,
                            to: 97,
                            owner: "mark",
                            ticket: "#123",
                            due: "2026-12-31",
                            ...overrides,
                        },
                    ],
                },
            },
            re,
        });
    }
});

test("loadConfig rejects a gate toggle that is not off to on", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            legacyCodebase: {
                migrations: [
                    {
                        rule: "house/no-boolean-flag",
                        from: "on",
                        to: "off",
                        owner: "mark",
                        ticket: "#123",
                        due: "2026-12-31",
                    },
                ],
            },
        }),
    );

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /is a gate toggle/u,
    );
});

test("loadConfig rejects a repeated migration rule", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const entry = {
        rule: "coverage.fileMinimums.line",
        from: 80,
        to: 97,
        owner: "mark",
        ticket: "#123",
        due: "2026-12-31",
    };
    await writeConfig(
        dir,
        JSON.stringify({ legacyCodebase: { migrations: [entry, entry] } }),
    );

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /one migration per rule/u,
    );
});

test("loadConfig rejects a migration without any migrations", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({ legacyCodebase: { migrations: [] } }),
    );

    // Act & Assert
    await assert.rejects(
        () => loadConfig({ repoRoot: dir }),
        /"legacyCodebase\.migrations" must be a non-empty array/u,
    );
});

test("loadWorkingConfig returns undefined when the file is absent", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");

    // Act
    const config = await loadWorkingConfig({ repoRoot: dir });

    // Assert
    assert.equal(config, undefined);
});

test("loadWorkingConfig reads through the injected fs slice", async () => {
    // Arrange
    const config = { version: SHA };

    // Act
    const parsed = await loadWorkingConfig({
        repoRoot: "/synthetic-repo",
        fs: {
            readText: async () => JSON.stringify(config),
        },
    });

    // Assert
    assert.equal(parsed?.version, SHA);
});

test("loadWorkingConfig rejects when the injected reader fails with a non-ENOENT error", async () => {
    // Arrange
    const fs = {
        readText: async () => {
            throw Object.assign(new Error("reader failed"), { code: "EACCES" });
        },
    };

    // Act & Assert
    await assert.rejects(
        () => loadWorkingConfig({ repoRoot: "/synthetic-repo", fs }),
        /reader failed/u,
    );
});

test("loadWorkingConfig returns the parsed working config", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(dir, JSON.stringify({ version: SHA }));

    // Act
    const config = await loadWorkingConfig({ repoRoot: dir });

    // Assert
    assert.equal(config?.version, SHA);
});

test("loadWorkingConfig leaves the working config unmerged under a base", async () => {
    // Arrange — the base floor is higher than the working config's.
    applyBaseConfig({
        version: "",
        coverage: { node: { command: "npm t", minimums: { line: 90 } } },
    });
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            version: SHA,
            coverage: { node: { command: "npm t", minimums: { line: 70 } } },
        }),
    );

    // Act
    const config = await loadWorkingConfig({ repoRoot: dir });

    // Assert
    assert.equal(config?.coverage?.node?.minimums?.line, 70);
});

test("loadConfig drops a stale base pureModules selector with the working inventory", async () => {
    // Arrange — the branch moved the file and widened the selector.
    applyBaseConfig({
        version: "",
        purity: { pureModules: ["runtime/lib/severities.mts"] },
    });
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            version: SHA,
            purity: { pureModules: ["runtime/core/**"] },
        }),
    );

    // Act
    const config = await loadConfig({
        repoRoot: dir,
        workingFiles: ["runtime/core/severities.mts"],
    });

    // Assert
    assert.deepEqual(config.purity?.pureModules, ["runtime/core/**"]);
});

test("loadConfig honours a new allow entry for a path absent from the base inventory", async () => {
    // Arrange
    applyBaseConfig({
        version: "",
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    applyBaseFiles(["src/env.ts"]);
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            version: SHA,
            purity: {
                effects: {
                    scope: ["src/**"],
                    allow: {
                        "src/env.ts": ["env"],
                        "src/new.ts": ["fs"],
                    },
                },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(Object.keys(config.purity?.effects?.allow ?? {}), [
        "src/env.ts",
        "src/new.ts",
    ]);
});

test("loadConfig ignores a new allow entry for a base-tracked path", async () => {
    // Arrange
    applyBaseConfig({
        version: "",
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    applyBaseFiles(["src/env.ts", "src/store.ts"]);
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            version: SHA,
            purity: {
                effects: {
                    scope: ["src/**"],
                    allow: {
                        "src/env.ts": ["env"],
                        "src/store.ts": ["fs"],
                    },
                },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(Object.keys(config.purity?.effects?.allow ?? {}), [
        "src/env.ts",
    ]);
});

test("loadConfig parses a coverage source population and exclusions", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm run test:coverage",
                source: ["src/**/*.mts"],
                exclude: ["src/generated/**"],
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.coverage?.node?.source, ["src/**/*.mts"]);
    assert.deepEqual(config.coverage?.node?.exclude, ["src/generated/**"]);
});

test("loadConfig rejects an unknown coverage key", async () => {
    // Arrange — a misspelled floor would otherwise silently stop gating.
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: {
                command: "npm run test:coverage",
                fileMinumums: { line: 90 },
            },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        loadConfig({ repoRoot: dir }),
        /unknown coverage\.node key "fileMinumums"/u,
    );
});

test("loadConfig parses a coverage report root", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: { command: "npm run test:coverage", root: "frontend" },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.coverage?.node?.root, "frontend");
});

test("loadConfig treats a coverage root of dot as the repo root", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: { command: "npm run test:coverage", root: "." },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.equal(config.coverage?.node?.root, "");
});

test("loadConfig rejects a coverage root that escapes the repo", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    const cfg = {
        version: SHA,
        coverage: {
            node: { command: "npm run test:coverage", root: "../elsewhere" },
        },
    };
    await writeConfig(dir, JSON.stringify(cfg));

    // Act & Assert
    await assert.rejects(
        loadConfig({ repoRoot: dir }),
        /must be a repo-relative directory/u,
    );
});

test("loadConfig rejects satisfies under coverage.dotnet", async () => {
    // Arrange — satisfies names a node.checks entry; .NET has no equivalent.
    const dir = await makeTempDir("quality-config-");

    // Act & Assert
    await assertLoadRejects({
        dir,
        config: {
            version: SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    satisfies: { check: "tests" },
                },
            },
        },
        re: /unknown coverage\.dotnet key "satisfies"/u,
    });
});

test("loadConfig parses coverage.dotnet.reports as globs in declared order", async () => {
    // Arrange
    const dir = await makeTempDir("quality-config-");
    await writeConfig(
        dir,
        JSON.stringify({
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    reports: [
                        "./TestResults/**/*.cobertura.xml",
                        "reports/unit.cobertura.xml",
                        "TestResults/**/*.cobertura.xml",
                    ],
                },
            },
        }),
    );

    // Act
    const config = await loadConfig({ repoRoot: dir });

    // Assert
    assert.deepEqual(config.coverage?.dotnet?.reports, [
        "TestResults/**/*.cobertura.xml",
        "reports/unit.cobertura.xml",
    ]);
});

test("loadConfig rejects malformed coverage.dotnet.reports selectors", async () => {
    // Arrange
    const cases: [unknown, RegExp][] = [
        [[], /"coverage\.dotnet\.reports" must be a non-empty array/u],
        [
            ["../escape.xml"],
            /"coverage\.dotnet\.reports\[0\]" must be a repo-relative path or glob/u,
        ],
        [
            ["/abs/report.xml"],
            /"coverage\.dotnet\.reports\[0\]" must be a repo-relative path or glob/u,
        ],
        [
            ["reports/"],
            /"coverage\.dotnet\.reports\[0\]" must be a repo-relative path or glob/u,
        ],
        [[42], /"coverage\.dotnet\.reports\[0\]" must be a non-empty string/u],
        [
            "reports/unit.xml",
            /"coverage\.dotnet\.reports" must be a non-empty array/u,
        ],
    ];
    for (const [reports, re] of cases) {
        // Act & Assert
        await assertLoadRejects({
            dir: await makeTempDir("quality-config-"),
            config: {
                coverage: { dotnet: { command: "dotnet test", reports } },
            },
            re,
        });
    }
});

test("loadConfig rejects coverage.dotnet.reports under coverage.node", async () => {
    // Act & Assert — reports is a .NET-only merge key, not a silent node no-op.
    await assertLoadRejects({
        dir: await makeTempDir("quality-config-"),
        config: {
            coverage: {
                node: {
                    command: "npm t",
                    reports: ["coverage/lcov.info"],
                },
            },
        },
        re: /unknown coverage\.node key "reports"/u,
    });
});
