// Tests for lib/node-packages.mts: package resolution and dependency restore
// shared by the node-deps and node-checks steps. Runner and existsSync
// injected; no host binaries needed.
// Run: node --test runtime/lib/node-packages.test.mts

import assert from "node:assert/strict";
import {
    appendFileSync,
    cpSync,
    existsSync,
    rmSync,
    symlinkSync,
    writeFileSync,
    type PathLike,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import {
    defaultInstall,
    restoreNodePackages,
    runWithLocalBin,
} from "./node-packages.mts";
import {
    cleanupTempDirs,
    fakeRunner,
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

test("runWithLocalBin merges an env overlay and keeps the local bins ahead of PATH", async () => {
    // Arrange
    const pkg = await makeTempDir("quality-node-bin-");
    const { runner, calls } = recordingRunner();

    // Act
    await runWithLocalBin({
        runner,
        packageDir: pkg,
        workingRoot: pkg,
        command: "eslint .",
        env: { DEFINED_ESLINT_COMPLEXITY_MAX: "12" },
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.env?.DEFINED_ESLINT_COMPLEXITY_MAX, "12");
    assert.equal(
        calls[0]!.env?.PATH?.startsWith(join(pkg, "node_modules", ".bin")),
        true,
        "the package's local binaries stay ahead of PATH",
    );
});

// Why use ambient-environment here: the test verifies the fallback when PATH is unset, so it must remove and restore it
test("runWithLocalBin treats an unset PATH as empty", async () => {
    // Arrange
    const pkg = await makeTempDir("quality-node-bin-");
    const { runner, calls } = recordingRunner();
    const previousPath = process.env.PATH;
    delete process.env.PATH;
    try {
        // Act
        await runWithLocalBin({
            runner,
            packageDir: pkg,
            workingRoot: pkg,
            command: "eslint .",
        });
    } finally {
        process.env.PATH = previousPath;
    }

    // Assert
    assert.equal(
        calls[0]!.env?.PATH,
        [
            join(pkg, "node_modules", ".bin"),
            join(pkg, "node_modules", ".bin"),
            "",
        ].join(":"),
    );
});

test("defaultInstall picks the lockfile's package manager, npm as fallback", () => {
    // Arrange
    const existsIn = (present: string[]) => (path: PathLike) =>
        present.some((p) => String(path).endsWith(p));
    const cases = [
        { present: ["package-lock.json"], expected: "npm ci" },
        {
            present: ["yarn.lock"],
            expected: "yarn install --frozen-lockfile",
        },
        {
            present: ["pnpm-lock.yaml"],
            expected: "pnpm install --frozen-lockfile",
        },
        { present: [], expected: "npm install" },
    ];

    // Act
    const installs = cases.map(({ present }) =>
        defaultInstall({ packageDir: "/pkg", exists: existsIn(present) }),
    );

    // Assert
    assert.deepEqual(
        installs,
        cases.map(({ expected }) => expected),
    );
});

test("restoreNodePackages restores each distinct directory once", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-packages-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: root,
        trackedFiles: ["package.json"],
        packages: [{ dir: "" }, { dir: "" }],
        runner,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.at(-1), root);
});

test("restoreNodePackages reports a missing manifest and installs nothing", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-packages-");
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: root,
        trackedFiles: ["package.json"],
        packages: [{ dir: "" }],
        runner,
    });

    // Assert
    assert.deepEqual(result.failures, ["no package.json at ."]);
    assert.equal(result.restored, 0);
    assert.equal(calls.length, 0);
});

// --- Warm-tree reuse in the no-fix scratch (#67) -----------------------------
// A frozen-lockfile install is deterministic: identical manifest + lockfile
// bytes must produce the identical tree, so the repo's warm tree can be
// copied into the scratch instead of reinstalling it. Arbitrary install
// commands and the no-lockfile `npm install` fallback are nondeterministic
// and never reuse.

const MANIFEST = '{"name":"bench","private":true}\n';
const LOCKFILE = '{"lockfileVersion":3,"packages":{}}\n';

async function warmFixture({
    repoTree = true,
    lockfile = LOCKFILE,
}: {
    repoTree?: boolean | "empty";
    lockfile?: string;
} = {}): Promise<{ repo: string; scratch: string }> {
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    const repoFiles: Record<string, string> = {
        "package.json": MANIFEST,
        "package-lock.json": lockfile,
    };
    if (repoTree === "empty") {
        await mkdir(join(repo, "node_modules"), { recursive: true });
    } else if (repoTree) {
        repoFiles["node_modules/.warm"] = "warm tree\n";
    }
    await writeTree(repo, repoFiles);
    await writeTree(scratch, {
        "package.json": MANIFEST,
        "package-lock.json": LOCKFILE,
    });
    return { repo, scratch };
}

test("restoreNodePackages copies a matching warm tree instead of installing", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 0, reused: 1 });
    assert.equal(calls.length, 0);
    assert.equal(existsSync(join(scratch, "node_modules/.warm")), true);
});

test("restoreNodePackages reinstalls when the working lockfile is absent", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    rmSync(join(scratch, "package-lock.json"));
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages reports an unresolvable package directory", async () => {
    // Arrange
    const root = await makeTempDir("quality-node-packages-");
    await writeTree(root, { "package.json": "{}\n" });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: root,
        trackedFiles: ["lib/main.mts"],
        packages: [{}],
        runner,
    });

    // Assert
    assert.deepEqual(result, {
        failures: ["no tracked package.json found"],
        restored: 0,
        reused: 0,
    });
    assert.equal(calls.length, 0);
});

test("restoreNodePackages reinstalls when the warm lockfile differs", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({
        lockfile: '{"lockfileVersion":3,"packages":{"stale":{}}}\n',
    });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages reinstalls when no warm tree exists", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: false });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages reinstalls when the warm tree is empty", async () => {
    // Arrange — a cold named volume mounts an empty node_modules, not no tree
    // at all, so an empty tree must never count as warm.
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages falls back to an install when the copy fails", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        copyFn: () => {
            throw new Error("source vanished mid-copy");
        },
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages discards a warm copy that changes mid-copy", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);
    const source = join(repo, "node_modules/.warm");
    let destinationPresentAtInstall: boolean | null = null;
    const checkingRunner: typeof runner = async (input) => {
        destinationPresentAtInstall = existsSync(join(scratch, "node_modules"));
        return runner(input);
    };
    let first = true;
    const copyFn: typeof cpSync = (from, to) => {
        cpSync(from, to, { recursive: true });
        if (first) {
            first = false;
            appendFileSync(source, "rebuilt under the copy\n");
        }
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner: checkingRunner,
        warmRoot: repo,
        copyFn,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
    assert.equal(destinationPresentAtInstall, false);
});

test("restoreNodePackages discards a warm copy that gains an entry mid-copy", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);
    let first = true;
    const copyFn: typeof cpSync = (from, to) => {
        cpSync(from, to, { recursive: true });
        if (first) {
            first = false;
            writeFileSync(join(repo, "node_modules/added.js"), "new\n");
        }
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        copyFn,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages never reuses a symlinked warm tree", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: false });
    const store = await makeTempDir("quality-node-packages-store-");
    await writeTree(store, { ".warm": "warm tree\n" });
    symlinkSync(store, join(repo, "node_modules"), "dir");
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages never reuses a declared install command", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "", install: "npm ci" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages does not reuse the no-lockfile npm install fallback", async () => {
    // Arrange
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    await writeTree(repo, {
        "package.json": MANIFEST,
        "node_modules/.warm": "warm tree\n",
    });
    await writeTree(scratch, { "package.json": MANIFEST });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages skips the install when the working root is the warm root", async () => {
    // Arrange
    const repo = await makeTempDir("quality-node-packages-");
    await writeTree(repo, {
        "package.json": MANIFEST,
        "package-lock.json": LOCKFILE,
        "node_modules/.warm": "warm tree\n",
    });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: repo,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 0, reused: 1 });
    assert.equal(calls.length, 0);
});

test("restoreNodePackages counts install:false as neither restored nor reused", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "", install: false }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 0, reused: 0 });
    assert.equal(calls.length, 0);
});
