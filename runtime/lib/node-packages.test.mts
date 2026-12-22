// Tests for lib/node-packages.mts: package resolution and dependency restore
// shared by the node-deps and node-checks steps. Runner and existsSync
// injected; no host binaries needed.
// Run: node --test runtime/lib/node-packages.test.mts

import assert from "node:assert/strict";
import {
    appendFileSync,
    cpSync,
    existsSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { nodeFs, type FileSystem } from "./adapters/fs.mts";
import {
    defaultInstall,
    restoreNodePackages,
    runWithLocalBin,
    warmTreeIsCurrent,
} from "./node-packages.mts";
import {
    cleanupTempDirs,
    fakeRunner,
    makeTempDir,
    recordingRunner,
} from "../test-helpers.mts";

afterEach(cleanupTempDirs);

type RestoreFsTest = Pick<FileSystem, "existsSync" | "copyTreeSync">;

function fakeFs(overrides: Partial<RestoreFsTest>): RestoreFsTest {
    return { ...nodeFs, ...overrides };
}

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
    const cases = [
        {
            present: ["package-lock.json"],
            expected: "npm ci --no-audit --no-fund",
        },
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
        defaultInstall({
            packageDir: "/pkg",
            fs: fakeFs({
                existsSync: ({ path }) =>
                    present.some((entry) => path.endsWith(entry)),
            }),
        }),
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
const NPM_LOCKFILE = JSON.stringify({
    name: "app",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
        "": { name: "app", version: "1.0.0" },
        "node_modules/a": { version: "1.2.3", integrity: "sha512-a" },
        "node_modules/b": { version: "2.0.0" },
    },
});
const NPM_INSTALLED = JSON.stringify({
    name: "app",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
        "node_modules/a": { version: "1.2.3", integrity: "sha512-a" },
        "node_modules/b": { version: "2.0.0" },
    },
});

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
        repoFiles["node_modules/.package-lock.json"] = lockfile;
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
    assert.equal(existsSync(join(repo, "node_modules")), false);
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

test("restoreNodePackages warms an empty warm volume after a scratch install", async () => {
    // Arrange — the cold volume mounts an empty node_modules.
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "fresh install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert — the next read-only run can reuse the warmed volume.
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(
        readFileSync(join(repo, "node_modules/.warm"), "utf8"),
        "fresh install\n",
    );
    assert.equal(
        readFileSync(join(repo, "node_modules/.package-lock.json"), "utf8"),
        LOCKFILE,
    );
});

test("restoreNodePackages preserves relative symlinks when warming an empty volume", async () => {
    // Arrange — npm links .bin entries relatively; a scratch install's links
    // must stay relative when copied into the reusable volume.
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.package-lock.json": LOCKFILE,
            "node_modules/tool/bin.js": "#!/usr/bin/env node\n",
        });
        await mkdir(join(scratch, "node_modules/.bin"), { recursive: true });
        symlinkSync("../tool/bin.js", join(scratch, "node_modules/.bin/tool"));
        return fake.runner(input);
    };

    // Act
    await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.equal(
        readlinkSync(join(repo, "node_modules/.bin/tool")),
        "../tool/bin.js",
    );
});

test("restoreNodePackages preserves relative symlinks when reusing a warm tree", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture();
    await writeTree(repo, {
        "node_modules/tool/bin.js": "#!/usr/bin/env node\n",
    });
    await mkdir(join(repo, "node_modules/.bin"), { recursive: true });
    symlinkSync("../tool/bin.js", join(repo, "node_modules/.bin/tool"));
    const { runner } = fakeRunner({}, true);

    // Act
    await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.equal(
        readlinkSync(join(scratch, "node_modules/.bin/tool")),
        "../tool/bin.js",
    );
});

test("restoreNodePackages removes a partial warm copy after a scratch install fails mid-copy", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "fresh install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };
    const fs = fakeFs({
        copyTreeSync: ({ from, to }) => {
            cpSync(from, to, { recursive: true });
            throw new Error("disk full");
        },
    });

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        fs,
    });

    // Assert — a half-filled volume must not look like a warm tree.
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.deepEqual(readdirSync(join(repo, "node_modules")), []);
});

test("restoreNodePackages tolerates a warm volume vanishing during cleanup", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "fresh install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };
    const fs = fakeFs({
        copyTreeSync: ({ to }) => {
            rmSync(dirname(to), { recursive: true, force: true });
            throw new Error("volume gone");
        },
    });

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        fs,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(existsSync(join(repo, "node_modules")), false);
});

test("restoreNodePackages does not warm an empty warm volume for a declared install command", async () => {
    // Arrange — only an auto-detected frozen-lockfile install is reusable.
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "custom install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "", install: "npm ci --ignore-scripts" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.deepEqual(readdirSync(join(repo, "node_modules")), []);
});

test("restoreNodePackages does not warm an empty warm volume for the no-lockfile fallback", async () => {
    // Arrange
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    await writeTree(repo, { "package.json": MANIFEST });
    await mkdir(join(repo, "node_modules"), { recursive: true });
    await writeTree(scratch, { "package.json": MANIFEST });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, { "node_modules/.warm": "npm install\n" });
        return fake.runner(input);
    };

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
    assert.deepEqual(readdirSync(join(repo, "node_modules")), []);
});

test("restoreNodePackages does not warm an empty warm volume for a yarn lockfile", async () => {
    // Arrange — warm reuse cannot validate a yarn tree, so it must not warm one.
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    await writeTree(repo, {
        "package.json": MANIFEST,
        "yarn.lock": "yarn lockfile v1\n",
    });
    await mkdir(join(repo, "node_modules"), { recursive: true });
    await writeTree(scratch, {
        "package.json": MANIFEST,
        "yarn.lock": "yarn lockfile v1\n",
    });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, { "node_modules/.warm": "yarn install\n" });
        return fake.runner(input);
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "yarn.lock"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.deepEqual(readdirSync(join(repo, "node_modules")), []);
});

test("restoreNodePackages leaves a non-empty warm volume untouched after a scratch install", async () => {
    // Arrange — a stale non-empty volume is not overwritten by a cold run.
    const { repo, scratch } = await warmFixture({
        lockfile: '{"lockfileVersion":3,"packages":{"stale":{}}}\n',
    });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "fresh install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };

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
    assert.equal(
        readFileSync(join(repo, "node_modules/.warm"), "utf8"),
        "warm tree\n",
    );
});

test("restoreNodePackages leaves a nested package's install out of the warm volume", async () => {
    // Arrange
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    await writeTree(repo, {
        "lib/package.json": MANIFEST,
        "lib/package-lock.json": LOCKFILE,
    });
    await writeTree(scratch, {
        "lib/package.json": MANIFEST,
        "lib/package-lock.json": LOCKFILE,
    });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "lib/node_modules/.warm": "fresh install\n",
        });
        return fake.runner(input);
    };

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["lib/package.json", "lib/package-lock.json"],
        packages: [{ dir: "lib" }],
        runner,
        warmRoot: repo,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(existsSync(join(repo, "lib/node_modules")), false);
});

test("restoreNodePackages tolerates a failed warm copy after a scratch install", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: "empty" });
    const fake = fakeRunner({}, true);
    const runner: typeof import("../../lib/proc.mts").run = async (input) => {
        await writeTree(scratch, {
            "node_modules/.warm": "fresh install\n",
            "node_modules/.package-lock.json": LOCKFILE,
        });
        return fake.runner(input);
    };
    const attempts: Array<{ from: string; to: string }> = [];
    const fs = fakeFs({
        copyTreeSync: ({ from, to }) => {
            attempts.push({ from, to });
            throw new Error("read-only volume");
        },
    });

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        fs,
    });

    // Assert — a warming failure is never a restore failure.
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(attempts.length, 1);
    assert.equal(
        attempts[0]!.from.startsWith(join(scratch, "node_modules")),
        true,
    );
    assert.equal(attempts[0]!.to.startsWith(join(repo, "node_modules")), true);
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
        fs: fakeFs({
            copyTreeSync: () => {
                throw new Error("source vanished mid-copy");
            },
        }),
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
    const fs = fakeFs({
        copyTreeSync: ({ from, to }) => {
            cpSync(from, to, { recursive: true });
            if (first) {
                first = false;
                appendFileSync(source, "rebuilt under the copy\n");
            }
        },
    });

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner: checkingRunner,
        warmRoot: repo,
        fs,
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
    const fs = fakeFs({
        copyTreeSync: ({ from, to }) => {
            cpSync(from, to, { recursive: true });
            if (first) {
                first = false;
                writeFileSync(join(repo, "node_modules/added.js"), "new\n");
            }
        },
    });

    // Act
    const result = await restoreNodePackages({
        workingRoot: scratch,
        trackedFiles: ["package.json", "package-lock.json"],
        packages: [{ dir: "" }],
        runner,
        warmRoot: repo,
        fs,
    });

    // Assert
    assert.deepEqual(result, { failures: [], restored: 1, reused: 0 });
    assert.equal(calls.length, 1);
});

test("restoreNodePackages never reuses a symlinked warm tree", async () => {
    // Arrange
    const { repo, scratch } = await warmFixture({ repoTree: false });
    const store = await makeTempDir("quality-node-packages-store-");
    await writeTree(store, {
        ".warm": "warm tree\n",
        ".package-lock.json": LOCKFILE,
    });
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
        "node_modules/.package-lock.json": LOCKFILE,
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

test("restoreNodePackages reinstalls when the warm tree misses a lockfile package", async () => {
    // Arrange — the installed tree's hidden lockfile omits package b.
    const repo = await makeTempDir("quality-node-packages-");
    const scratch = await makeTempDir("quality-node-packages-");
    await writeTree(repo, {
        "package.json": MANIFEST,
        "package-lock.json": NPM_LOCKFILE,
        "node_modules/.package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
                "node_modules/a": {
                    version: "1.2.3",
                    integrity: "sha512-a",
                },
            },
        }),
    });
    await writeTree(scratch, {
        "package.json": MANIFEST,
        "package-lock.json": NPM_LOCKFILE,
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

test("warmTreeIsCurrent accepts an npm tree with matching versions and integrities", async () => {
    // Arrange
    const root = await makeTempDir("quality-warm-current-");
    await writeTree(root, {
        "package-lock.json": NPM_LOCKFILE,
        "node_modules/.package-lock.json": NPM_INSTALLED,
    });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "package-lock.json" }),
        true,
    );
});

test("warmTreeIsCurrent accepts an npm tree that omits a skipped optional package", async () => {
    // Arrange — platform-specific optional dependencies stay in the tracked
    // lockfile but are absent from the installed tree on this host.
    const root = await makeTempDir("quality-warm-optional-");
    await writeTree(root, {
        "package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
                "": { name: "app", version: "1.0.0" },
                "node_modules/a": {
                    version: "1.2.3",
                    integrity: "sha512-a",
                },
                "node_modules/mac-only": {
                    version: "1.0.0",
                    integrity: "sha512-m",
                    optional: true,
                },
            },
        }),
        "node_modules/.package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
                "node_modules/a": {
                    version: "1.2.3",
                    integrity: "sha512-a",
                },
            },
        }),
    });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "package-lock.json" }),
        true,
    );
});

// Why not use property here: fixed lockfile-mismatch cases, not a generated domain
const NPM_MISMATCHES = [
    {
        name: "a missing lockfile package",
        packages: {
            "node_modules/a": {
                version: "1.2.3",
                integrity: "sha512-a",
            },
        },
    },
    {
        name: "a differing version",
        packages: {
            "node_modules/a": {
                version: "9.9.9",
                integrity: "sha512-a",
            },
            "node_modules/b": { version: "2.0.0" },
        },
    },
    {
        name: "a differing integrity",
        packages: {
            "node_modules/a": {
                version: "1.2.3",
                integrity: "sha512-other",
            },
            "node_modules/b": { version: "2.0.0" },
        },
    },
    {
        name: "an extra installed package",
        packages: {
            "node_modules/a": {
                version: "1.2.3",
                integrity: "sha512-a",
            },
            "node_modules/b": { version: "2.0.0" },
            "node_modules/c": { version: "3.0.0" },
        },
    },
];

for (const row of NPM_MISMATCHES) {
    test(`warmTreeIsCurrent rejects an npm tree with ${row.name}`, async () => {
        // Arrange
        const root = await makeTempDir("quality-warm-mismatch-");
        await writeTree(root, {
            "package-lock.json": NPM_LOCKFILE,
            "node_modules/.package-lock.json": JSON.stringify({
                lockfileVersion: 3,
                packages: row.packages,
            }),
        });

        // Act & Assert
        assert.equal(
            warmTreeIsCurrent({ warmDir: root, lockfile: "package-lock.json" }),
            false,
        );
    });
}

const INVALID_NPM_TREES: Array<{
    name: string;
    files: Record<string, string>;
}> = [
    {
        name: "no hidden lockfile",
        files: { "package-lock.json": NPM_LOCKFILE },
    },
    {
        name: "malformed hidden lockfile",
        files: {
            "package-lock.json": NPM_LOCKFILE,
            "node_modules/.package-lock.json": "not json",
        },
    },
    {
        name: "a malformed tracked lockfile",
        files: {
            "package-lock.json": "not json",
            "node_modules/.package-lock.json": NPM_INSTALLED,
        },
    },
    {
        name: "a non-object packages field",
        files: {
            "package-lock.json": NPM_LOCKFILE,
            "node_modules/.package-lock.json": JSON.stringify({
                lockfileVersion: 3,
                packages: [],
            }),
        },
    },
    {
        name: "a malformed package record",
        files: {
            "package-lock.json": NPM_LOCKFILE,
            "node_modules/.package-lock.json": JSON.stringify({
                lockfileVersion: 3,
                packages: { "node_modules/a": "broken" },
            }),
        },
    },
];

for (const row of INVALID_NPM_TREES) {
    test(`warmTreeIsCurrent rejects an npm tree with ${row.name}`, async () => {
        // Arrange
        const root = await makeTempDir("quality-warm-invalid-");
        await writeTree(root, row.files);

        // Act & Assert
        assert.equal(
            warmTreeIsCurrent({ warmDir: root, lockfile: "package-lock.json" }),
            false,
        );
    });
}

test("warmTreeIsCurrent accepts a pnpm tree whose installed lock matches", async () => {
    // Arrange
    const root = await makeTempDir("quality-warm-pnpm-");
    const lock = "lockfileVersion: '9.0'\nimporters: {}\n";
    await writeTree(root, {
        "pnpm-lock.yaml": lock,
        "node_modules/.pnpm/lock.yaml": lock,
    });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "pnpm-lock.yaml" }),
        true,
    );
});

test("warmTreeIsCurrent rejects a pnpm tree whose installed lock differs", async () => {
    // Arrange
    const root = await makeTempDir("quality-warm-pnpm-");
    await writeTree(root, {
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "node_modules/.pnpm/lock.yaml": "lockfileVersion: '8.0'\n",
    });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "pnpm-lock.yaml" }),
        false,
    );
});

test("warmTreeIsCurrent rejects a pnpm tree with no installed lock", async () => {
    // Arrange
    const root = await makeTempDir("quality-warm-pnpm-");
    await writeTree(root, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "pnpm-lock.yaml" }),
        false,
    );
});

test("warmTreeIsCurrent rejects a yarn tree as unverifiable", async () => {
    // Arrange
    const root = await makeTempDir("quality-warm-yarn-");
    await writeTree(root, { "yarn.lock": "yarn lockfile v1\n" });

    // Act & Assert
    assert.equal(
        warmTreeIsCurrent({ warmDir: root, lockfile: "yarn.lock" }),
        false,
    );
});
