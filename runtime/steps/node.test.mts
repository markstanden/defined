// Tests for steps/node.mts: repo-wide formatting via oxfmt (default) or prettier.
// Runner injected, so no host binaries are needed here.
// Run: node --test runtime/steps/node.test.mts

import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import {
    filterMarkdownFiles,
    filterPrettierFiles,
    parsePrettierFindings,
    prettierConfigArgs,
    prettierIgnoreArgs,
    runNodeStep,
} from "./node.mts";
import { filterPackageJsons } from "../core/node-package-plan.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import { baseCtx, cleanupTempDirs, makeTempDir, recordingRunner } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

const prettierBaseCtx = { ...baseCtx, formatter: "prettier" as const };

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
    for (const [rel, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, rel)), { recursive: true });
        await writeFile(join(root, rel), content);
    }
}

test("filterPackageJsons finds package.json files at any depth", () => {
    // Act & Assert
    assert.deepEqual(
        filterPackageJsons({
            files: ["package.json", "lib/package.json", "a.sh", "packages/x/package.json"],
        }),
        ["package.json", "lib/package.json", "packages/x/package.json"],
    );
});

test("filterMarkdownFiles finds .md files at any depth", () => {
    // Act & Assert
    assert.deepEqual(
        filterMarkdownFiles({
            files: ["README.md", "docs/guide.md", "a.sh", "b.yml"],
        }),
        ["README.md", "docs/guide.md"],
    );
});

test("filterPrettierFiles drops a tracked file with no extension", () => {
    // Act & Assert
    assert.deepEqual(filterPrettierFiles({ files: ["Makefile", "LICENSE", "a.md"] }), ["a.md"]);
});

test("filterPrettierFiles keeps parseable extensions and drops the rest", () => {
    // Act & Assert
    // The filter is extension-based: gitignored build dirs never reach the
    // gate's tracked list upstream, so parseable committed content (even a
    // force-tracked bin/obj JSON) is in scope.
    assert.deepEqual(
        filterPrettierFiles({
            files: [
                "package.json",
                "src/app.ts",
                "README.md",
                "docs/guide.md",
                "scripts/setup.sh",
                "config/settings.toml",
                ".editorconfig",
                "bin/Debug/app.deps.json",
                "obj/project.assets.json",
                "dist/bundle.js",
                "coverage/lcov.info",
            ],
        }),
        [
            "package.json",
            "src/app.ts",
            "README.md",
            "docs/guide.md",
            "bin/Debug/app.deps.json",
            "obj/project.assets.json",
            "dist/bundle.js",
        ],
    );
});

test("runNodeStep skips cleanly when neither package.json nor .md is tracked", async () => {
    // Arrange
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: baseCtx,
        trackedFiles: ["a.sh", "b.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("runNodeStep defaults to oxfmt when formatter is omitted", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-default-oxfmt-");
    await writeTree(root, { "package.json": "{}\n", "a.md": "# a\n" });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...baseCtx, mode: "fix", repoRoot: root },
        trackedFiles: ["package.json", "a.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls[0]!.cmd, "oxfmt");
});

test("runNodeStep runs prettier for a docs-only repo (no package.json)", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-");
    await writeTree(root, {
        "README.md": "# title\n",
        "docs/guide.md": "# guide\n",
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNodeStep({
            ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
            trackedFiles: ["README.md", "docs/guide.md"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        assert.equal(calls[0]!.cmd, "prettier");
        assert.equal(calls[0]!.args[0], "--check");
    } finally {
        cleanupScratch(scratch);
    }
});

// Why use assertion-in-loop here: each case is one row of the same narrowed-scope
// behaviour, and the assertion message names the failing row.
test("a narrowed content scope still checks in-scope files when the repo trigger is outside it", async () => {
    // Arrange
    const cases: { label: string; tree: Record<string, string> }[] = [
        {
            label: "manifest outside the scope",
            tree: {
                "package.json": "{}\n",
                "src/app.ts": "const a = 1;\n",
            },
        },
        {
            label: "markdown outside the scope",
            tree: {
                "README.md": "# title\n",
                "src/app.ts": "const a = 1;\n",
            },
        },
    ];

    for (const { label, tree } of cases) {
        const root = await makeTempDir("quality-node-");
        await writeTree(root, tree);
        const scratch = { dir: null };
        const { runner, calls } = recordingRunner();
        try {
            // Act
            const result = await runNodeStep({
                ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
                trackedFiles: ["src/app.ts"],
                scratchFiles: Object.keys(tree),
                runner,
            });

            // Assert
            assert.equal(result.status, "pass", label);
            assert.equal(calls.length, 1, label);
            assert.equal(calls[0]!.args.at(-1), "src/app.ts", label);
        } finally {
            cleanupScratch(scratch);
        }
    }
});

test("check mode runs prettier --check in the scratch working root with the git-scoped file list", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-");
    await writeTree(root, {
        "package.json": "{}\n",
        "README.md": "# title\n",
        "scripts/setup.sh": "#!/usr/bin/env bash\n",
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNodeStep({
            ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
            trackedFiles: ["package.json", "README.md", "scripts/setup.sh"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.equal(calls.length, 1);
        const call = calls[0]!;
        assert.equal(call.cmd, "prettier");
        assert.equal(call.args[0], "--check");
        assert.equal(call.args[1], "--config");
        assert.match(call.args[2]!, /runtime\/config\/prettier\.config\.mjs$/u);
        assert.equal(call.args[3], "--ignore-path");
        assert.match(call.args[4]!, /runtime\/config\/prettierignore$/u);
        // prettier gets exactly the parseable tracked files, never "." — build
        // dirs are gitignored so already absent, and .sh is not prettier's.
        assert.deepEqual(call.args.slice(5), ["package.json", "README.md"]);
        // No-fix formats the scratch copy, not the read-only checkout.
        assert.ok(scratch.dir !== null);
        assert.equal(call.cwd, scratch.dir);
        assert.notEqual(call.cwd, root);
    } finally {
        cleanupScratch(scratch);
    }
});

test("oxfmt fix mode writes files using the travelling ignore", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-fix-");
    await writeTree(root, {
        "package.json": "{}\n",
        "src/app.ts": "const a = 1;\n",
        "scripts/setup.sh": "#!/usr/bin/env bash\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            mode: "fix",
            repoRoot: root,
            formatter: "oxfmt",
        },
        trackedFiles: ["package.json", "src/app.ts", "scripts/setup.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "node: oxfmt formatted 2 file(s)");
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.cmd, "oxfmt");
    assert.equal(call.args[0], "--write");
    assert.equal(call.args[1], "--ignore-path");
    assert.match(call.args[2]!, /runtime\/config\/prettierignore$/u);
    assert.deepEqual(call.args.slice(3), ["package.json", "src/app.ts"]);
    assert.equal(call.cwd, root);
});

test("runNodeStep excludes gate-owned files from the prettier scope", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-owned-prettier-");
    await writeTree(root, {
        "package.json": "{}\n",
        "src/app.ts": "const a = 1;\n",
        "eslint.config.mjs": "export default [];\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            mode: "fix",
            repoRoot: root,
            gateOwnedFiles: ["eslint.config.mjs"],
        },
        trackedFiles: ["package.json", "src/app.ts", "eslint.config.mjs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, "prettier");
    assert.deepEqual(calls[0]!.args.slice(5), ["package.json", "src/app.ts"]);
});

test("runNodeStep excludes gate-owned files from the oxfmt scope", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-owned-oxfmt-");
    await writeTree(root, {
        "package.json": "{}\n",
        "src/app.ts": "const a = 1;\n",
        "eslint.config.mjs": "export default [];\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            mode: "fix",
            repoRoot: root,
            formatter: "oxfmt",
            gateOwnedFiles: ["eslint.config.mjs"],
        },
        trackedFiles: ["package.json", "src/app.ts", "eslint.config.mjs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "node: oxfmt formatted 2 file(s)");
    assert.deepEqual(calls[0]!.args.slice(3), ["package.json", "src/app.ts"]);
});

test("runNodeStep skips when every parseable tracked file is gate-owned", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-owned-only-");
    await writeTree(root, {
        "package.json": "{}\n",
        "README.md": "# title\n",
        "eslint.config.mjs": "export default [];\n",
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            mode: "fix",
            repoRoot: root,
            formatter: "oxfmt",
            gateOwnedFiles: ["README.md", "eslint.config.mjs"],
        },
        trackedFiles: ["README.md", "eslint.config.mjs"],
        scratchFiles: ["package.json", "README.md", "eslint.config.mjs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("oxfmt no-fix checks in the scratch working root and names oxfmt", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-check-");
    await writeTree(root, {
        "package.json": "{}\n",
        "README.md": "# title\n",
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();

    try {
        // Act
        const result = await runNodeStep({
            ctx: {
                ...prettierBaseCtx,
                repoRoot: root,
                scratch,
                formatter: "oxfmt",
            },
            trackedFiles: ["package.json", "README.md"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.match(result.notice ?? "", /oxfmt/u);
        assert.equal(calls.length, 1);
        const call = calls[0]!;
        assert.equal(call.cmd, "oxfmt");
        assert.equal(call.args[0], "--list-different");
        assert.equal(call.args[1], "--ignore-path");
        assert.match(call.args[2]!, /runtime\/config\/prettierignore$/u);
        assert.ok(!call.args.includes("--config"));
        assert.deepEqual(call.args.slice(3), ["package.json", "README.md"]);
        assert.ok(scratch.dir !== null);
        assert.equal(call.cwd, scratch.dir);
    } finally {
        cleanupScratch(scratch);
    }
});

test("oxfmt no-fix reports each listed file as unformatted", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-findings-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const { runner } = recordingRunner({
        oxfmt: { status: 1, stdout: "a.md\nb.md\n" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            formatter: "oxfmt",
        },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.notice, "node: oxfmt found 2 unformatted file(s)");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "a.md",
            message: "unformatted (run oxfmt --write)",
        },
        {
            kind: "finding",
            file: "b.md",
            message: "unformatted (run oxfmt --write)",
        },
    ]);
});

test("oxfmt no-fix parses padded CRLF output into file findings", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-padding-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const { runner } = recordingRunner({
        oxfmt: { status: 1, stdout: " a.md \n\r\n \t\n b.md\r\n" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            formatter: "oxfmt",
        },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["a.md", "b.md"],
    );
});

test("oxfmt no-fix errors when it fails without listed files", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-error-");
    await writeTree(root, { "a.md": "# a\n" });
    const { runner } = recordingRunner({
        oxfmt: { status: 1, stderr: "config barfed" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            formatter: "oxfmt",
        },
        trackedFiles: ["a.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /oxfmt --list-different failed/u);
});

test("cached oxfmt no-fix errors when it fails without listed files", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-cache-error-");
    await writeTree(root, { "a.md": "# a\n" });
    const cacheDir = await makeTempDir("quality-node-oxfmt-cache-error-dir-");
    const { runner } = recordingRunner({
        oxfmt: { status: 1, stderr: "config barfed" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            cacheDir,
            formatter: "oxfmt",
        },
        trackedFiles: ["a.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /oxfmt --list-different failed/u);
});

test("oxfmt fix mode errors when oxfmt fails", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-write-error-");
    await writeTree(root, { "a.md": "# a\n" });
    const { runner } = recordingRunner({
        oxfmt: { status: 1, stderr: "write barfed" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            mode: "fix",
            repoRoot: root,
            formatter: "oxfmt",
        },
        trackedFiles: ["a.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /oxfmt --write failed/u);
});

test("oxfmt fix mode skips files with a cached clean oxfmt verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-fix-cache-clean-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-oxfmt-fix-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
        formatter: "oxfmt" as const,
    };
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: checkedOxfmtRunner(new Set()).runner,
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "node: oxfmt formatted 0 file(s)");
    assert.deepEqual(calls, []);
});

test("oxfmt fix mode repairs only files without a cached clean oxfmt verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-fix-cache-dirty-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-oxfmt-fix-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
        formatter: "oxfmt" as const,
    };
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: checkedOxfmtRunner(new Set(["b.md"])).runner,
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "node: oxfmt formatted 1 file(s)");
    assert.deepEqual(calls[0]!.args.slice(3), ["b.md"]);
});

test("oxfmt no-fix caches in its own manifest without touching the prettier manifest", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-manifest-");
    await writeTree(root, { "a.md": "# a\n" });
    const cacheDir = await makeTempDir("quality-node-oxfmt-manifest-cache-");
    const prettierCtx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    await runNodeStep({
        ctx: prettierCtx,
        trackedFiles: ["a.md"],
        runner: checkedRunner(new Set()).runner,
    });
    const nodeManifest = join(cacheDir, "node.json");
    const beforeText = await readFile(nodeManifest, "utf8");
    const beforeMtime = (await stat(nodeManifest, { bigint: true })).mtimeNs;
    const oxfmt = checkedOxfmtRunner(new Set());

    // Act
    const result = await runNodeStep({
        ctx: { ...prettierCtx, formatter: "oxfmt" },
        trackedFiles: ["a.md"],
        runner: oxfmt.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(oxfmt.calls, [["a.md"]]);
    assert.equal(await readFile(nodeManifest, "utf8"), beforeText);
    assert.equal((await stat(nodeManifest, { bigint: true })).mtimeNs, beforeMtime);
    assert.match(await readFile(join(cacheDir, "oxfmt.json"), "utf8"), /"format":3/u);
});

test("an unchanged oxfmt scope is served from its cache with no process", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-cache-hit-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-oxfmt-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
        formatter: "oxfmt" as const,
    };
    const notes: string[] = [];
    const first = checkedOxfmtRunner(new Set(["a.md", "b.md"]));

    // Act
    const r1 = await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: first.runner,
    });

    // Assert
    assert.equal(r1.status, "fail");
    assert.deepEqual(first.calls, [["a.md", "b.md"]]);

    // Arrange
    const second = checkedOxfmtRunner(new Set(["a.md", "b.md"]));

    // Act
    const r2 = await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["a.md", "b.md"],
        runner: second.runner,
    });

    // Assert
    assert.equal(r2.status, "fail");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(
        r2.errors?.map((error) => error.file),
        ["a.md", "b.md"],
    );
    assert.deepEqual(notes, ["defined: cache node hit=2 miss=0"]);
});

test("an oxfmt config with a relative import bypasses the cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-oxfmt-cache-bypass-");
    await writeTree(root, {
        "oxfmt.config.ts": 'import shared from "./shared.ts";\nexport default shared;\n',
        "a.md": "# a\n",
    });
    const cacheDir = await makeTempDir("quality-node-oxfmt-cache-bypass-dir-");
    const ctx = {
        ...baseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
        formatter: "oxfmt" as const,
    };
    const notes: string[] = [];
    const first = checkedOxfmtRunner(new Set());
    const second = checkedOxfmtRunner(new Set());

    // Act
    await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["oxfmt.config.ts", "a.md"],
        runner: first.runner,
    });

    // Assert
    assert.equal(first.calls.length, 1, "each run still spawns");

    // Act — second run
    await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["oxfmt.config.ts", "a.md"],
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1, "each run still spawns");
    assert.deepEqual(notes, [], "no cache metric when bypassed");
});

// Why not use property here: fixed identity-input cases for Oxfmt's config discovery, not a law
const OXFMT_IDENTITY_INPUT_CASES = [
    { file: ".oxfmtrc.json", before: "{}\n", after: '{"printWidth":20}\n' },
    {
        file: "nested/.oxfmtrc.jsonc",
        before: "{}\n",
        after: '{"printWidth":20}\n',
    },
    {
        file: "oxfmt.config.ts",
        before: "export default {};\n",
        after: "export default { printWidth: 20 };\n",
    },
    {
        file: "nested/oxfmt.config.mts",
        before: "export default {};\n",
        after: "export default { printWidth: 20 };\n",
    },
    { file: ".gitignore", before: "dist/\n", after: "dist/\ncache/\n" },
    {
        file: ".editorconfig",
        before: "root = true\n",
        after: "root = true\n[*.md]\nindent_size = 3\n",
    },
];

for (const row of OXFMT_IDENTITY_INPUT_CASES) {
    test(`editing ${row.file} invalidates cached oxfmt verdicts`, async () => {
        // Arrange
        const root = await makeTempDir("quality-node-oxfmt-cache-input-");
        await writeTree(root, { "a.md": "# a\n", [row.file]: row.before });
        const cacheDir = await makeTempDir("quality-node-oxfmt-cache-input-dir-");
        const ctx = {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            cacheDir,
            formatter: "oxfmt" as const,
        };
        await runNodeStep({
            ctx,
            trackedFiles: ["a.md"],
            scratchFiles: ["a.md", row.file],
            runner: checkedOxfmtRunner(new Set()).runner,
        });
        await writeTree(root, { [row.file]: row.after });
        const second = checkedOxfmtRunner(new Set());

        // Act
        await runNodeStep({
            ctx,
            trackedFiles: ["a.md"],
            scratchFiles: ["a.md", row.file],
            runner: second.runner,
        });

        // Assert
        assert.deepEqual(second.calls, [["a.md"]]);
    });
}

test("no-fix with repoWritable runs prettier in the repo, not a scratch copy", async () => {
    // Arrange — comply is write-capable, so prettier runs in the checkout.
    const root = await makeTempDir("quality-node-repo-writable-");
    await writeTree(root, {
        "package.json": "{}\n",
        "README.md": "# title\n",
    });
    const scratch = { dir: null as string | null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNodeStep({
            ctx: {
                ...prettierBaseCtx,
                repoRoot: root,
                scratch,
                repoWritable: true,
            },
            trackedFiles: ["package.json", "README.md"],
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

test("fix mode runs the write only and never re-checks (repair-only, #65)", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...prettierBaseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair mutation only: one prettier --write. The check runs once in the
    // authoritative no-fix pass, never here (#65).
    assert.deepEqual(
        calls.map((c) => c.args[0]),
        ["--write"],
    );
    // Fix mode works in the repo itself.
    assert.equal(calls[0]!.cwd, root);
});

test("fix mode skips prettier when every file has a cached clean verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-fix-cache-clean-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-fix-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: checkedRunner(new Set()).runner,
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(calls, [], "all files cached clean: no prettier --write");
});

test("fix mode repairs only files without a cached clean verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-fix-cache-dirty-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-fix-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: checkedRunner(new Set(["b.md"])).runner,
    });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...ctx, mode: "fix" },
        trackedFiles: ["a.md", "b.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((call) => call.args.slice(5)),
        [["b.md"]],
    );
    assert.equal(calls[0]?.args[0], "--write");
});

test("a prettier --write that fails is an execution error", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner } = recordingRunner({
        prettier: { status: 1, stderr: "write barfed" },
    });

    // Act
    const result = await runNodeStep({
        ctx: { ...prettierBaseCtx, repoRoot: root, mode: "fix" },
        trackedFiles: ["package.json"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
});

test("check mode errors when prettier fails with no parsable finding", async () => {
    // Arrange — a non-zero exit whose output names no file is not a verdict.
    const root = await makeTempDir("quality-node-");
    await writeTree(root, { "package.json": "{}\n" });
    const scratch = { dir: null };
    const { runner } = recordingRunner({
        prettier: { status: 1, stderr: "config barfed" },
    });
    try {
        // Act
        const result = await runNodeStep({
            ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
            trackedFiles: ["package.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "error");
        assert.match(result.notice ?? "", /prettier --check failed/u);
    } finally {
        cleanupScratch(scratch);
    }
});

test("a cached check errors when prettier fails with no parsable finding", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-err-");
    await writeTree(root, { "a.md": "# a\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const { runner } = recordingRunner({
        prettier: { status: 1, stderr: "config barfed" },
    });

    // Act
    const result = await runNodeStep({
        ctx: {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            cacheDir,
        },
        trackedFiles: ["a.md"],
        runner,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /prettier --check failed/u);
});

test("skips when the content scope holds no prettier-parseable file", async () => {
    // Arrange — the inventory proves a Node project; the narrowed scope does
    // not name a file prettier can read.
    const root = await makeTempDir("quality-node-scope-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runNodeStep({
        ctx: { ...prettierBaseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["scripts/setup.sh"],
        scratchFiles: ["package.json", "scripts/setup.sh"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /no tracked files the formatter can parse/u);
    assert.equal(calls.length, 0);
});

test("parsePrettierFindings names each unformatted file and skips the summary", () => {
    // Act
    const errors = parsePrettierFindings({
        stderr: [
            "Checking formatting...",
            "[warn] src/a.ts",
            "[warn] docs/b.md",
            "[warn] Code style issues found in 2 files. Run Prettier with --write to fix.",
            "",
        ].join("\n"),
    });

    // Assert
    assert.deepEqual(errors, [
        {
            kind: "finding",
            file: "src/a.ts",
            message: "unformatted (run prettier --write)",
        },
        {
            kind: "finding",
            file: "docs/b.md",
            message: "unformatted (run prettier --write)",
        },
    ]);
});

test("check mode failure reports each unformatted file as a diagnostic", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-");
    await writeTree(root, { "package.json": "{}\n" });
    const scratch = { dir: null };
    const { runner } = recordingRunner({
        prettier: {
            status: 1,
            stderr: "[warn] a.md\n[warn] b.md\n[warn] Code style issues found in 2 files.\n",
        },
    });
    try {
        // Act
        const result = await runNodeStep({
            ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
            trackedFiles: ["package.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.match(result.notice ?? "", /prettier found 2 unformatted/u);
        assert.deepEqual(
            result.errors?.map((error) => error.file),
            ["a.md", "b.md"],
        );
    } finally {
        cleanupScratch(scratch);
    }
});

test("prettierIgnoreArgs passes the travelling ignore when the repo has none", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-ignore-");

    // Act
    const args = await prettierIgnoreArgs({ repoRoot: root });

    // Assert
    assert.equal(args.filter((a) => a === "--ignore-path").length, 1);
    assert.match(args[1]!, /runtime\/config\/prettierignore$/u);
});

test("prettierIgnoreArgs adds the host .prettierignore when present", async () => {
    // Arrange — a host file at the repo root adds a second --ignore-path.
    const root = await makeTempDir("quality-node-ignore-");
    await writeFile(join(root, ".prettierignore"), "dotfiles/nvim/\n");

    // Act
    const args = await prettierIgnoreArgs({ repoRoot: root });

    // Assert
    assert.equal(args.filter((a) => a === "--ignore-path").length, 2);
    assert.equal(args[3], join(root, ".prettierignore"));
});

test("prettierConfigArgs falls back to the travelling config with no consumer file", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-config-bare-");

    // Act
    const args = await prettierConfigArgs({ repoRoot: root });

    // Assert
    assert.equal(args[0], "--config");
    assert.match(args[1]!, /runtime\/config\/prettier\.config\.mjs$/u);
});

test("a consumer-owned prettier config replaces the travelling default", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-config-");
    await writeTree(root, {
        "package.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
    });
    const scratch = { dir: null };
    const { runner, calls } = recordingRunner();
    try {
        // Act
        const result = await runNodeStep({
            ctx: { ...prettierBaseCtx, repoRoot: root, scratch },
            trackedFiles: ["package.json", "prettier.config.mjs"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        const call = calls[0]!;
        assert.equal(call.args[1], "--config");
        // The config is the scratch copy, beside the restored dependencies.
        assert.equal(call.args[2], join(scratch.dir!, "prettier.config.mjs"));
    } finally {
        cleanupScratch(scratch);
    }
});

/**
 * A fake prettier that reports exactly the files in `dirty` as unformatted and
 * records the file list it was handed each call. Lets a test drive per-file
 * cache hits without a real binary.
 */
function checkedRunner(dirty: Set<string>): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: string[][];
} {
    const calls: string[][] = [];
    const runner = (async ({ args }: { args: string[] }) => {
        // args: --check --config <cfg> --ignore-path <ig> [--ignore-path <ig>] <files...>
        let start = 1;
        while (start < args.length && args[start]!.startsWith("--")) {
            start += args[start] === "--check" ? 1 : 2;
        }
        const files = args.slice(start);
        calls.push(files);
        const flagged = files.filter((file) => dirty.has(file));
        return {
            status: flagged.length > 0 ? 1 : 0,
            stdout: "",
            stderr: flagged.map((file) => `[warn] ${file}`).join("\n"),
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

/**
 * A fake oxfmt that reports exactly the files in `dirty` as unformatted and
 * records the file list it was handed each call.
 */
function checkedOxfmtRunner(dirty: Set<string>): {
    runner: typeof import("../../lib/proc.mts").run;
    calls: string[][];
} {
    const calls: string[][] = [];
    const runner = (async ({ args }: { args: string[] }) => {
        // args: --list-different --ignore-path <ig> [--ignore-path <ig>] <files...>
        let start = 1;
        while (start < args.length && args[start]!.startsWith("--")) {
            start += 2;
        }
        const files = args.slice(start);
        calls.push(files);
        const flagged = files.filter((file) => dirty.has(file));
        return {
            status: flagged.length > 0 ? 1 : 0,
            stdout: flagged.map((file) => `${file}\n`).join(""),
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof import("../../lib/proc.mts").run;
    return { runner, calls };
}

test("an unchanged scope is served from the cache with no prettier process", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-hit-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const notes: string[] = [];

    const first = checkedRunner(new Set(["a.md", "b.md"]));

    // Act
    const r1 = await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: first.runner,
    });

    // Assert
    assert.equal(r1.status, "fail");
    assert.deepEqual(first.calls, [["a.md", "b.md"]]);

    // Arrange
    const second = checkedRunner(new Set(["a.md", "b.md"]));

    // Act
    const r2 = await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["a.md", "b.md"],
        runner: second.runner,
    });

    // Assert
    assert.equal(r2.status, "fail");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(
        r2.errors?.map((error) => error.file),
        ["a.md", "b.md"],
    );
    assert.deepEqual(notes, ["defined: cache node hit=2 miss=0"]);
});

test("a narrowed run keeps untouched node verdicts warm for the next full run", async () => {
    // Arrange — prime a full clean cache, then flush through a narrowed selection.
    const root = await makeTempDir("quality-node-cache-narrowed-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const full = checkedRunner(new Set());
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: full.runner,
    });
    const narrowed = checkedRunner(new Set());
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md"],
        scratchFiles: ["a.md", "b.md"],
        runner: narrowed.runner,
    });
    const notes: string[] = [];
    const second = checkedRunner(new Set());

    // Act — run the whole scope again.
    const result = await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["a.md", "b.md"],
        runner: second.runner,
    });

    // Assert — both verdicts survived the narrowed run.
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache node hit=2 miss=0"]);
});

test("editing one file re-checks only that file", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-edit-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };

    const clean = checkedRunner(new Set());
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: clean.runner,
    });

    await writeFile(join(root, "a.md"), "# a changed\n");
    const edited = checkedRunner(new Set(["a.md"]));

    // Act
    const result = await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: edited.runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(edited.calls, [["a.md"]], "only the edited file is re-run");
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["a.md"],
    );
});

test("added and deleted files are handled by the per-file keys", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-scope-");
    await writeTree(root, { "a.md": "# a\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };

    await runNodeStep({
        ctx,
        trackedFiles: ["a.md"],
        runner: checkedRunner(new Set()).runner,
    });

    // A new file is a miss; a deleted file simply leaves the key set.
    await writeTree(root, { "b.md": "# b\n" });
    const added = checkedRunner(new Set());

    // Act
    const withNew = await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: added.runner,
    });

    // Assert
    assert.equal(withNew.status, "pass");
    assert.deepEqual(added.calls, [["b.md"]]);

    // Arrange
    const afterDelete = checkedRunner(new Set());

    // Act
    await runNodeStep({
        ctx,
        trackedFiles: ["a.md"],
        runner: afterDelete.runner,
    });

    // Assert
    assert.deepEqual(afterDelete.calls, [], "a.md stays a hit");
});

test("an editorconfig outside the scope still invalidates the cached verdicts", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-scope-config-");
    await writeTree(root, {
        "README.md": "# t\n",
        ".editorconfig": "root = true\n",
        "src/app.ts": "const a = 1;\n",
    });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const scratchFiles = ["README.md", ".editorconfig", "src/app.ts"];

    const first = checkedRunner(new Set());
    await runNodeStep({
        ctx,
        trackedFiles: ["src/app.ts"],
        scratchFiles,
        runner: first.runner,
    });
    assert.deepEqual(first.calls, [["src/app.ts"]]);

    // The root .editorconfig governs the in-scope file, so editing it must
    // change the cache identity even though the file itself is out of scope.
    await writeFile(join(root, ".editorconfig"), "root = true\n[*]\nindent_style = tab\n");
    const second = checkedRunner(new Set());

    // Act
    const result = await runNodeStep({
        ctx,
        trackedFiles: ["src/app.ts"],
        scratchFiles,
        runner: second.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        second.calls,
        [["src/app.ts"]],
        "the governing config change re-checks the file",
    );
});

test("cached and uncached runs agree on the verdict", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-agree-");
    await writeTree(root, { "a.md": "# a\n", "b.md": "# b\n" });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const dirty = new Set(["a.md"]);

    // Act
    const cached = await runNodeStep({
        ctx,
        trackedFiles: ["a.md", "b.md"],
        runner: checkedRunner(dirty).runner,
    });

    // Act — same scope with the cache disabled
    const uncached = await runNodeStep({
        ctx: { ...prettierBaseCtx, repoRoot: root, scratch: { dir: root } },
        trackedFiles: ["a.md", "b.md"],
        runner: checkedRunner(dirty).runner,
    });

    // Assert
    assert.equal(cached.status, uncached.status);
    assert.deepEqual(cached.errors, uncached.errors);
});

test("a consumer prettier config uses the content cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-consumer-");
    await writeTree(root, {
        "package.json": "{}\n",
        "package-lock.json": "{}\n",
        "prettier.config.mjs": "export default {};\n",
        "a.md": "# a\n",
        "b.md": "# b\n",
    });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = [
        "package.json",
        "package-lock.json",
        "prettier.config.mjs",
        "a.md",
        "b.md",
    ];
    const first = checkedRunner(new Set());
    await runNodeStep({
        ctx,
        trackedFiles,
        runner: first.runner,
    });
    const second = checkedRunner(new Set());
    const notes: string[] = [];

    // Act
    const result = await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles,
        runner: second.runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(second.calls, [], "all files cached: no process");
    assert.deepEqual(notes, ["defined: cache node hit=5 miss=0"]);
});

test("editing a consumer prettier config invalidates the cached verdicts", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-consumer-edit-");
    await writeTree(root, {
        "prettier.config.mjs": "export default {};\n",
        "a.md": "# a\n",
    });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const trackedFiles = ["a.md"];
    await runNodeStep({
        ctx,
        trackedFiles,
        runner: checkedRunner(new Set()).runner,
    });
    await writeFile(join(root, "prettier.config.mjs"), "export default {};\n\n");
    const second = checkedRunner(new Set());

    // Act
    await runNodeStep({
        ctx,
        trackedFiles,
        runner: second.runner,
    });

    // Assert
    assert.deepEqual(second.calls, [["a.md"]], "new config: miss");
});

// Why not use property here: fixed config-change inputs, not a generated domain
const CONSUMER_CONFIG_INPUTS = [
    { file: "package.json", content: '{"name":"changed"}\n' },
    {
        file: "package-lock.json",
        content: '{"lockfileVersion":3,"packages":{}}\n',
    },
    { file: ".editorconfig", content: "root = true\n[*]\nindent_size = 4\n" },
    { file: ".prettierignore", content: "dist/\n" },
];

for (const row of CONSUMER_CONFIG_INPUTS) {
    test(`editing ${row.file} invalidates cached consumer-config verdicts`, async () => {
        // Arrange
        const root = await makeTempDir("quality-node-cache-input-");
        const initial: Record<string, string> = {
            "package.json": "{}\n",
            "package-lock.json": "{}\n",
            ".editorconfig": "root = true\n",
            ".prettierignore": "coverage/\n",
            "prettier.config.mjs": "export default {};\n",
            "a.md": "# a\n",
        };
        await writeTree(root, initial);
        const trackedFiles = [".editorconfig", ".prettierignore", "a.md"];
        const cacheDir = await makeTempDir("quality-node-cache-");
        const ctx = {
            ...prettierBaseCtx,
            repoRoot: root,
            scratch: { dir: root },
            cacheDir,
        };
        await runNodeStep({
            ctx,
            trackedFiles,
            runner: checkedRunner(new Set()).runner,
        });
        await writeFile(join(root, row.file), row.content);
        const second = checkedRunner(new Set());

        // Act
        await runNodeStep({
            ctx,
            trackedFiles,
            runner: second.runner,
        });

        // Assert
        assert.deepEqual(second.calls, [["a.md"]], "changed input: miss");
    });
}

test("a consumer prettier config with a relative import bypasses the cache", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-cache-bypass-");
    await writeTree(root, {
        "prettier.config.mjs": 'import shared from "./shared.mjs";\nexport default shared;\n',
        "a.md": "# a\n",
    });
    const cacheDir = await makeTempDir("quality-node-cache-");
    const ctx = {
        ...prettierBaseCtx,
        repoRoot: root,
        scratch: { dir: root },
        cacheDir,
    };
    const notes: string[] = [];

    // Arrange — both runs take the uncached consumer-config path
    const first = checkedRunner(new Set());
    const second = checkedRunner(new Set());

    // Act
    await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["prettier.config.mjs", "a.md"],
        runner: first.runner,
    });

    // Assert
    assert.equal(first.calls.length, 1, "each run still spawns");

    // Act — second run
    await runNodeStep({
        ctx: { ...ctx, notify: (line) => notes.push(line) },
        trackedFiles: ["prettier.config.mjs", "a.md"],
        runner: second.runner,
    });

    // Assert
    assert.equal(second.calls.length, 1, "each run still spawns");

    // Assert
    assert.deepEqual(notes, [], "no cache metric when bypassed");
});
