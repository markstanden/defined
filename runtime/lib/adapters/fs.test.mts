// Tests for runtime/lib/adapters/fs.mts: the FileSystem port and node adapter.
// Run: node --test runtime/lib/adapters/fs.test.mts

import assert from "node:assert/strict";
import {
    existsSync as fsExistsSync,
    lstatSync,
    mkdirSync,
    readFileSync as fsReadFileSync,
    readlinkSync,
    statSync,
    symlinkSync,
    writeFileSync as fsWriteFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../../test-helpers.mts";
import {
    copySync,
    copyTreeSync,
    createTextSync,
    existsSync,
    isFileSync,
    list,
    lstatSync as adapterLstatSync,
    makeTempDir as makeAdapterTempDir,
    makeTempDirSync,
    mkdir,
    mkdirSync as adapterMkdirSync,
    readBytesSync,
    readdirSync as adapterReaddirSync,
    readText,
    readTextSync,
    removeFile,
    removeTree,
    removeTreeSync,
    rename,
    renameSync as adapterRenameSync,
    stat as adapterStat,
    statSync as adapterStatSync,
    unlinkSync as adapterUnlinkSync,
    utimesSync as adapterUtimesSync,
    writeText,
    writeTextSync,
} from "./fs.mts";

afterEach(cleanupTempDirs);

test("writeText writes UTF-8 text to the path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-write-");
    const path = join(root, "a.txt");

    // Act
    await writeText({ path, text: "hello\n" });

    // Assert
    assert.equal(fsReadFileSync(path, "utf8"), "hello\n");
});

test("readText returns the file's UTF-8 text", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-read-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    const text = await readText({ path });

    // Assert
    assert.equal(text, "hello\n");
});

test("writeTextSync writes text to the path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-write-sync-");
    const path = join(root, "a.txt");

    // Act
    writeTextSync({ path, text: "sync\n" });

    // Assert
    assert.equal(fsReadFileSync(path, "utf8"), "sync\n");
});

test("createTextSync creates a new file", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-create-");
    const path = join(root, "a.txt");

    // Act
    createTextSync({ path, text: "hello\n" });

    // Assert
    assert.equal(fsReadFileSync(path, "utf8"), "hello\n");
});

test("createTextSync refuses an existing path without changing its content", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-create-existing-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "old\n");

    // Act
    assert.throws(() => createTextSync({ path, text: "new\n" }), {
        code: "EEXIST",
    });

    // Assert
    assert.equal(fsReadFileSync(path, "utf8"), "old\n");
});

test("readTextSync returns the file's text", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-read-sync-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "sync\n");

    // Act
    const text = readTextSync({ path });

    // Assert
    assert.equal(text, "sync\n");
});

test("readBytesSync returns the file's raw bytes", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-bytes-");
    const path = join(root, "a.bin");
    fsWriteFileSync(path, Buffer.from([0, 255, 65]));

    // Act
    const bytes = readBytesSync({ path });

    // Assert
    assert.deepEqual(bytes, Buffer.from([0, 255, 65]));
});

test("existsSync reports an existing path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-exists-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    const exists = existsSync({ path });

    // Assert
    assert.equal(exists, true);
});

test("existsSync reports a missing path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-missing-");
    const path = join(root, "missing.txt");

    // Act
    const exists = existsSync({ path });

    // Assert
    assert.equal(exists, false);
});

test("isFileSync reports a regular file", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-file-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    const isFile = isFileSync({ path });

    // Assert
    assert.equal(isFile, true);
});

test("isFileSync rejects a directory", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-dir-");
    const path = join(root, "sub");
    mkdirSync(path);

    // Act
    const isFile = isFileSync({ path });

    // Assert
    assert.equal(isFile, false);
});

test("isFileSync rejects a missing path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-no-file-");
    const path = join(root, "missing.txt");

    // Act
    const isFile = isFileSync({ path });

    // Assert
    assert.equal(isFile, false);
});

test("mkdir creates missing parent directories", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-mkdir-");
    const path = join(root, "a", "b");

    // Act
    await mkdir({ path });

    // Assert
    assert.equal(statSync(path).isDirectory(), true);
});

test("mkdirSync creates missing parent directories", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-mkdir-sync-");
    const path = join(root, "a", "b");

    // Act
    adapterMkdirSync({ path });

    // Assert
    assert.equal(statSync(path).isDirectory(), true);
});

test("lstatSync reports a symlink without following it", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-lstat-");
    mkdirSync(join(root, "target"));
    const link = join(root, "link");
    symlinkSync("target", link);

    // Act
    const stats = adapterLstatSync({ path: link });

    // Assert
    assert.deepEqual(
        {
            isDirectory: stats.isDirectory(),
            isSymbolicLink: stats.isSymbolicLink(),
        },
        { isDirectory: false, isSymbolicLink: true },
    );
});

test("stat reports a file's metadata", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-stat-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    const stats = await adapterStat({ path });

    // Assert
    assert.deepEqual(
        { isFile: stats.isFile(), size: stats.size },
        { isFile: true, size: 6 },
    );
});

test("statSync reports a file's metadata", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-stat-sync-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    const stats = adapterStatSync({ path });

    // Assert
    assert.deepEqual(
        { isFile: stats.isFile(), size: stats.size },
        { isFile: true, size: 6 },
    );
});

test("statSync follows a symlink to its target", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-stat-sync-link-");
    const target = join(root, "a.txt");
    const link = join(root, "link.txt");
    fsWriteFileSync(target, "hello\n");
    symlinkSync("a.txt", link);

    // Act
    const stats = adapterStatSync({ path: link });

    // Assert
    assert.deepEqual(
        { isFile: stats.isFile(), size: stats.size },
        { isFile: true, size: 6 },
    );
});

test("rename moves a file to the destination", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-rename-");
    const from = join(root, "from.txt");
    const to = join(root, "to.txt");
    fsWriteFileSync(from, "hello\n");

    // Act
    await rename({ from, to });

    // Assert
    assert.deepEqual(
        { fromExists: fsExistsSync(from), toText: fsReadFileSync(to, "utf8") },
        { fromExists: false, toText: "hello\n" },
    );
});

test("renameSync moves a file to the destination", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-rename-sync-");
    const from = join(root, "from.txt");
    const to = join(root, "to.txt");
    fsWriteFileSync(from, "hello\n");

    // Act
    adapterRenameSync({ from, to });

    // Assert
    assert.deepEqual(
        { fromExists: fsExistsSync(from), toText: fsReadFileSync(to, "utf8") },
        { fromExists: false, toText: "hello\n" },
    );
});

test("readdirSync returns each entry name", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-readdir-sync-");
    mkdirSync(join(root, "sub"));
    fsWriteFileSync(join(root, "a.txt"), "hello\n");

    // Act
    const names = adapterReaddirSync({ path: root });

    // Assert
    assert.deepEqual([...names].sort(), ["a.txt", "sub"]);
});

test("list returns each entry's name and kind", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-list-");
    mkdirSync(join(root, "sub"));
    fsWriteFileSync(join(root, "a.txt"), "hello\n");

    // Act
    const entries = await list({ path: root });

    // Assert
    assert.deepEqual(
        [...entries].sort((left, right) => (left.name < right.name ? -1 : 1)),
        [
            { name: "a.txt", isDirectory: false, isFile: true },
            { name: "sub", isDirectory: true, isFile: false },
        ],
    );
});

test("makeTempDir creates a directory under the parent with the prefix", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-temp-");

    // Act
    const dir = await makeAdapterTempDir({ parent: root, prefix: "work-" });

    // Assert
    assert.equal(dirname(dir), root);
    assert.match(basename(dir), /^work-/u);
    assert.equal(statSync(dir).isDirectory(), true);
});

test("makeTempDirSync creates a directory under the parent with the prefix", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-temp-sync-");

    // Act
    const dir = makeTempDirSync({ parent: root, prefix: "work-" });

    // Assert
    assert.equal(dirname(dir), root);
    assert.match(basename(dir), /^work-/u);
    assert.equal(statSync(dir).isDirectory(), true);
});

test("removeFile removes an existing file", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-remove-file-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    await removeFile({ path });

    // Assert
    assert.equal(fsExistsSync(path), false);
});

test("removeFile tolerates a missing path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-remove-file-missing-");
    const path = join(root, "missing.txt");

    // Act & Assert
    await assert.doesNotReject(() => removeFile({ path }));
});

test("unlinkSync removes an existing file", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-unlink-sync-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");

    // Act
    adapterUnlinkSync({ path });

    // Assert
    assert.equal(fsExistsSync(path), false);
});

test("unlinkSync rejects a missing path", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-unlink-sync-missing-");
    const path = join(root, "missing.txt");

    // Act & Assert
    assert.throws(() => adapterUnlinkSync({ path }), { code: "ENOENT" });
});

test("removeTree removes a nested directory tree", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-remove-");
    const dir = join(root, "work");
    mkdirSync(join(dir, "nested"), { recursive: true });
    fsWriteFileSync(join(dir, "nested", "a.txt"), "hello\n");

    // Act
    await removeTree({ path: dir });

    // Assert
    assert.equal(fsExistsSync(dir), false);
});

test("removeTreeSync removes a nested directory tree", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-remove-sync-");
    const dir = join(root, "work");
    mkdirSync(join(dir, "nested"), { recursive: true });
    fsWriteFileSync(join(dir, "nested", "a.txt"), "hello\n");

    // Act
    removeTreeSync({ path: dir });

    // Assert
    assert.equal(fsExistsSync(dir), false);
});

test("copySync copies a file to the destination", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-copy-sync-");
    const from = join(root, "from.txt");
    const to = join(root, "to.txt");
    fsWriteFileSync(from, "hello\n");

    // Act
    copySync({ from, to });

    // Assert
    assert.deepEqual(
        {
            fromText: fsReadFileSync(from, "utf8"),
            toText: fsReadFileSync(to, "utf8"),
        },
        { fromText: "hello\n", toText: "hello\n" },
    );
});

test("utimesSync sets the supplied timestamps", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-utimes-");
    const path = join(root, "a.txt");
    fsWriteFileSync(path, "hello\n");
    const atime = new Date("2026-01-01T00:00:00.000Z");
    const mtime = new Date("2026-01-02T03:04:05.000Z");

    // Act
    adapterUtimesSync({ path, atime, mtime });

    // Assert
    assert.equal(statSync(path).atime.toISOString(), atime.toISOString());
    assert.equal(statSync(path).mtime.toISOString(), mtime.toISOString());
});

test("copyTreeSync copies nested tree contents", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-copy-");
    const from = join(root, "from");
    const to = join(root, "to");
    mkdirSync(join(from, "nested"), { recursive: true });
    fsWriteFileSync(join(from, "nested", "a.txt"), "hello\n");

    // Act
    copyTreeSync({ from, to });

    // Assert
    assert.equal(
        fsReadFileSync(join(to, "nested", "a.txt"), "utf8"),
        "hello\n",
    );
});

test("copyTreeSync preserves a symlink verbatim", async () => {
    // Arrange
    const root = await makeTempDir("adapters-fs-copy-link-");
    const from = join(root, "from");
    const to = join(root, "to");
    mkdirSync(join(from, "nested"), { recursive: true });
    fsWriteFileSync(join(from, "nested", "a.txt"), "hello\n");
    symlinkSync("nested/a.txt", join(from, "link"));

    // Act
    copyTreeSync({ from, to });

    // Assert
    assert.equal(lstatSync(join(to, "link")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(to, "link")), "nested/a.txt");
});
