// Tests for lib/git.mts: git-tracked file discovery.
// Run: node --test lib/git.test.mts

import assert from "node:assert/strict";
import {
    chmod,
    mkdir,
    mkdtemp,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { run } from "./proc.mts";
import { absoluteGitDir, trackedFiles } from "./git.mts";

// The gate's read-only verify lends GIT_DIR/GIT_WORK_TREE/GIT_OPTIONAL_LOCKS
// to scratch children; this fixture suite removes them from the test process so
// its git commands target their own temporary repositories.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OPTIONAL_LOCKS"]) {
    delete process.env[key];
}

const tempDirs: string[] = [];

afterEach(async () => {
    await Promise.all(
        tempDirs
            .splice(0)
            .map((dir) => rm(dir, { recursive: true, force: true })),
    );
});

/** Create an isolated git repo with committed/untracked/ignored files. */
async function makeRepo({
    committed,
    untracked,
    ignored,
}: {
    committed?: string[];
    untracked?: string[];
    ignored?: string[];
}): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "quality-git-"));
    tempDirs.push(root);

    await run({
        cmd: "git",
        args: ["init", "-q"],
        cwd: root,
        env: {},
    });
    await writeFile(join(root, ".gitignore"), "*.ignored\n");
    for (const rel of [
        ".gitignore",
        ...(committed ?? []),
        ...(untracked ?? []),
        ...(ignored ?? []),
    ]) {
        if (rel === ".gitignore") continue;
        const abs = join(root, rel);
        await mkdir(join(abs, ".."), { recursive: true });
        await writeFile(abs, "#!/usr/bin/env bash\n");
    }
    if (committed?.length) {
        await run({
            cmd: "git",
            args: ["add", ...committed],
            cwd: root,
            env: {},
        });
        await run({
            cmd: "git",
            args: [
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "init",
            ],
            cwd: root,
            env: {},
        });
    }
    return root;
}

test("trackedFiles lists tracked and untracked-but-not-ignored files", async () => {
    // Arrange
    const root = await makeRepo({ committed: ["a.sh"], untracked: ["b.sh"] });

    // Act & Assert
    assert.deepEqual((await trackedFiles({ repoRoot: root })).sort(), [
        ".gitignore",
        "a.sh",
        "b.sh",
    ]);
});

test("trackedFiles excludes ignored and untracked-but-ignored files", async () => {
    // Arrange
    const root = await makeRepo({
        committed: ["a.sh"],
        ignored: ["gen.ignored"],
    });

    // Act & Assert
    assert.deepEqual((await trackedFiles({ repoRoot: root })).sort(), [
        ".gitignore",
        "a.sh",
    ]);
});

test("trackedFiles drops deleted files and lists symlinks as themselves", async () => {
    // Arrange
    const root = await makeRepo({ committed: ["gone.sh"] });
    await rm(join(root, "gone.sh"));
    await writeFile(join(root, "real.sh"), "x\n");
    await symlink(join(root, "real.sh"), join(root, "link.sh"));
    await run({
        cmd: "git",
        args: ["add", "link.sh"],
        cwd: root,
        env: {},
    });

    // Act
    const files = await trackedFiles({ repoRoot: root });

    // Assert
    assert.equal(files.includes("gone.sh"), false);
    assert.deepEqual(files.sort(), [".gitignore", "link.sh", "real.sh"]);
});

// Why use assertion-in-loop here: the loop asserts each entry of the one
// inventory the call returned, and the failure message names the path.
test("trackedFiles preserves spaces, quotes, tabs, unicode and newlines", async () => {
    // Arrange
    const root = await makeRepo({ committed: ["with space.sh"] });
    const tricky = [
        "quote'name.sh",
        'double"name.sh',
        "tab\tname.sh",
        "unicode-✓-é.sh",
        "line\nbreak.sh",
    ];
    for (const rel of tricky) {
        await writeFile(join(root, rel), "x\n");
    }

    // Act
    const files = await trackedFiles({ repoRoot: root });

    // Assert
    for (const rel of tricky) {
        assert.ok(
            files.includes(rel),
            `${JSON.stringify(rel)} must survive the inventory`,
        );
    }
    assert.ok(files.includes("with space.sh"));
});

test("trackedFiles throws when the git inventory command fails", async () => {
    // Arrange
    // A directory that is not a git repo: git exits non-zero, so the gate must
    // fail loudly rather than treat the empty output as a clean scope.
    const dir = await mkdtemp(join(tmpdir(), "quality-notgit-"));
    tempDirs.push(dir);

    // Act & Assert
    await assert.rejects(
        trackedFiles({ repoRoot: dir }),
        /git ls-files failed/u,
    );
});

test("absoluteGitDir returns the checkout's git dir", async () => {
    // Arrange
    const root = await makeRepo({ committed: ["a.sh"] });

    // Act & Assert
    assert.equal(await absoluteGitDir({ repoRoot: root }), join(root, ".git"));
});

test("absoluteGitDir throws outside a git repository", async () => {
    // Arrange
    const dir = await mkdtemp(join(tmpdir(), "quality-notgit-"));
    tempDirs.push(dir);

    // Act & Assert
    await assert.rejects(
        absoluteGitDir({ repoRoot: dir }),
        /git rev-parse --absolute-git-dir failed/u,
    );
});

async function withFakeGit({
    body,
    run: act,
}: {
    body: string;
    run: () => Promise<unknown>;
}): Promise<unknown> {
    const bin = await mkdtemp(join(tmpdir(), "quality-git-bin-"));
    tempDirs.push(bin);
    const script = join(bin, "git");
    await writeFile(script, `#!/bin/sh\n${body}\n`);
    await chmod(script, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}:${previousPath ?? ""}`;
    try {
        return await act();
    } finally {
        process.env.PATH = previousPath;
    }
}

test("absoluteGitDir reports stdout when a failed git command has no stderr", async () => {
    // Arrange
    const dir = await mkdtemp(join(tmpdir(), "quality-notgit-"));
    tempDirs.push(dir);

    // Act & Assert
    await assert.rejects(
        withFakeGit({
            body: "printf 'stdout detail'; exit 7",
            run: () => absoluteGitDir({ repoRoot: dir }),
        }),
        /git rev-parse --absolute-git-dir failed \(exit 7\): stdout detail/u,
    );
});

test("absoluteGitDir says no output when a failed git command is silent", async () => {
    // Arrange
    const dir = await mkdtemp(join(tmpdir(), "quality-notgit-"));
    tempDirs.push(dir);

    // Act & Assert
    await assert.rejects(
        withFakeGit({
            body: "exit 9",
            run: () => absoluteGitDir({ repoRoot: dir }),
        }),
        /git rev-parse --absolute-git-dir failed \(exit 9\): no output/u,
    );
});
