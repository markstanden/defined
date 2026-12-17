// Tests for steps/node-deps.mts: consumer dependency restore shared by the node
// family. Runner injected; no host binaries needed.
// Run: node --test runtime/steps/node-deps.test.mts

import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { runNodeDepsStep } from "./node-deps.mts";
import { runNodeStep } from "./node.mts";
import { nodeFs } from "../lib/adapters/fs.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import {
    cleanupTempDirs,
    makeTempDir,
    recordingRunner,
} from "../test-helpers.mts";

afterEach(cleanupTempDirs);

async function writeTree(
    root: string,
    files: Record<string, string>,
): Promise<void> {
    for (const [rel, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, rel)), { recursive: true });
        await writeFile(join(root, rel), content);
    }
}

async function writeConfig(
    root: string,
    config: Record<string, unknown>,
): Promise<void> {
    await writeFile(`${root}/.defined.json`, `${JSON.stringify(config)}\n`);
}

test("runNodeDepsStep skips when nothing is declared or implied", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /no dependencies to restore/u);
    assert.equal(calls.length, 0);
});

test("runNodeDepsStep restores the root package for a consumer Prettier config without a node section", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, {
        "package.json": '{ "name": "consumer" }\n',
        "package-lock.json": "{}\n",
        "prettier.config.mjs":
            'export default { plugins: ["prettier-plugin-x"] };\n',
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: [
            "package.json",
            "package-lock.json",
            "prettier.config.mjs",
        ],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((c) => c.args[1]),
        ["npm ci --no-audit --no-fund"],
    );
    assert.equal(calls[0]!.cwd, root);
});

test("runNodeDepsStep restores a declared package with local binaries first", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "lib/package.json": "{}\n" });
    await writeConfig(root, {
        node: {
            checks: [{ name: "lint", command: "eslint ." }],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["lib/package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((c) => c.args[1]),
        ["npm install"],
    );
    assert.equal(calls[0]!.cwd, `${root}/lib`);
    assert.ok(
        calls[0]!.env!.PATH!.startsWith(`${root}/lib/node_modules/.bin:`),
    );
    assert.ok(calls[0]!.env!.PATH!.includes(`${root}/node_modules/.bin`));
});

test("runNodeDepsStep honours a declared install command", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "package.json": "{}\n" });
    await writeConfig(root, {
        node: {
            dir: ".",
            install: "npm ci --ignore-scripts",
            checks: [{ name: "test", command: "vitest run" }],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.args[1], "npm ci --ignore-scripts");
});

test("install:false restores nothing and skips", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "package.json": "{}\n" });
    await writeConfig(root, {
        node: {
            install: false,
            checks: [{ name: "typecheck", command: "tsc --noEmit" }],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("a failing restore fails the step naming the package", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "package.json": "{}\n" });
    await writeConfig(root, {
        node: { checks: [{ name: "test", command: "vitest run" }] },
    });
    const { runner } = recordingRunner({
        "npm install": { status: 1, stdout: "registry unreachable" },
    });

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /\.: install failed/u);
    assert.match(result.notice ?? "", /registry unreachable/u);
});

test("a declared package dir without package.json fails loudly", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, { "package.json": "{}\n" });
    await writeConfig(root, {
        node: {
            dir: "nope",
            checks: [{ name: "test", command: "vitest run" }],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no package\.json at nope/u);
    assert.equal(calls.length, 0);
});

test("no-fix restores in a scratch copy, never the repo mount", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
    });
    await writeConfig(root, {
        node: { checks: [{ name: "test", command: "vitest run" }] },
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch },
            trackedFiles: ["package.json", "package-lock.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.ok(scratch.dir !== null);
        assert.equal(calls[0]!.cwd, scratch.dir);
        assert.notEqual(calls[0]!.cwd, root);
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix restore and formatting share one scratch working root, so a config plugin can resolve", async () => {
    // Arrange
    // Regression for issue #40: a consumer config declaring a plugin, a fresh
    // checkout with no node_modules. Restore and prettier must use the same
    // working root, or prettier resolves plugins from the untouched checkout.
    const root = await makeTempDir("quality-node-deps-");
    await writeTree(root, {
        "package.json": '{ "devDependencies": { "prettier-plugin-x": "*" } }\n',
        "package-lock.json": "{}\n",
        "prettier.config.mjs":
            'export default { plugins: ["prettier-plugin-x"] };\n',
        "index.ts": "const a = 1;\n",
    });
    const trackedFiles = [
        "package.json",
        "package-lock.json",
        "prettier.config.mjs",
        "index.ts",
    ];
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act — restore the consumer dependencies into the scratch copy.
        const deps = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch },
            trackedFiles,
            runner,
        });
        // Act — format from that same scratch copy.
        const node = await runNodeStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch },
            trackedFiles,
            runner,
        });

        // Assert
        assert.equal(deps.status, "pass");
        assert.equal(node.status, "pass");
        assert.ok(scratch.dir !== null);

        const install = calls.find(
            (c) => c.args[1] === "npm ci --no-audit --no-fund",
        );
        const prettier = calls.find((c) => c.cmd === "prettier");
        assert.ok(install, "dependencies must be restored");
        assert.ok(prettier, "prettier must run");

        // One working root: the scratch copy, not the read-only checkout.
        assert.equal(install.cwd, scratch.dir);
        assert.equal(prettier.cwd, scratch.dir);
        assert.notEqual(prettier.cwd, root);

        // The config is the scratch copy, so its plugins resolve from the
        // node_modules the restore created beside it.
        const configIndex = prettier.args.indexOf("--config");
        assert.equal(
            prettier.args[configIndex + 1],
            join(scratch.dir, "prettier.config.mjs"),
        );
    } finally {
        cleanupScratch(scratch);
    }
});

test("runNodeDepsStep reuses the repo's warm tree in no-fix instead of reinstalling", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    const manifest = '{"name":"bench","private":true}\n';
    const lockfile = '{"lockfileVersion":3,"packages":{}}\n';
    await writeTree(root, {
        "package.json": manifest,
        "package-lock.json": lockfile,
        "node_modules/.warm": "warm tree\n",
        "node_modules/.package-lock.json": lockfile,
    });
    await writeConfig(root, {
        node: {
            packages: [
                { dir: "", checks: [{ name: "lint", command: "eslint ." }] },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch },
            trackedFiles: ["package.json", "package-lock.json"],
            runner,
        });

        // Assert
        // The tree is copied from the repo, not installed: no package manager.
        assert.equal(calls.length, 0);
        assert.equal(result.notice, "node-deps: reused 1 warm tree(s)");
        assert.equal(
            existsSync(join(scratch.dir!, "node_modules/.warm")),
            true,
        );
    } finally {
        cleanupScratch(scratch);
    }
});

test("fix mode reuses a current warm tree instead of reinstalling", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-fix-warm-");
    const manifest = '{"name":"bench","private":true}\n';
    const lockfile = '{"lockfileVersion":3,"packages":{}}\n';
    await writeTree(root, {
        "package.json": manifest,
        "package-lock.json": lockfile,
        "node_modules/.warm": "warm tree\n",
        "node_modules/.package-lock.json": lockfile,
    });
    await writeConfig(root, {
        node: {
            packages: [
                { dir: "", checks: [{ name: "lint", command: "eslint ." }] },
            ],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json", "package-lock.json"],
        runner,
    });

    // Assert
    assert.equal(calls.length, 0);
    assert.equal(result.notice, "node-deps: reused 1 warm tree(s)");
});

test("fix mode reinstalls when the warm tree is stale against the lockfile", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-fix-stale-");
    await writeTree(root, {
        "package.json": '{"name":"bench","private":true}\n',
        "package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
                "node_modules/a": {
                    version: "1.2.3",
                    integrity: "sha512-a",
                },
            },
        }),
        "node_modules/.package-lock.json":
            '{"lockfileVersion":3,"packages":{}}\n',
    });
    await writeConfig(root, {
        node: {
            packages: [
                { dir: "", checks: [{ name: "lint", command: "eslint ." }] },
            ],
        },
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeDepsStep({
        ctx: { mode: "fix", repoRoot: root },
        trackedFiles: ["package.json", "package-lock.json"],
        runner,
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.args[1], "npm ci --no-audit --no-fund");
    assert.equal(result.notice, "node-deps: restored 1 package(s)");
});

test("runNodeDepsStep reinstalls when the warm copy changes mid-copy", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-");
    const manifest = '{"name":"bench","private":true}\n';
    const lockfile = '{"lockfileVersion":3,"packages":{}}\n';
    await writeTree(root, {
        "package.json": manifest,
        "package-lock.json": lockfile,
        "node_modules/.warm": "warm tree\n",
        "node_modules/.package-lock.json": lockfile,
    });
    await writeConfig(root, {
        node: {
            packages: [
                { dir: "", checks: [{ name: "lint", command: "eslint ." }] },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    const source = join(root, "node_modules/.warm");
    let first = true;
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch },
            trackedFiles: ["package.json", "package-lock.json"],
            runner,
            fs: {
                ...nodeFs,
                copyTreeSync: ({ from, to }) => {
                    cpSync(from, to, { recursive: true });
                    if (first) {
                        first = false;
                        appendFileSync(source, "rebuilt under the copy\n");
                    }
                },
            },
        });

        // Assert
        assert.equal(calls.length, 1);
        assert.equal(result.notice, "node-deps: restored 1 package(s)");
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier restores only a config-triggered root, never a declared package", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
        "lib/package.json": "{}\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    dir: "lib",
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    const trackedFiles = [
        "package.json",
        "package-lock.json",
        "prettier.config.mjs",
        "lib/package.json",
    ];
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles,
            runner,
        });

        // Assert — the root restores once; the declared nested package does not.
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.args[1], "npm ci --no-audit --no-fund");
        assert.equal(calls[0]?.cwd, scratch.dir);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier restores no declared root when no consumer config triggers one", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-notrigger-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    dir: "",
                    install: "npm ci --ignore-scripts",
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: ["package.json", "package-lock.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "skip");
        assert.equal(result.notice, "node-deps: no dependencies to restore");
        assert.equal(calls.length, 0);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier ignores an unresolvable dirless declaration and restores the triggered root", async () => {
    // Arrange — two tracked manifests make a dirless declaration ambiguous,
    // so it is not a declared root and the config-triggered root still restores.
    const root = await makeTempDir("quality-node-deps-static-ambiguous-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
        "lib/package.json": "{}\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    install: false,
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: [
                "package.json",
                "package-lock.json",
                "prettier.config.mjs",
                "lib/package.json",
            ],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.args[1], "npm ci --no-audit --no-fund");
        assert.equal(calls[0]?.cwd, scratch.dir);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier skips an ESLint-triggered root restore when ESLint is disabled", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-noeslint-");
    await writeTree(root, {
        "package.json": "{}\n",
        "eslint.config.mjs": "export default [];\n",
    });
    await writeConfig(root, { eslint: { disable: true } });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: ["package.json", "eslint.config.mjs"],
            runner,
        });

        // Assert
        assert.equal(result.status, "skip");
        assert.equal(result.notice, "node-deps: no dependencies to restore");
        assert.equal(calls.length, 0);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier honours a declared root install:false instead of restoring the config-triggered root", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-optout-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    dir: "",
                    install: false,
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: [
                "package.json",
                "package-lock.json",
                "prettier.config.mjs",
            ],
            runner,
        });

        // Assert
        assert.equal(result.status, "skip");
        assert.equal(result.notice, "node-deps: no dependencies to restore");
        assert.equal(calls.length, 0);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier honours a declared root custom install command", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-custom-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "eslint.config.mjs": "export default [];\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    dir: "",
                    install: "npm ci --ignore-scripts",
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: [
                "package.json",
                "package-lock.json",
                "eslint.config.mjs",
            ],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.args[1], "npm ci --ignore-scripts");
        assert.equal(calls[0]?.cwd, scratch.dir);
    } finally {
        cleanupScratch(scratch);
    }
});

test("staticTier treats a dirless sole root package as the declared root and honours its install policy", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-deps-static-dirless-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    install: "npm run custom-install",
                    checks: [{ name: "probe", command: "probe-check.sh" }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: { mode: "no-fix", repoRoot: root, scratch, staticTier: true },
            trackedFiles: [
                "package.json",
                "package-lock.json",
                "prettier.config.mjs",
            ],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.args[1], "npm run custom-install");
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix with repoWritable restores in the repo, not a scratch copy", async () => {
    // Arrange — comply is write-capable, so the restore writes the repo tree.
    const root = await makeTempDir("quality-node-deps-repo-writable-");
    await writeTree(root, {
        "package.json": '{"name":"consumer"}\n',
        "package-lock.json": '{"lockfileVersion":3,"packages":{}}\n',
    });
    await writeConfig(root, {
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ name: "lint", command: "eslint ." }],
                },
            ],
        },
    });
    const { runner, calls } = recordingRunner();
    const scratch = { dir: null as string | null };
    try {
        // Act
        const result = await runNodeDepsStep({
            ctx: {
                mode: "no-fix",
                repoRoot: root,
                scratch,
                repoWritable: true,
            },
            trackedFiles: ["package.json", "package-lock.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls[0]!.cwd, root);
        assert.equal(scratch.dir, null);
    } finally {
        cleanupScratch(scratch);
    }
});
