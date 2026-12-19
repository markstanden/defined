// core/base-session.mts — the base revision as registered for one gate run.
//
// Run-scoped state, no effects: the extracted base tree, the base revision's
// tracked files and its validated config. The CLI registers them once before
// the passes and resets them afterwards, so a step keeps its own seam and a
// migration can tell pre-existing code from new code.
//
// Kept apart from lib/config.mts on purpose: the reader touches the filesystem,
// this state does not, so an adapter-surface check can tell the two apart.

import type { DefinedConfig } from "../lib/config.mts";

/** The base revision's config registered for this run; `undefined` = adoption. */
let baseConfig: DefinedConfig | undefined;

/** True once a base config (even an absent one) has been registered. */
let baseApplied = false;

/** The base revision's tracked files, while a ratchet session is open. */
let baseFiles: ReadonlySet<string> | null = null;

/** The extracted base tree, while a ratchet session is open. */
let baseTreeDirPath: string | null = null;

/** The resolved base commit SHA, while a ratchet session is open. */
let baseCommitSha: string | null = null;

/**
 * Register the base commit's SHA so a base-tree verdict cache can key on the
 * immutable revision rather than the transient extracted directory.
 *
 * @param commit The resolved base commit SHA.
 */
export function applyBaseCommit(commit: string): void {
    baseCommitSha = commit;
}

/** Forget the registered base commit SHA (end of a gate run). */
export function resetBaseCommit(): void {
    baseCommitSha = null;
}

/**
 * The resolved base commit SHA, or null when no ratchet session is open (a
 * direct step call: no cacheable base-tree verdict).
 *
 * @returns The base commit SHA, or null.
 */
export function baseCommit(): string | null {
    return baseCommitSha;
}

/**
 * Register the materialised base tree's directory so a rule that needs the base
 * source (the ESLint per-finding migration set) can lint it. Run-scoped, like
 * the base file inventory.
 *
 * @param dir Absolute path of the extracted base tree.
 */
export function applyBaseTreeDir(dir: string): void {
    baseTreeDirPath = dir;
}

/** Forget the registered base tree directory (end of a gate run). */
export function resetBaseTreeDir(): void {
    baseTreeDirPath = null;
}

/**
 * The extracted base tree's directory, or null when no ratchet session is open
 * (a direct step call: the stricter direction — there is no base to grandfather).
 *
 * @returns The absolute base tree path, or null.
 */
export function baseTreeDir(): string | null {
    return baseTreeDirPath;
}

/**
 * Register the base revision's tracked files so a migration can tell a
 * pre-existing file from new code. Run-scoped, like the base config.
 *
 * @param files Repo-relative paths at the base revision.
 */
export function applyBaseFiles(files: readonly string[]): void {
    baseFiles = new Set(files);
}

/** Forget the registered base file set (end of a gate run). */
export function resetBaseFiles(): void {
    baseFiles = null;
}

/**
 * The base revision's tracked paths, or null when no ratchet session is open.
 *
 * @returns A snapshot of the base inventory, or null.
 */
export function baseFileInventory(): readonly string[] | null {
    return baseFiles === null ? null : [...baseFiles];
}

/**
 * True when `file` existed at the base revision. With no base file set
 * registered (a direct step call in a test), every file reads as new, which is
 * the stricter direction: no grandfathering without evidence.
 *
 * @param file Repo-relative path to test.
 * @returns True when the path is in the registered base inventory.
 */
export function isBaseFile(file: string): boolean {
    return baseFiles?.has(file) ?? false;
}

/**
 * Register the base revision's config: every later `loadConfig` returns the
 * strictest merge of it and the working tree (core/ratchet.mts). `undefined`
 * means the base has no `.defined.json` (first adoption), so the working
 * config is the baseline.
 *
 * This is run-scoped state: the CLI applies it once before the passes and
 * resets it afterwards, so steps keep calling `loadConfig` unchanged.
 *
 * @param base The validated base config, or `undefined` at first adoption.
 */
export function applyBaseConfig(base: DefinedConfig | undefined): void {
    baseConfig = base;
    baseApplied = true;
}

/** Forget the registered base config (end of a gate run). */
export function resetBaseConfig(): void {
    baseConfig = undefined;
    baseApplied = false;
}

/**
 * True when a base config has been registered for this run, even an absent one
 * (first adoption), so `loadConfig` knows to merge rather than return.
 *
 * @returns True when the base revision's config is in force.
 */
export function isBaseApplied(): boolean {
    return baseApplied;
}

/**
 * The registered base config, or `undefined` at first adoption.
 *
 * @returns The validated base config, when one was registered.
 */
export function currentBaseConfig(): DefinedConfig | undefined {
    return baseConfig;
}
