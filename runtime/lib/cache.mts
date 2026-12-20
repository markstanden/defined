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
// `CACHE_FORMAT + identity + path + content hash` and carry their path so a
// narrowed run keeps untouched files' verdicts while deleted files drop out.

import { join } from "node:path";

import {
    mkdirSync,
    readBytesSync,
    readTextSync,
    renameSync,
    writeTextSync,
} from "./adapters/fs.mts";
import { nodeEnv } from "./adapters/env.mts";
import { nodeProcess } from "./adapters/process.mts";
import { sha256Hex } from "./cache-metrics.mts";

/** Env override for the cache root; tests and odd hosts point it elsewhere. */
export const CACHE_DIR_ENV = "DEFINED_CACHE_DIR";

/** Manifest format version; bump when an entry's meaning changes. */
export const CACHE_FORMAT = 3;

/**
 * The cache root: `DEFINED_CACHE_DIR` when set, else `<home>/.cache/defined`.
 * A blank override is ignored so an accidental empty variable cannot point the
 * cache at the process CWD.
 */
export function resolveCacheDir({
    env = nodeEnv.all(),
    home = nodeEnv.homedir(),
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
    env = nodeEnv.all(),
}: {
    cacheDir?: string;
    env?: NodeJS.ProcessEnv;
} = {}): NodeJS.ProcessEnv | undefined {
    if (cacheDir === undefined) {
        return undefined;
    }
    const dir = join(cacheDir, TOFU_PLUGIN_CACHE_SUBDIR);
    try {
        mkdirSync({ path: dir });
    } catch {
        return undefined;
    }
    return { ...env, TF_PLUGIN_CACHE_DIR: dir };
}

/** Byte hash of a file, or undefined when it cannot be read (a cache miss). */
export function hashFile({
    path,
    readFileSyncFn = readBytesSync,
}: {
    path: string;
    readFileSyncFn?: typeof readBytesSync;
}): string | undefined {
    try {
        return sha256Hex({ data: readFileSyncFn({ path }) });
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
    readFileSyncFn = readTextSync,
}: {
    path: string;
    readFileSyncFn?: typeof readTextSync;
}): string | undefined {
    try {
        return readFileSyncFn({ path });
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
    /**
     * Persist this run's entries; never throws (a cache failure is not a gate
     * failure). Untouched prior entries survive when no inventory excludes
     * them; touched paths replace their stale content-hash entries.
     */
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

/** One stored verdict plus the path its key hashes, used to prune deleted files. */
interface ManifestEntry<T> {
    path: string;
    value: T;
}

interface Manifest<T> {
    format: number;
    identity: string;
    entries: Record<string, ManifestEntry<T>>;
}

/** Parse a manifest, treating a missing/corrupt/stale one as empty. */
function loadManifest<T>({
    manifestPath,
    identity,
    readFileSyncFn,
}: {
    manifestPath: string;
    identity: string;
    readFileSyncFn: typeof readTextSync;
}): Record<string, ManifestEntry<T>> {
    const isManifestEntry = (
        value: unknown,
    ): value is ManifestEntry<unknown> => {
        if (typeof value !== "object" || value === null) {
            return false;
        }
        const entry = value as Record<string, unknown>;
        return typeof entry.path === "string" && "value" in entry;
    };
    try {
        const parsed = JSON.parse(readFileSyncFn({ path: manifestPath }));
        const manifest = (parsed ?? {}) as Partial<Manifest<T>>;
        if (
            manifest.format !== CACHE_FORMAT ||
            manifest.identity !== identity ||
            typeof manifest.entries !== "object" ||
            manifest.entries === null ||
            !Object.values(manifest.entries).every(isManifestEntry)
        ) {
            return {};
        }
        return manifest.entries as Record<string, ManifestEntry<T>>;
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
    entries: Record<string, ManifestEntry<T>>;
}): void {
    const manifest: Manifest<T> = { format: CACHE_FORMAT, identity, entries };
    const tmp = `${manifestPath}.${nodeProcess.pid()}.tmp`;
    try {
        mkdirSync({ path: join(manifestPath, "..") });
        writeTextSync({ path: tmp, text: `${JSON.stringify(manifest)}\n` });
        renameSync({ from: tmp, to: manifestPath });
    } catch {
        // A cache that cannot be written is a lost optimisation, never a gate
        // failure (the volume may be read-only or full).
    }
}

/**
 * Open the per-step manifest under `dir` and return a cache keyed by
 * (identity, path, content hash). A missing, unreadable, corrupt or
 * differently-identified manifest starts empty. On flush, an untouched prior
 * entry is retained when no inventory excludes its path (a narrowed run keeps
 * other files' verdicts); a touched path drops its stale content-hash entries
 * and writes this run's verdicts.
 */
export function createFileCache<T>({
    dir,
    step,
    identity,
    inventory,
    readFileSyncFn = readTextSync,
}: {
    dir: string;
    step: string;
    identity: string;
    inventory?: readonly string[];
    readFileSyncFn?: typeof readTextSync;
}): FileCache<T> {
    const manifestPath = join(dir, `${step}.json`);
    const loaded = loadManifest<T>({
        manifestPath,
        identity,
        readFileSyncFn,
    });
    const current = new Map<string, ManifestEntry<T>>();
    const touched = new Set<string>();
    let hits = 0;
    let misses = 0;
    const keyFor = ({ path, hash }: { path: string; hash: string }): string =>
        sha256Hex({
            data: `${CACHE_FORMAT}\u0000${identity}\u0000${path}\u0000${hash}`,
        });

    return {
        lookup({ path, hash }) {
            const key = keyFor({ path, hash });
            touched.add(path);
            const entry = Object.hasOwn(loaded, key) ? loaded[key] : undefined;
            if (entry === undefined) {
                misses += 1;
                return undefined;
            }
            hits += 1;
            current.set(key, entry);
            return entry.value;
        },
        record({ path, hash }, value) {
            touched.add(path);
            current.set(keyFor({ path, hash }), { path, value });
        },
        flush() {
            const live = new Set(inventory ?? []);
            const keepLoaded = inventory !== undefined;
            const entries: Record<string, ManifestEntry<T>> = {};
            for (const [key, entry] of Object.entries(loaded)) {
                const stale = touched.has(entry.path);
                const gone = keepLoaded && !live.has(entry.path);
                if (stale || gone) {
                    continue;
                }
                entries[key] = entry;
            }
            for (const [key, entry] of current) {
                entries[key] = entry;
            }
            writeManifest({ manifestPath, identity, entries });
        },
        get hits() {
            return hits;
        },
        get misses() {
            return misses;
        },
    };
}
