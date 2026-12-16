// runtime/lib/cache.mts — content-addressed per-file result cache (#68).
//
// Repeated gate iterations over a large git scope mostly reconsider files that
// did not change. House-config formatting (prettier) and linting (eslint) are
// per-file deterministic given a tool/config/ignore/env identity, so a file's
// verdict can be reused while its bytes and that identity are unchanged.
//
// The cache is a pure optimisation: a verdict is always rebuilt from per-file
// facts, any read/parse failure degrades to a miss, and a failed cache write is
// swallowed (it must never fail the gate). Configs whose invalidation inputs
// cannot be keyed by bytes alone bypass it (see the steps).
//
// A read-only `verify` mounts the repo `:ro`, so the cache lives outside the
// checkout: on the writable `DEFINED_CACHE_DIR` volume (default
// `~/.cache/defined`). One manifest per step; entries are keyed by
// `CACHE_FORMAT + identity + path + content hash`, and the manifest is rebuilt
// each run so it tracks exactly the current scope (deleted files drop out).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "./cache-metrics.mts";

/** Env override for the cache root; tests and odd hosts point it elsewhere. */
export const CACHE_DIR_ENV = "DEFINED_CACHE_DIR";

/** Manifest format version; bump when an entry's meaning changes. */
export const CACHE_FORMAT = 2;

/**
 * The cache root: `DEFINED_CACHE_DIR` when set, else `<home>/.cache/defined`.
 * A blank override is ignored so an accidental empty variable cannot point the
 * cache at the process CWD.
 */
export function resolveCacheDir({
    env = process.env,
    home = homedir(),
}: {
    env?: NodeJS.ProcessEnv;
    home?: string;
} = {}): string {
    const override = env[CACHE_DIR_ENV];
    if (override !== undefined && override.trim() !== "") {
        return override;
    }
    return join(home, ".cache", "defined");
}

/** The cache subdirectory OpenTofu keeps downloaded providers in. */
export const TOFU_PLUGIN_CACHE_SUBDIR = "tofu-plugins";

/**
 * The child environment for OpenTofu with its provider plugin cache rooted
 * under the shared cache volume, creating the directory if needed. Undefined
 * when no cache directory is configured or the directory cannot be created
 * (OpenTofu then fetches per run instead of failing the gate).
 */
export function tofuPluginEnv({
    cacheDir,
    env = process.env,
}: {
    cacheDir?: string;
    env?: NodeJS.ProcessEnv;
} = {}): NodeJS.ProcessEnv | undefined {
    if (cacheDir === undefined) {
        return undefined;
    }
    const dir = join(cacheDir, TOFU_PLUGIN_CACHE_SUBDIR);
    try {
        mkdirSync(dir, { recursive: true });
    } catch {
        return undefined;
    }
    return { ...env, TF_PLUGIN_CACHE_DIR: dir };
}

/** Byte hash of a file, or undefined when it cannot be read (a cache miss). */
export function hashFile({
    path,
    readFileSyncFn = readFileSync,
}: {
    path: string;
    readFileSyncFn?: typeof readFileSync;
}): string | undefined {
    try {
        return sha256Hex({ data: readFileSyncFn(path) });
    } catch {
        return undefined;
    }
}

/** Byte hash of a file, or `fallback` when it cannot be read. */
export function hashFileOr({
    path,
    fallback,
}: {
    path: string;
    fallback: string;
}): string {
    return hashFile({ path }) ?? fallback;
}

/** Text of a file, or undefined when it cannot be read (a cache bypass). */
export function readTextFile({
    path,
    readFileSyncFn = readFileSync,
}: {
    path: string;
    readFileSyncFn?: typeof readFileSync;
}): string | undefined {
    try {
        return readFileSyncFn(path, "utf8");
    } catch {
        return undefined;
    }
}

/** Per-file verdicts reused while a file's bytes and the identity are unchanged. */
export interface FileCache<T> {
    /** The cached verdict for a file at this content hash, or undefined. */
    lookup({ path, hash }: { path: string; hash: string }): T | undefined;
    /** Record a verdict for a file at this content hash. */
    record({ path, hash }: { path: string; hash: string }, value: T): void;
    /** Persist this run's entries; never throws (a cache failure is not a gate failure). */
    flush(): void;
    /** Lookups satisfied by the cache this run. */
    readonly hits: number;
    /** Lookups that had to be recomputed this run. */
    readonly misses: number;
}

/**
 * Split `paths` into the verdicts the cache already holds and the paths that
 * must be recomputed, hashing each file's working-root copy. A file that cannot
 * be read is a miss (the step's tool reports it if it matters). Shared by every
 * caching step so the hash-then-look-up rule lives in one place (#68).
 */
export function partitionByHash<T>({
    paths,
    workingRoot,
    cache,
}: {
    paths: string[];
    workingRoot: string;
    cache: FileCache<T>;
}): { cached: Map<string, T>; missing: string[]; hashes: Map<string, string> } {
    const cached = new Map<string, T>();
    const missing: string[] = [];
    const hashes = new Map<string, string>();
    for (const path of paths) {
        const hash = hashFile({ path: join(workingRoot, path) });
        if (hash === undefined) {
            missing.push(path);
            continue;
        }
        hashes.set(path, hash);
        const value = cache.lookup({ path, hash });
        if (value === undefined) {
            missing.push(path);
        } else {
            cached.set(path, value);
        }
    }
    return { cached, missing, hashes };
}

interface Manifest<T> {
    format: number;
    identity: string;
    entries: Record<string, T>;
}

/** Parse a manifest, treating a missing/corrupt/stale one as empty. */
function loadManifest<T>({
    manifestPath,
    identity,
    readFileSyncFn,
}: {
    manifestPath: string;
    identity: string;
    readFileSyncFn: typeof readFileSync;
}): Record<string, T> {
    try {
        const parsed = JSON.parse(readFileSyncFn(manifestPath, "utf8"));
        const manifest = parsed as Manifest<T>;
        if (
            manifest.format !== CACHE_FORMAT ||
            manifest.identity !== identity ||
            typeof manifest.entries !== "object" ||
            manifest.entries === null
        ) {
            return {};
        }
        return manifest.entries;
    } catch {
        return {};
    }
}

/** Write the manifest atomically (temp + rename); a failure is swallowed. */
function writeManifest<T>({
    manifestPath,
    identity,
    entries,
}: {
    manifestPath: string;
    identity: string;
    entries: Record<string, T>;
}): void {
    const manifest: Manifest<T> = { format: CACHE_FORMAT, identity, entries };
    const tmp = `${manifestPath}.${process.pid}.tmp`;
    try {
        mkdirSync(join(manifestPath, ".."), { recursive: true });
        writeFileSync(tmp, `${JSON.stringify(manifest)}\n`);
        renameSync(tmp, manifestPath);
    } catch {
        // A cache that cannot be written is a lost optimisation, never a gate
        // failure (the volume may be read-only or full).
    }
}

/**
 * Open the per-step manifest under `dir` and return a cache keyed by
 * (identity, path, content hash). A missing, unreadable, corrupt or
 * differently-identified manifest starts empty; entries not touched this run
 * are dropped on flush, so the manifest tracks exactly the current scope.
 */
export function createFileCache<T>({
    dir,
    step,
    identity,
    readFileSyncFn = readFileSync,
}: {
    dir: string;
    step: string;
    identity: string;
    readFileSyncFn?: typeof readFileSync;
}): FileCache<T> {
    const manifestPath = join(dir, `${step}.json`);
    const loaded = loadManifest<T>({
        manifestPath,
        identity,
        readFileSyncFn,
    });
    const current = new Map<string, T>();
    let hits = 0;
    let misses = 0;
    const keyFor = ({ path, hash }: { path: string; hash: string }): string =>
        sha256Hex({
            data: `${CACHE_FORMAT}\u0000${identity}\u0000${path}\u0000${hash}`,
        });

    return {
        lookup({ path, hash }) {
            const key = keyFor({ path, hash });
            const value = Object.hasOwn(loaded, key) ? loaded[key] : undefined;
            if (value === undefined) {
                misses += 1;
                return undefined;
            }
            hits += 1;
            current.set(key, value);
            return value;
        },
        record({ path, hash }, value) {
            current.set(keyFor({ path, hash }), value);
        },
        flush() {
            writeManifest({
                manifestPath,
                identity,
                entries: Object.fromEntries(current),
            });
        },
        get hits() {
            return hits;
        },
        get misses() {
            return misses;
        },
    };
}
