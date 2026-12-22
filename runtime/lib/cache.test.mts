// Tests for lib/cache.mts: the content-addressed per-file cache (#68).
// Run: node --test runtime/lib/cache.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
    CACHE_FORMAT,
    createFileCache,
    hashFile,
    hashFileOr,
    partitionByHash,
    readTextFile,
    resolveCacheDir,
    tofuPluginEnv,
} from "./cache.mts";
import {
    identityHash,
    relativeImportSpecifiers,
    reportCacheMetric,
    sha256Hex,
} from "./cache-metrics.mts";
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

// Why use ambient-environment here: resolveCacheDir defaults env to the live process environment; the test sets and restores DEFINED_CACHE_DIR.
test("resolveCacheDir reads the override from the process environment by default", () => {
    // Arrange
    const previous = process.env.DEFINED_CACHE_DIR;
    process.env.DEFINED_CACHE_DIR = "/caches/env";
    try {
        // Act
        const dir = resolveCacheDir();

        // Assert
        assert.equal(dir, "/caches/env");
    } finally {
        if (previous === undefined) {
            delete process.env.DEFINED_CACHE_DIR;
        } else {
            process.env.DEFINED_CACHE_DIR = previous;
        }
    }
});

// Why use ambient-environment here: resolveCacheDir defaults home to the live OS home and env to the process environment; the test removes DEFINED_CACHE_DIR and restores it.
test("resolveCacheDir falls back to the OS home cache when no override is set", () => {
    // Arrange
    const previous = process.env.DEFINED_CACHE_DIR;
    delete process.env.DEFINED_CACHE_DIR;
    try {
        // Act
        const dir = resolveCacheDir();

        // Assert
        assert.equal(dir, join(homedir(), ".cache", "defined"));
    } finally {
        if (previous === undefined) {
            delete process.env.DEFINED_CACHE_DIR;
        } else {
            process.env.DEFINED_CACHE_DIR = previous;
        }
    }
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

test("hashFileOr returns the file hash when present", async () => {
    // Arrange
    const root = await makeTempDir();
    const file = join(root, "a.md");
    writeFileSync(file, "# hi\n");

    // Act & Assert
    assert.equal(
        hashFileOr({ path: file, fallback: "missing" }),
        createHash("sha256").update("# hi\n").digest("hex"),
    );
});

test("hashFileOr returns the fallback for a missing file", async () => {
    // Arrange
    const root = await makeTempDir();

    // Act & Assert
    assert.equal(
        hashFileOr({ path: join(root, "nope.md"), fallback: "missing" }),
        "missing",
    );
});

test("readTextFile reads UTF-8 content", async () => {
    // Arrange
    const root = await makeTempDir();
    const file = join(root, "a.md");
    writeFileSync(file, "# hi\n");

    // Act & Assert
    assert.equal(readTextFile({ path: file }), "# hi\n");
});

test("readTextFile returns undefined for a missing file", async () => {
    // Arrange
    const root = await makeTempDir();

    // Act & Assert
    assert.equal(readTextFile({ path: join(root, "nope.md") }), undefined);
});

// Why not use property here: fixed import-form cases, not a generated domain
const RELATIVE_IMPORT_CASES = [
    {
        name: "a side-effect import",
        source: 'import "./a.mjs";',
        expected: ["./a.mjs"],
    },
    {
        name: "a named import's from clause",
        source: 'import { x } from "../b.mjs";',
        expected: ["../b.mjs"],
    },
    {
        name: "a require call",
        source: "const c = require('./c.cjs');",
        expected: ["./c.cjs"],
    },
    {
        name: "a dynamic import",
        source: 'await import("./d.mjs");',
        expected: ["./d.mjs"],
    },
    {
        name: "an export from clause",
        source: 'export { x } from "./e.mjs";',
        expected: ["./e.mjs"],
    },
    {
        name: "a bare package specifier",
        source: 'import prettierPlugin from "prettier-plugin-x";',
        expected: [],
    },
    {
        name: "a relative string that is not an import",
        source: 'const path = "./local.mjs";',
        expected: [],
    },
];

for (const row of RELATIVE_IMPORT_CASES) {
    test(`relativeImportSpecifiers reads ${row.name}`, () => {
        // Act & Assert
        assert.deepEqual(
            relativeImportSpecifiers({ content: row.source }),
            row.expected,
        );
    });
}

test("relativeImportSpecifiers deduplicates repeated specifiers", () => {
    // Act & Assert
    assert.deepEqual(
        relativeImportSpecifiers({
            content: 'import "./a.mjs";\nimport x from "./a.mjs";\n',
        }),
        ["./a.mjs"],
    );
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

test("flush retains untouched entries still in the inventory", async () => {
    // Arrange — one run records both entries; a narrowed second run touches
    // only a.md while the full inventory still lists both files.
    const dir = await makeTempDir();
    const first = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md", "b.md"],
    });
    first.record({ path: "a.md", hash: "h1" }, true);
    first.record({ path: "b.md", hash: "h2" }, false);
    first.flush();

    const second = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md", "b.md"],
    });
    second.lookup({ path: "a.md", hash: "h1" });

    // Act — flush the narrowed second run.
    second.flush();

    // Assert — b.md was untouched but is still in the inventory, so it survives.
    const third = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md", "b.md"],
    });
    assert.equal(third.lookup({ path: "a.md", hash: "h1" }), true);
    assert.equal(third.lookup({ path: "b.md", hash: "h2" }), false);
});

test("flush drops entries missing from the inventory", async () => {
    // Arrange — seed a.md and b.md; the next run's inventory only lists a.md.
    const dir = await makeTempDir();
    const first = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md", "b.md"],
    });
    first.record({ path: "a.md", hash: "h1" }, true);
    first.record({ path: "b.md", hash: "h2" }, false);
    first.flush();

    const second = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md"],
    });
    second.lookup({ path: "a.md", hash: "h1" });

    // Act — flush after b.md left the inventory.
    second.flush();

    // Assert — b.md was dropped; a.md survived.
    const third = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md"],
    });
    assert.equal(third.lookup({ path: "a.md", hash: "h1" }), true);
    assert.equal(third.lookup({ path: "b.md", hash: "h2" }), undefined);
});

test("flush drops stale entries for a path touched with new content", async () => {
    // Arrange — seed a.md under h1, then run it again at h2.
    const dir = await makeTempDir();
    const first = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md"],
    });
    first.record({ path: "a.md", hash: "h1" }, true);
    first.flush();

    const second = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md"],
    });
    second.lookup({ path: "a.md", hash: "h2" });
    second.record({ path: "a.md", hash: "h2" }, false);

    // Act — flush after the content changed.
    second.flush();

    // Assert — the old content-hash entry is gone; the new one is served.
    const third = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
        inventory: ["a.md"],
    });
    assert.equal(third.lookup({ path: "a.md", hash: "h1" }), undefined);
    assert.equal(third.lookup({ path: "a.md", hash: "h2" }), false);
});

test("flush keeps untouched entries when no inventory is given", async () => {
    // Arrange — one run records both entries; a second run without an
    // inventory touches only a.md.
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

    // Assert — without an inventory nothing is pruned, so b.md survives.
    const third = createFileCache<boolean>({
        dir,
        step: "node",
        identity: "id",
    });
    assert.equal(third.lookup({ path: "a.md", hash: "h1" }), true);
    assert.equal(third.lookup({ path: "b.md", hash: "h2" }), false);
});

const CACHE_KEY_FOR_A = sha256Hex({
    data: `${CACHE_FORMAT}\u0000id\u0000a.md\u0000h1`,
});

const manifestWith = (entries: unknown): string =>
    JSON.stringify({ format: CACHE_FORMAT, identity: "id", entries });

// Why not use property here: fixed malformed-document cases, not a generated domain
const CORRUPT_MANIFESTS = [
    { name: "invalid JSON", content: "{ not json" },
    { name: "a null document", content: "null" },
    {
        name: "an outdated format",
        content: JSON.stringify({
            format: CACHE_FORMAT - 1,
            identity: "id",
            entries: { [CACHE_KEY_FOR_A]: { path: "a.md", value: true } },
        }),
    },
    { name: "a non-object entries field", content: manifestWith("nope") },
    { name: "a null entries field", content: manifestWith(null) },
    {
        name: "a non-object entry",
        content: manifestWith({ [CACHE_KEY_FOR_A]: "nope" }),
    },
    {
        name: "a null entry",
        content: manifestWith({ [CACHE_KEY_FOR_A]: null }),
    },
    {
        name: "a pathless entry",
        content: manifestWith({ [CACHE_KEY_FOR_A]: { value: true } }),
    },
    {
        name: "a valueless entry",
        content: manifestWith({ [CACHE_KEY_FOR_A]: { path: "a.md" } }),
    },
];

// Why not a property: corrupt manifest shapes are a finite list of parser
// rejections, not a generated range.
for (const row of CORRUPT_MANIFESTS) {
    test(`a manifest with ${row.name} reads as an empty cache`, async () => {
        // Arrange
        const dir = await makeTempDir();
        writeFileSync(join(dir, "node.json"), row.content);
        const cache = createFileCache<boolean>({
            dir,
            step: "node",
            identity: "id",
        });

        // Act
        const verdict = cache.lookup({ path: "a.md", hash: "h1" });

        // Assert
        assert.equal(verdict, undefined);
        assert.equal(cache.misses, 1);
    });
}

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

test("tofuPluginEnv returns undefined when no cache directory is configured", () => {
    // Act
    const env = tofuPluginEnv({ cacheDir: undefined, env: { KEEP: "yes" } });

    // Assert
    assert.equal(env, undefined);
});

test("tofuPluginEnv creates and points at the tofu plugin cache under the cache directory", async () => {
    // Arrange
    const root = await makeTempDir("quality-tofu-cache-");
    const expected = join(root, "tofu-plugins");

    // Act
    const env = tofuPluginEnv({ cacheDir: root, env: { KEEP: "yes" } });

    // Assert
    assert.deepEqual(env, { KEEP: "yes", TF_PLUGIN_CACHE_DIR: expected });
    assert.equal(existsSync(expected), true);
});

test("tofuPluginEnv returns undefined when the plugin cache directory cannot be created", async () => {
    // Arrange — a file in the cache-directory slot makes mkdir fail.
    const root = await makeTempDir("quality-tofu-cache-bad-");
    const blocker = join(root, "blocked");
    writeFileSync(blocker, "not a directory\n");

    // Act
    const env = tofuPluginEnv({ cacheDir: blocker, env: { KEEP: "yes" } });

    // Assert
    assert.equal(env, undefined);
});

// Why use ambient-environment here: tofuPluginEnv defaults env to the live process environment; the test sets and restores a unique variable.
test("tofuPluginEnv includes the process environment when env is omitted", async () => {
    // Arrange
    const root = await makeTempDir("quality-tofu-cache-default-");
    const key = "DEFINED_TOFU_ENV_TEST";
    const previous = process.env[key];
    process.env[key] = "yes";
    try {
        // Act
        const env = tofuPluginEnv({ cacheDir: root });

        // Assert
        assert.equal(env?.[key], "yes");
    } finally {
        if (previous === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = previous;
        }
    }
});

test("sha256Hex matches node's crypto for buffers", () => {
    // Act
    const hash = sha256Hex({ data: Buffer.from("abc") });

    // Assert
    assert.equal(hash, createHash("sha256").update("abc").digest("hex"));
});
