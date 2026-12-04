// Tests for lib/cache.mts: the content-addressed per-file cache (#68).
// Run: node --test runtime/lib/cache.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "./property-seed.mts";
import {
    createFileCache,
    hashFile,
    identityHash,
    partitionByHash,
    reportCacheMetric,
    resolveCacheDir,
    sha256Hex,
} from "./cache.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

test("resolveCacheDir defaults to the home cache directory", () => {
    // Act
    const dir = resolveCacheDir({ env: {}, home: "/home/node" });

    // Assert
    assert.equal(dir, "/home/node/.cache/defined");
});

test("resolveCacheDir prefers the env override", () => {
    // Act
    const dir = resolveCacheDir({
        env: { DEFINED_CACHE_DIR: "/caches/x" },
        home: "/h",
    });

    // Assert
    assert.equal(dir, "/caches/x");
});

test("resolveCacheDir ignores a blank override", () => {
    // Act — a blank override points nowhere rather than at the CWD.
    const dir = resolveCacheDir({
        env: { DEFINED_CACHE_DIR: "  " },
        home: "/h",
    });

    // Assert
    assert.equal(dir, "/h/.cache/defined");
});

test("identityHash is order-independent", () => {
    // Arrange
    const forward = identityHash({ parts: { tool: "1", config: "x" } });

    // Act
    const reversed = identityHash({
        parts: { config: "x", tool: "1" },
    });

    // Assert
    assert.equal(forward, reversed);
});

test("identityHash is value-sensitive", () => {
    // Arrange
    const first = identityHash({ parts: { tool: "1", config: "x" } });

    // Act
    const second = identityHash({ parts: { tool: "2", config: "x" } });

    // Assert
    assert.notEqual(first, second);
});

/** Hashes a parts record; the law and canary inject the real or a mutant. */
type HashParts = (parts: Record<string, string>) => string;

/** Whether the hash ignores the order the parts were inserted. */
function isOrderIndependent({
    hash,
    parts,
}: {
    hash: HashParts;
    parts: Record<string, string>;
}): boolean {
    const reversed = Object.fromEntries(Object.entries(parts).reverse());
    return hash(parts) === hash(reversed);
}

const hashParts: HashParts = (parts) => identityHash({ parts });

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const ORDERED_PARTS = { tool: "1", config: "x", ignore: "y" };

/** A mutant that hashes insertion order instead of sorting. */
const insertionOrderHash: HashParts = (parts) =>
    Object.entries(parts)
        .map(([key, value]) => `${key}=${value}`)
        .join("&");

const IDENTITY_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real hash ignores insertion order",
        expected: true,
        judge: () =>
            isOrderIndependent({ hash: hashParts, parts: ORDERED_PARTS }),
    },
    {
        because: "a hash that joins insertion order must be caught",
        expected: false,
        judge: () =>
            isOrderIndependent({
                hash: insertionOrderHash,
                parts: ORDERED_PARTS,
            }),
    },
];

test("identityHash ignores the order its parts were inserted", () => {
    // Contract: "Keys are sorted, so part order never changes the digest."
    // Arrange
    const parts = fc.dictionary(
        fc.constantFrom("tool", "config", "ignore", "env", "plugin", "engine"),
        fc.string({ maxLength: 12 }),
        { minKeys: 0, maxKeys: 6 },
    );

    // Act & Assert
    fc.assert(
        fc.property(parts, (record) => {
            // Act
            const sameDigest = isOrderIndependent({
                hash: hashParts,
                parts: record,
            });

            // Assert
            return sameDigest;
        }),
        { seed: PROPERTY_SEED },
    );
});

test("identityHash_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = IDENTITY_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});

test("hashFile hashes bytes", async () => {
    // Arrange
    const root = await makeTempDir();
    const file = join(root, "a.md");
    writeFileSync(file, "# hi\n");

    // Act
    const hash = hashFile({ path: file });

    // Assert
    assert.equal(hash, createHash("sha256").update("# hi\n").digest("hex"));
});

test("hashFile returns undefined for a missing file", async () => {
    // Arrange
    const root = await makeTempDir();

    // Act
    const hash = hashFile({ path: join(root, "nope.md") });

    // Assert
    assert.equal(hash, undefined);
});

test("a lookup miss is recorded", async () => {
    // Arrange
    const dir = await makeTempDir();
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });

    // Act
    const verdict = cache.lookup({ path: "a.md", hash: "h1" });

    // Assert — the miss is counted and nothing is returned.
    assert.equal(verdict, undefined);
    assert.equal(cache.misses, 1);
});

test("a recorded verdict is served on the next run", async () => {
    // Arrange
    const dir = await makeTempDir();
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);
    cache.flush();
    const reopened = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });

    // Act
    const verdict = reopened.lookup({ path: "a.md", hash: "h1" });

    // Assert — the verdict survives a reopen.
    assert.equal(verdict, true);
    assert.equal(reopened.hits, 1);
    assert.equal(reopened.misses, 0);
});

test("editing content invalidates a file's entry", async () => {
    // Arrange — seed an entry under the original hash.
    const dir = await makeTempDir();
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);
    cache.flush();

    const reopened = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });

    // Act & Assert — the edited hash no longer matches the entry.
    assert.equal(reopened.lookup({ path: "a.md", hash: "h2" }), undefined);
});

test("a changed identity invalidates every entry", async () => {
    // Arrange — seed an entry under identity v1.
    const dir = await makeTempDir();
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "v1",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);
    cache.flush();

    const reopened = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "v2",
    });

    // Act & Assert — identity v2 invalidates the cache.
    assert.equal(reopened.lookup({ path: "a.md", hash: "h1" }), undefined);
});

test("flush drops entries not touched this run (self-pruning)", async () => {
    // Arrange — one run records both entries; a second run opens the cache and
    // touches only a.md.
    const dir = await makeTempDir();
    const first = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    first.record({ path: "a.md", hash: "h1" }, true);
    first.record({ path: "b.md", hash: "h2" }, false);
    first.flush();

    const second = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    second.lookup({ path: "a.md", hash: "h1" });

    // Act — flush the second run.
    second.flush();

    // Assert — b.md was untouched, so it was pruned.
    const third = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    assert.equal(third.lookup({ path: "a.md", hash: "h1" }), true);
    // b.md was not touched in the second run, so its entry is gone.
    assert.equal(third.lookup({ path: "b.md", hash: "h2" }), undefined);
});

test("a corrupt manifest reads as an empty cache", async () => {
    // Arrange — a manifest that is not valid JSON.
    const dir = await makeTempDir();
    const manifest = join(dir, "node.json");
    writeFileSync(manifest, "{ not json");
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });

    // Act
    const verdict = cache.lookup({ path: "a.md", hash: "h1" });

    // Assert
    assert.equal(verdict, undefined);
});

test("a corrupt manifest is rewritten on flush", async () => {
    // Arrange — a manifest that is not valid JSON, with one recorded entry.
    const dir = await makeTempDir();
    const manifest = join(dir, "node.json");
    writeFileSync(manifest, "{ not json");
    const cache = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);

    // Act
    cache.flush();

    // Assert — the rewritten manifest serves the new entry.
    const reopened = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    assert.equal(reopened.lookup({ path: "a.md", hash: "h1" }), true);
});

test("flush creates the cache dir tree", async () => {
    // Arrange
    const root = await makeTempDir();
    const nested = join(root, "deep", "cache");
    const cache = createFileCache<boolean>({
        dir: nested,
        step: "node",
        identity: "id",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);

    // Act
    cache.flush();

    // Assert — the manifest was written into the created tree.
    assert.equal(
        readFileSync(join(nested, "node.json"), "utf8").length > 0,
        true,
    );
});

test("flush never throws when it cannot write", async () => {
    // Arrange — a file where a directory is needed, so mkdir fails.
    const root = await makeTempDir();
    const blocked = join(root, "blocked");
    writeFileSync(blocked, "x");
    const cache = createFileCache<boolean>({
        dir: join(blocked, "sub"),
        step: "node",
        identity: "id",
    });
    cache.record({ path: "a.md", hash: "h1" }, true);

    // Act & Assert — the mkdir failure is swallowed: a cache miss at worst.
    assert.doesNotThrow(() => cache.flush());
});

test("partitionByHash reuses cached verdicts and lists only the misses", async () => {
    // Arrange — seed a.md as a hit.
    const root = await makeTempDir();
    writeFileSync(join(root, "a.md"), "# a\n");
    writeFileSync(join(root, "b.md"), "# b\n");
    const seeded = createFileCache<boolean>({
        dir: root,
        step: "node",
        identity: "id",
    });
    const aHash = hashFile({ path: join(root, "a.md") })!;
    seeded.record({ path: "a.md", hash: aHash }, true);
    seeded.flush();
    const cache = createFileCache<boolean>({
        dir: root,
        step: "node",
        identity: "id",
    });

    // Act
    const { cached, missing, hashes } = partitionByHash<boolean>({
        paths: ["a.md", "b.md", "gone.md"],
        workingRoot: root,
        cache,
    });

    // Assert
    assert.deepEqual([...cached], [["a.md", true]]);
    assert.deepEqual(missing, ["b.md", "gone.md"]);
    assert.deepEqual([...hashes.keys()], ["a.md", "b.md"]);
});

test("reportCacheMetric emits on the notify sink", () => {
    // Arrange
    const lines: string[] = [];

    // Act
    reportCacheMetric({
        notify: (line) => lines.push(line),
        step: "node",
        cache: { hits: 3, misses: 1 },
    });

    // Assert
    assert.deepEqual(lines, ["defined: cache node hit=3 miss=1"]);
});

test("reportCacheMetric is silent without a notify sink", () => {
    // Act & Assert — no sink means nowhere to write, so it stays quiet.
    assert.doesNotThrow(() =>
        reportCacheMetric({ step: "node", cache: { hits: 0, misses: 0 } }),
    );
});

test("sha256Hex matches node's crypto for strings", () => {
    // Act
    const hash = sha256Hex({ data: "abc" });

    // Assert
    assert.equal(hash, createHash("sha256").update("abc").digest("hex"));
});

test("sha256Hex matches node's crypto for buffers", () => {
    // Act
    const hash = sha256Hex({ data: Buffer.from("abc") });

    // Assert
    assert.equal(hash, createHash("sha256").update("abc").digest("hex"));
});
