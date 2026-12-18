// Tests for lib/run-record.mts: the last --timings run record persisted on
// the gate's own cache volume so `defined reflect` can report its measurements.
// Run: node --test runtime/lib/run-record.test.mts

import assert from "node:assert/strict";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import {
    readLatestRunRecord,
    readRunRecord,
    saveRunRecord,
} from "./run-record.mts";

afterEach(cleanupTempDirs);

test("saveRunRecord_writesTheVerbRecordIntoTheDirectory", async () => {
    // Arrange
    const dir = await makeTempDir();

    // Act
    await saveRunRecord({
        dir,
        verb: "comply",
        text: 'defined: timing comply total 10ms\n{"status":"compliant"}\n',
    });

    // Assert
    assert.equal(
        await readFile(join(dir, "run-comply.log"), "utf8"),
        'defined: timing comply total 10ms\n{"status":"compliant"}\n',
    );
});

test("saveRunRecord_keepsEachVerbInItsOwnRecord", async () => {
    // Arrange
    const dir = await makeTempDir();
    await saveRunRecord({ dir, verb: "comply", text: "comply\n" });

    // Act
    await saveRunRecord({ dir, verb: "scan", text: "scan\n" });

    // Assert
    assert.equal(await readRunRecord({ dir, verb: "comply" }), "comply\n");
    assert.equal(await readRunRecord({ dir, verb: "scan" }), "scan\n");
});

test("saveRunRecord_whenTheDirectoryIsAbsent_createsIt", async () => {
    // Arrange
    const root = await makeTempDir();
    const dir = join(root, "cache", "defined");

    // Act
    await saveRunRecord({ dir, verb: "verify", text: "verify\n" });

    // Assert
    assert.equal(
        await readFile(join(dir, "run-verify.log"), "utf8"),
        "verify\n",
    );
});

test("saveRunRecord_aSecondRun_replacesTheEarlierRecord", async () => {
    // Arrange
    const dir = await makeTempDir();
    await saveRunRecord({ dir, verb: "comply", text: "first\n" });

    // Act
    await saveRunRecord({ dir, verb: "comply", text: "second\n" });

    // Assert
    assert.equal(await readRunRecord({ dir, verb: "comply" }), "second\n");
});

test("readRunRecord_afterSave_returnsTheExactText", async () => {
    // Arrange
    const dir = await makeTempDir();
    const text = 'defined: identity sha=abc host=h\n{"status":"compliant"}';
    await saveRunRecord({ dir, verb: "comply", text });

    // Act
    const record = await readRunRecord({ dir, verb: "comply" });

    // Assert
    assert.equal(record, text);
});

test("readRunRecord_whenNoRecordExists_returnsNull", async () => {
    // Arrange
    const dir = await makeTempDir();

    // Act
    const record = await readRunRecord({ dir, verb: "comply" });

    // Assert
    assert.equal(record, null);
});

test("readRunRecord_whenTheRecordPathIsNotAFile_rejects", async () => {
    // Arrange — a directory named like the record is an unreadable record, not absence.
    const dir = await makeTempDir();
    await mkdir(join(dir, "run-comply.log"));

    // Act & Assert
    await assert.rejects(readRunRecord({ dir, verb: "comply" }));
});

test("saveRunRecord_whenTheDirectoryIsAFile_rejects", async () => {
    // Arrange — the caller swallows this so a run never fails on its record.
    const dir = await makeTempDir();
    const blocker = join(dir, "not-a-directory");
    await writeFile(blocker, "x");

    // Act & Assert
    await assert.rejects(
        saveRunRecord({ dir: blocker, verb: "comply", text: "x\n" }),
    );
});

test("saveRunRecord_whenTheTempPathIsBlocked_keepsTheEarlierRecord", async () => {
    // Arrange — a write that cannot stage must not truncate the committed record.
    const dir = await makeTempDir();
    await saveRunRecord({ dir, verb: "comply", text: "first\n" });
    await mkdir(join(dir, "run-comply.log.tmp"));

    // Act
    await assert.rejects(
        saveRunRecord({ dir, verb: "comply", text: "second\n" }),
    );

    // Assert
    assert.equal(await readRunRecord({ dir, verb: "comply" }), "first\n");
});

test("saveRunRecord_whenRenameFails_cleansUpTheTempFile", async () => {
    // Arrange — the committed path is a directory, so rename cannot replace it.
    const dir = await makeTempDir();
    await mkdir(join(dir, "run-comply.log"));

    // Act
    await assert.rejects(
        saveRunRecord({ dir, verb: "comply", text: "second\n" }),
    );

    // Assert
    await assert.rejects(readFile(join(dir, "run-comply.log.tmp"), "utf8"));
});

test("readLatestRunRecord_picksTheNewestAcrossVerbs", async () => {
    // Arrange — comply is first in lookup order but verify is the later run.
    const dir = await makeTempDir();
    await saveRunRecord({ dir, verb: "comply", text: "comply\n" });
    await saveRunRecord({ dir, verb: "verify", text: "verify\n" });
    await utimes(join(dir, "run-comply.log"), 100, 100);
    await utimes(join(dir, "run-verify.log"), 200, 200);

    // Act
    const latest = await readLatestRunRecord({
        dir,
        verbs: ["comply", "verify", "scan"],
    });

    // Assert
    assert.deepEqual(latest, { verb: "verify", text: "verify\n" });
});

test("readLatestRunRecord_whenNoRecordExists_returnsNull", async () => {
    // Arrange
    const dir = await makeTempDir();

    // Act
    const latest = await readLatestRunRecord({
        dir,
        verbs: ["comply", "verify", "scan"],
    });

    // Assert
    assert.equal(latest, null);
});

test("readLatestRunRecord_whenTheNewestPathIsUnreadable_rejects", async () => {
    // Arrange — a broken record must fail loudly rather than fall back to an older one.
    const dir = await makeTempDir();
    await saveRunRecord({ dir, verb: "comply", text: "comply\n" });
    await mkdir(join(dir, "run-verify.log"));

    // Act & Assert
    await assert.rejects(
        readLatestRunRecord({ dir, verbs: ["comply", "verify"] }),
    );
});

test("readLatestRunRecord_whenTheDirectoryIsAFile_rejects", async () => {
    // Arrange — a stat failure other than absence is a broken cache, not empty.
    const dir = await makeTempDir();
    const blocker = join(dir, "not-a-directory");
    await writeFile(blocker, "x");

    // Act & Assert
    await assert.rejects(
        readLatestRunRecord({ dir: blocker, verbs: ["comply"] }),
    );
});
