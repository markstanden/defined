// Tests for runtime/lib/fs.mts: thin fs facade re-exported for the steps.
// Run: node --test runtime/lib/fs.test.mts

import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import {
    cpSync,
    existsSync,
    mkdtemp,
    mkdtempSync,
    readdir,
    readFile,
    readFileSync,
    rm,
    rmSync,
    statSync,
    writeFile,
    writeFileSync,
} from "./fs.mts";

afterEach(cleanupTempDirs);

test("async fs facade reads back a written file", async () => {
    // Arrange
    const base = await makeTempDir("quality-fs-adapter-async-");
    const dir = await mkdtemp(join(base, "work-"));
    const file = join(dir, "a.txt");
    try {
        // Act
        await writeFile(file, "hello\n");

        // Assert
        assert.equal(await readFile(file, "utf8"), "hello\n");
        assert.equal(existsSync(file), true);
        assert.equal(statSync(file).isFile(), true);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("fs facade copies a file with its contents", async () => {
    // Arrange
    const base = await makeTempDir("quality-fs-adapter-copy-");
    const dir = await mkdtemp(join(base, "work-"));
    const file = join(dir, "a.txt");
    const copy = join(dir, "b.txt");
    await writeFile(file, "hello\n");
    try {
        // Act
        cpSync(file, copy);

        // Assert
        assert.deepEqual(await readdir(dir), ["a.txt", "b.txt"]);
        assert.equal(await readFile(copy, "utf8"), "hello\n");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("async fs facade removes a file", async () => {
    // Arrange
    const base = await makeTempDir("quality-fs-adapter-rm-");
    const dir = await mkdtemp(join(base, "work-"));
    const file = join(dir, "a.txt");
    await writeFile(file, "hello\n");

    // Act
    await rm(file);

    // Assert
    assert.equal(existsSync(file), false);
});

test("sync fs facade reads back a written file", async () => {
    // Arrange
    const base = await makeTempDir("quality-fs-adapter-sync-");
    const dir = mkdtempSync(join(base, "work-"));
    const file = join(dir, "a.txt");
    try {
        // Act
        writeFileSync(file, "sync\n");

        // Assert
        assert.equal(readFileSync(file, "utf8"), "sync\n");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
