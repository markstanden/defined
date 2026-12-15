// Tests for lib/lock.mts: the per-checkout comply lock (#75). Real files in a
// temp dir, because the lock's whole job is filesystem atomicity and staleness.
// Run: node --test runtime/lib/lock.test.mts

import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import {
    acquireLock,
    isStale,
    LOCK_FILE,
    type AcquireLockResult,
    type LockInfo,
} from "./lock.mts";

afterEach(cleanupTempDirs);

function info(startedAt: string = new Date().toISOString()): LockInfo {
    return {
        pid: 4321,
        startedAt,
        checkout: "/repo",
        command: "comply",
    };
}

test("one holder excludes a second acquire; release frees the checkout", async () => {
    // Arrange — a temp checkout and one live holder.
    const dir = await makeTempDir("defined-lock-");
    const first = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });
    assert.equal(first.kind, "acquired");
    if (first.kind !== "acquired") {
        return;
    }
    try {
        // Assert — the lock file is on disk while it is held.
        assert.equal(existsSync(join(dir, LOCK_FILE)), true);

        // Act — a second acquire against the held lock.
        const second = acquireLock({
            gitDir: dir,
            info: info(),
            repoRoot: dir,
        });

        // Assert — refused as busy, carrying the holder's details.
        assert.equal(second.kind, "busy");
        if (second.kind !== "busy") {
            return;
        }
        assert.equal(second.lock.command, "comply");
        assert.equal(second.lock.pid, 4321);
    } finally {
        first.handle.release();
    }

    // Assert — release removes the lock file.
    assert.equal(
        existsSync(join(dir, LOCK_FILE)),
        false,
        "release removes the lock file",
    );

    // Act & Assert — the freed checkout can be acquired again.
    const third = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });
    assert.equal(third.kind, "acquired");
    if (third.kind === "acquired") {
        third.handle.release();
    }
});

test("a lock older than the stale window is reclaimed", async () => {
    // Arrange — a lock file dated to the epoch, well past a 1s stale window.
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    writeFileSync(path, JSON.stringify(info("2000-01-01T00:00:00.000Z")));
    utimesSync(path, new Date(0), new Date(0));

    // Act
    const result = acquireLock({
        gitDir: dir,
        info: info(),
        repoRoot: dir,
        staleMs: 1000,
    });

    // Assert
    assert.equal(result.kind, "acquired");
    if (result.kind === "acquired") {
        result.handle.release();
    }
});

test("a malformed lock file is reclaimed rather than trusted", async () => {
    // Arrange — a lock file that is not JSON.
    const dir = await makeTempDir("defined-lock-");
    writeFileSync(join(dir, LOCK_FILE), "not json");

    // Act
    const result = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });

    // Assert
    assert.equal(result.kind, "acquired");
    if (result.kind === "acquired") {
        result.handle.release();
    }
});

test("the holder refreshes the lock mtime so a live run is not reclaimed", async () => {
    // Arrange — a held lock with a 10ms heartbeat.
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    const result = acquireLock({
        gitDir: dir,
        info: info(),
        repoRoot: dir,
        heartbeatMs: 10,
    });
    assert.equal(result.kind, "acquired");
    if (result.kind !== "acquired") {
        return;
    }
    try {
        // Arrange — age the lock to the epoch so only the heartbeat can save it.
        utimesSync(path, new Date(0), new Date(0));

        // Act — let the heartbeat run.
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Assert
        assert.ok(
            statSync(path).mtimeMs > 0,
            "heartbeat should have refreshed the mtime",
        );
    } finally {
        result.handle.release();
    }
});

test("non-object JSON lock bodies are reclaimed", async () => {
    // Arrange
    const bodies = ["null", "[]", '"text"', "42"];
    const results: AcquireLockResult[] = [];

    for (const body of bodies) {
        // Arrange — a lock file whose JSON is valid but not an identity object.
        const dir = await makeTempDir("defined-lock-");
        writeFileSync(join(dir, LOCK_FILE), body);

        // Act
        results.push(acquireLock({ gitDir: dir, info: info(), repoRoot: dir }));
    }

    // Assert
    assert.deepEqual(
        results.map((result) => result.kind),
        bodies.map(() => "acquired"),
    );
    for (const result of results) {
        if (result.kind === "acquired") {
            result.handle.release();
        }
    }
});

test("a lock with a missing or mistyped identity field is reclaimed", async () => {
    // Arrange — one malformed body per identity field.
    const valid = info("2026-01-01T00:00:00.000Z");
    const bodies = [
        { ...valid, pid: "4321" },
        { ...valid, startedAt: 1 },
        { ...valid, checkout: null },
        { ...valid, command: undefined },
    ];
    const results: AcquireLockResult[] = [];

    for (const body of bodies) {
        // Arrange
        const dir = await makeTempDir("defined-lock-");
        writeFileSync(join(dir, LOCK_FILE), JSON.stringify(body));

        // Act
        results.push(acquireLock({ gitDir: dir, info: info(), repoRoot: dir }));
    }

    // Assert
    assert.deepEqual(
        results.map((result) => result.kind),
        bodies.map(() => "acquired"),
    );
    for (const result of results) {
        if (result.kind === "acquired") {
            result.handle.release();
        }
    }
});

test("a non-collision create error propagates instead of retrying", async () => {
    // Arrange — a git dir that does not exist, so the exclusive create fails
    // with ENOENT rather than EEXIST.
    const dir = await makeTempDir("defined-lock-");

    // Act & Assert
    assert.throws(
        () =>
            acquireLock({
                gitDir: join(dir, "missing"),
                info: info(),
                repoRoot: dir,
            }),
        { code: "ENOENT" },
    );
});

test("a lock exactly at the stale boundary is still live", async (t) => {
    // Arrange — a valid lock last touched at the epoch, with the clock frozen
    // at exactly the stale window.
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    writeFileSync(path, JSON.stringify(info("1970-01-01T00:00:00.000Z")));
    utimesSync(path, new Date(0), new Date(0));
    t.mock.timers.enable({ apis: ["Date"], now: 5000 });

    try {
        // Act
        const result = acquireLock({
            gitDir: dir,
            info: info(),
            repoRoot: dir,
            staleMs: 5000,
        });

        // Assert
        assert.equal(result.kind, "busy");
    } finally {
        t.mock.timers.reset();
    }
});

test("busy reports no newer files when the holder's startedAt is malformed", async () => {
    // Arrange — a live holder whose startedAt is a string but not a date.
    const dir = await makeTempDir("defined-lock-");
    const held = acquireLock({
        gitDir: dir,
        info: info("not-a-date"),
        repoRoot: dir,
    });
    assert.equal(held.kind, "acquired");
    if (held.kind !== "acquired") {
        return;
    }
    try {
        writeFileSync(join(dir, "fresh.ts"), "fresh");

        // Act
        const busyResult = acquireLock({
            gitDir: dir,
            info: info(),
            repoRoot: dir,
            files: ["fresh.ts"],
        });

        // Assert
        assert.equal(busyResult.kind, "busy");
        if (busyResult.kind !== "busy") {
            return;
        }
        assert.deepEqual(busyResult.newerThanRun, []);
    } finally {
        held.handle.release();
    }
});

test("a file edited exactly when the run started is not reported newer", async () => {
    // Arrange — a live holder started at epoch second 5.
    const dir = await makeTempDir("defined-lock-");
    const held = acquireLock({
        gitDir: dir,
        info: info("1970-01-01T00:00:05.000Z"),
        repoRoot: dir,
    });
    assert.equal(held.kind, "acquired");
    if (held.kind !== "acquired") {
        return;
    }
    try {
        writeFileSync(join(dir, "exact.ts"), "exact");
        utimesSync(join(dir, "exact.ts"), new Date(5000), new Date(5000));

        // Act
        const busyResult = acquireLock({
            gitDir: dir,
            info: info(),
            repoRoot: dir,
            files: ["exact.ts"],
        });

        // Assert
        assert.equal(busyResult.kind, "busy");
        if (busyResult.kind !== "busy") {
            return;
        }
        assert.deepEqual(busyResult.newerThanRun, []);
    } finally {
        held.handle.release();
    }
});

test("isStale treats a missing lock file as stale", async () => {
    // Arrange
    const dir = await makeTempDir("defined-lock-");

    // Act & Assert
    assert.equal(isStale({ path: join(dir, LOCK_FILE), staleMs: 1000 }), true);
});

test("isStale treats a fresh lock file as live", async () => {
    // Arrange
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    writeFileSync(path, JSON.stringify(info()));

    // Act & Assert
    assert.equal(isStale({ path, staleMs: 60_000 }), false);
});

test("a lock path that cannot be unlinked is reported busy", async () => {
    // Arrange — a directory at the lock path: create collides, unlink fails.
    const dir = await makeTempDir("defined-lock-");
    mkdirSync(join(dir, LOCK_FILE));

    // Act
    const result = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });

    // Assert
    assert.equal(result.kind, "busy");
    if (result.kind !== "busy") {
        return;
    }
    assert.equal(result.lock.command, "comply");
});

test("the heartbeat ignores a lock file that vanished", async (t) => {
    // Arrange — a held lock with a mocked heartbeat timer.
    t.mock.timers.enable({ apis: ["setInterval"] });
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    const result = acquireLock({
        gitDir: dir,
        info: info(),
        repoRoot: dir,
        heartbeatMs: 5,
    });
    assert.equal(result.kind, "acquired");
    if (result.kind !== "acquired") {
        t.mock.timers.reset();
        return;
    }
    try {
        unlinkSync(path);

        // Act — the heartbeat fires after the lock file vanished.
        t.mock.timers.tick(5);

        // Assert — the lost file is not recreated.
        assert.equal(existsSync(path), false);
    } finally {
        result.handle.release();
        t.mock.timers.reset();
    }
});

test("release ignores a lock file that is already gone", async () => {
    // Arrange
    const dir = await makeTempDir("defined-lock-");
    const path = join(dir, LOCK_FILE);
    const result = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });
    assert.equal(result.kind, "acquired");
    if (result.kind !== "acquired") {
        return;
    }
    unlinkSync(path);

    // Act & Assert
    assert.doesNotThrow(() => result.handle.release());
});

test("release is idempotent", async () => {
    // Arrange
    const dir = await makeTempDir("defined-lock-");
    const result = acquireLock({ gitDir: dir, info: info(), repoRoot: dir });
    assert.equal(result.kind, "acquired");
    if (result.kind !== "acquired") {
        return;
    }

    // Act
    for (let call = 0; call < 2; call += 1) {
        result.handle.release();
    }

    // Assert
    assert.equal(existsSync(join(dir, LOCK_FILE)), false);
});

// Why use ambient-clock here: the test models a run that started ten seconds ago, so the current time is the reference under test
test("busy reports git-scope files edited after the run started", async () => {
    // Arrange — a live holder plus git-scope files, one edited before it
    // started and one after.
    const dir = await makeTempDir("defined-lock-");
    const startedAt = new Date(Date.now() - 10_000);
    const held = acquireLock({
        gitDir: dir,
        info: info(startedAt.toISOString()),
        repoRoot: dir,
    });
    assert.equal(held.kind, "acquired");
    if (held.kind !== "acquired") {
        return;
    }
    try {
        writeFileSync(join(dir, "old.ts"), "old");
        writeFileSync(join(dir, "fresh.ts"), "fresh");
        utimesSync(
            join(dir, "old.ts"),
            new Date(startedAt.getTime() - 1000),
            new Date(startedAt.getTime() - 1000),
        );

        // Act — a second acquire carrying the git-scope file list.
        const busyResult = acquireLock({
            gitDir: dir,
            info: info(),
            repoRoot: dir,
            files: ["old.ts", "fresh.ts", "gone.ts"],
        });

        // Assert — busy, naming only the file newer than the run.
        assert.equal(busyResult.kind, "busy");
        if (busyResult.kind !== "busy") {
            return;
        }
        assert.deepEqual(busyResult.newerThanRun, ["fresh.ts"]);
    } finally {
        held.handle.release();
    }
});
