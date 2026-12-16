// lib/node-packages.mts — shared Node package resolution and dependency restore.
//
// Both the `node-deps` step (which restores dependencies) and the `node-checks`
// step (which runs the consumer's checks) need to resolve package directories
// from the git-scoped file list and to run a shell command with the package's
// local binaries first. This module is the single source of truth for that
// plumbing, so the two steps agree on where a package lives and how it is
// restored.
//
// Restore location follows the pass mode: the repo in fix mode, the shared
// /tmp scratch copy in no-fix (a read-only verify cannot write node_modules
// into the checkout). Callers resolve the working root once via
// lib/scratch.mts and pass it in, so formatting, checks and coverage all use
// the same directory (issue #40).
//
// Package manifests come from the gate's tracked file list, so nested and
// monorepo packages are discovered without a filesystem walk. With exactly one
// tracked package.json, a flat config needs no `dir`. Several manifests
// without an explicit `dir` fail loudly rather than guessing.
import {
    cpSync,
    existsSync,
    lstatSync,
    readdirSync,
    readFileSync,
    rmSync,
} from "node:fs";
import { join } from "node:path";

import { run, type CommandResult } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import { npmLockfileIsCurrent } from "./node-lockfile.mts";
import {
    packageLabel,
    resolvePackageDir,
    type RestoreTarget,
} from "./node-package-plan.mts";
import { snapshotTree } from "./scratch.mts";
import { treeChanged } from "./tree-snapshot.mts";

type Runner = typeof run;
type Exists = typeof existsSync;

/** Lockfile → default dependency-restore command. */
export const LOCKFILE_INSTALLS = [
    ["package-lock.json", "npm ci --no-audit --no-fund"],
    ["yarn.lock", "yarn install --frozen-lockfile"],
    ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
] as const;

/** Lockfiles whose warm tree `warmTreeIsCurrent` can verify for reuse. */
const WARMABLE_LOCKFILES: ReadonlySet<string> = new Set([
    "package-lock.json",
    "pnpm-lock.yaml",
]);

/** The tracked lockfile a package's default install freezes, if any. */
export type DetectedLockfile = (typeof LOCKFILE_INSTALLS)[number];

function detectedLockfile({
    packageDir,
    exists = existsSync,
}: {
    packageDir: string;
    exists?: Exists;
}): DetectedLockfile | undefined {
    for (const entry of LOCKFILE_INSTALLS) {
        if (exists(join(packageDir, entry[0]))) {
            return entry;
        }
    }
    return undefined;
}

/** Default restore command from the package's lockfile (npm fallback). */
export function defaultInstall({
    packageDir,
    exists = existsSync,
}: {
    packageDir: string;
    exists?: Exists;
}): string {
    return detectedLockfile({ packageDir, exists })?.[1] ?? "npm install";
}

/** Run a shell command with the package's local binaries ahead of PATH. */
export async function runWithLocalBin({
    runner,
    packageDir,
    workingRoot,
    command,
    env,
}: {
    runner: Runner;
    packageDir: string;
    workingRoot: string;
    command: string;
    /** Extra variables for the child, below the local-bin PATH edit. */
    env?: NodeJS.ProcessEnv;
}): Promise<CommandResult> {
    const binDirs = [
        join(packageDir, "node_modules", ".bin"),
        join(workingRoot, "node_modules", ".bin"),
    ];
    return runner({
        cmd: "sh",
        args: ["-c", command],
        cwd: packageDir,
        env: {
            ...process.env,
            ...env,
            PATH: [...binDirs, process.env.PATH ?? ""].join(":"),
        },
    });
}

/**
 * Is the warm package tree's node_modules current with its tracked lockfile?
 * npm's hidden lockfile (`node_modules/.package-lock.json`) must name every
 * lockfile package with the same version and integrity; pnpm's installed lock
 * (`node_modules/.pnpm/lock.yaml`) must equal `pnpm-lock.yaml` byte for byte.
 * Anything else (yarn, or an unreadable/malformed lock) cannot be verified and
 * is not current, so the caller installs.
 */
export function warmTreeIsCurrent({
    warmDir,
    lockfile,
}: {
    /** Package root holding the warm node_modules and the tracked lockfile. */
    warmDir: string;
    /** The tracked lockfile's filename. */
    lockfile: string;
}): boolean {
    if (lockfile === "package-lock.json") {
        return npmWarmTreeIsCurrent({ warmDir, lockfile });
    }
    if (lockfile === "pnpm-lock.yaml") {
        return filesEqual({
            first: join(warmDir, "node_modules", ".pnpm", "lock.yaml"),
            second: join(warmDir, lockfile),
        });
    }
    return false;
}

/**
 * Do the manifest and lockfile bytes match between the warm tree's root and
 * the working root? A frozen-lockfile install is deterministic, so byte-equal
 * inputs mean the warm tree is what an install would produce (#67).
 */
function manifestsMatch({
    warmDir,
    workDir,
    lockfile,
}: {
    warmDir: string;
    workDir: string;
    lockfile: string;
}): boolean {
    for (const name of ["package.json", lockfile]) {
        try {
            if (
                !readFileSync(join(warmDir, name)).equals(
                    readFileSync(join(workDir, name)),
                )
            ) {
                return false;
            }
        } catch {
            return false;
        }
    }
    return true;
}

/** Compare two files' bytes, treating any read failure as unequal. */
function filesEqual({
    first,
    second,
}: {
    first: string;
    second: string;
}): boolean {
    try {
        return readFileSync(first).equals(readFileSync(second));
    } catch {
        return false;
    }
}

/** Is an npm tree's hidden lockfile current with its package-lock.json? */
function npmWarmTreeIsCurrent({
    warmDir,
    lockfile,
}: {
    warmDir: string;
    lockfile: string;
}): boolean {
    try {
        return npmLockfileIsCurrent({
            tracked: readFileSync(join(warmDir, lockfile), "utf8"),
            installed: readFileSync(
                join(warmDir, "node_modules", ".package-lock.json"),
                "utf8",
            ),
        });
    } catch {
        return false;
    }
}

/**
 * Does a frozen-lockfile warm tree qualify for reuse of one package? The warm
 * tree must have an auto-detected lockfile, matching manifest and lockfile
 * bytes against the working root, and installed metadata current with that
 * lockfile.
 */
function warmTreeQualifies({
    warmRoot,
    workingRoot,
    dir,
    install,
    existsSyncFn,
}: {
    warmRoot: string;
    workingRoot: string;
    dir: string;
    install: string | false | undefined;
    existsSyncFn: Exists;
}): boolean {
    if (install !== undefined) {
        return false;
    }
    const warmDir = join(warmRoot, dir);
    const lock = detectedLockfile({
        packageDir: warmDir,
        exists: existsSyncFn,
    });
    return (
        lock !== undefined &&
        manifestsMatch({
            warmDir,
            workDir: join(workingRoot, dir),
            lockfile: lock[0],
        }) &&
        warmTreeIsCurrent({ warmDir, lockfile: lock[0] })
    );
}

/**
 * Try to satisfy one package from the warm tree instead of reinstalling it:
 * only an auto-detected frozen-lockfile install qualifies (a declared install
 * command and the no-lockfile npm fallback are nondeterministic). Reuse is a
 * copy into the working root — or nothing at all when the working root *is*
 * the warm root. The copy is bracketed by the source tree's stat identity: a
 * copy that raced a concurrent rebuild (a comply fix pass reinstalls in place)
 * is discarded (#67). A discarded copy is removed before the caller reinstalls
 * — yarn/pnpm frozen installs trust state files inside node_modules, so a torn
 * tree left in place could make the "fresh" install a no-op. A symlinked warm
 * tree is never reused: lstat records the link, not the content behind it, so
 * the bracket cannot see it. An *empty* tree is never reused either: a cold
 * named deps volume mounts an empty directory at the mount point, which is
 * what a fresh pin looks like, not a restore (#67).
 */
function reuseWarmTree({
    warmRoot,
    workingRoot,
    dir,
    install,
    existsSyncFn,
    copyFn,
}: {
    warmRoot: string | undefined;
    workingRoot: string;
    dir: string;
    install: string | false | undefined;
    existsSyncFn: Exists;
    copyFn: typeof cpSync;
}): boolean {
    if (warmRoot === undefined) {
        return false;
    }
    if (
        !warmTreeQualifies({
            warmRoot,
            workingRoot,
            dir,
            install,
            existsSyncFn,
        })
    ) {
        return false;
    }
    if (workingRoot === warmRoot) {
        return true;
    }
    const source = join(warmRoot, dir, "node_modules");
    const destination = join(workingRoot, dir, "node_modules");
    try {
        const before = snapshotTree(source);
        // `before` always holds the source itself, so one entry is an empty
        // tree: a cold volume mount, not a warm restore.
        if (!lstatSync(source).isSymbolicLink() && before.size > 1) {
            // Keep relative bin links relative: resolving them would bake the
            // source tree's absolute path into the copy (#67).
            copyFn(source, destination, {
                recursive: true,
                verbatimSymlinks: true,
            });
            if (!treeChanged(before, snapshotTree(source))) {
                return true;
            }
        }
    } catch {
        // A copy that threw (the source vanished mid-copy) is as unusable as
        // drift: fall through to the cleanup and a fresh install.
    }
    rmSync(destination, { recursive: true, force: true });
    return false;
}

/** What became of one restore target. */
type RestoreVerdict = "restored" | "reused" | "skipped";

/** Best-effort empty of a warm volume that failed mid-copy. */
function clearWarmDestination(destination: string): void {
    try {
        for (const entry of readdirSync(destination)) {
            rmSync(join(destination, entry), { recursive: true, force: true });
        }
    } catch {
        // A volume that vanished or cannot be cleaned stays unused.
    }
}

/** Only an auto-detected reusable frozen-lockfile install may warm the volume. */
function warmsVolume({
    pkg,
    packageDir,
    existsSyncFn,
}: {
    pkg: RestoreTarget;
    packageDir: string;
    existsSyncFn: Exists;
}): boolean {
    if (pkg.install !== undefined) {
        return false;
    }
    const lock = detectedLockfile({ packageDir, exists: existsSyncFn });
    return lock !== undefined && WARMABLE_LOCKFILES.has(lock[0]);
}

/**
 * A cold read-only run warms the empty dependency volume for later reads: copy
 * the freshly installed root `node_modules` into the warm checkout's mounted
 * volume. Root packages only — a nested package's tree stays in the scratch,
 * because only the root is mounted from the pin-keyed volume. A non-empty or
 * missing volume is left untouched, and a failed copy is a lost optimisation,
 * never a restore failure (decision D6).
 */
function warmVolumeAfterScratchInstall({
    warmRoot,
    workingRoot,
    dir,
    copyFn,
}: {
    warmRoot: string | undefined;
    workingRoot: string;
    dir: string;
    copyFn: typeof cpSync;
}): void {
    if (dir !== "" || warmRoot === undefined || workingRoot === warmRoot) {
        return;
    }
    const source = join(workingRoot, "node_modules");
    const destination = join(warmRoot, "node_modules");
    try {
        if (
            !lstatSync(destination).isDirectory() ||
            readdirSync(destination).length > 0
        ) {
            return;
        }
        for (const entry of readdirSync(source)) {
            // The scratch that made these links is deleted after the run;
            // verbatim keeps `.bin` symlinks relative so the volume moves.
            copyFn(join(source, entry), join(destination, entry), {
                recursive: true,
                verbatimSymlinks: true,
            });
        }
    } catch {
        // A missing or unwritable volume is a lost optimisation only.
        clearWarmDestination(destination);
    }
}

/**
 * Restore one resolved package: warm reuse first (see reuseWarmTree), then the
 * install command with local binaries ahead of PATH. A `failure` string is a
 * finding; `skipped` without one is a legitimate no-op (install: false).
 */
async function restoreOnePackage({
    pkg,
    dir,
    workingRoot,
    runner,
    existsSyncFn,
    warmRoot,
    copyFn,
}: {
    pkg: RestoreTarget;
    dir: string;
    workingRoot: string;
    runner: Runner;
    existsSyncFn: Exists;
    warmRoot: string | undefined;
    copyFn: typeof cpSync;
}): Promise<{ verdict: RestoreVerdict; failure?: string }> {
    const label = packageLabel(dir);
    const packageDir = join(workingRoot, dir);
    if (!existsSyncFn(join(packageDir, "package.json"))) {
        return { verdict: "skipped", failure: `no package.json at ${label}` };
    }
    if (pkg.install === false) {
        return { verdict: "skipped" };
    }
    if (
        reuseWarmTree({
            warmRoot,
            workingRoot,
            dir,
            install: pkg.install,
            existsSyncFn,
            copyFn,
        })
    ) {
        return { verdict: "reused" };
    }
    const command =
        pkg.install ?? defaultInstall({ packageDir, exists: existsSyncFn });
    const result = await runWithLocalBin({
        runner,
        packageDir,
        workingRoot,
        command,
    });
    if (result.status !== 0) {
        return {
            verdict: "skipped",
            failure: `${label}: install failed: ${failureDetail({ result })}`,
        };
    }
    if (warmsVolume({ pkg, packageDir, existsSyncFn })) {
        warmVolumeAfterScratchInstall({ warmRoot, workingRoot, dir, copyFn });
    }
    return { verdict: "restored" };
}

/**
 * Resolve and restore one package, or null when it resolves to a directory an
 * earlier package already restored.
 */
async function restorePackage({
    pkg,
    trackedFiles,
    seen,
    workingRoot,
    runner,
    existsSyncFn,
    warmRoot,
    copyFn,
}: {
    pkg: RestoreTarget;
    trackedFiles: string[];
    seen: Set<string>;
    workingRoot: string;
    runner: Runner;
    existsSyncFn: Exists;
    warmRoot?: string;
    copyFn: typeof cpSync;
}): Promise<{
    failure?: string;
    verdict?: "restored" | "reused" | "skipped";
} | null> {
    const resolved = resolvePackageDir({ files: trackedFiles, dir: pkg.dir });
    if ("error" in resolved) {
        return { failure: resolved.error };
    }
    if (seen.has(resolved.dir)) {
        return null;
    }
    seen.add(resolved.dir);
    return restoreOnePackage({
        pkg,
        dir: resolved.dir,
        workingRoot,
        runner,
        existsSyncFn,
        warmRoot,
        copyFn,
    });
}

/**
 * Restore every package's dependencies in `workingRoot`. Each package is
 * resolved from the tracked list, its manifest checked, and its install
 * command (declared, or auto-detected from the lockfile) run with local
 * binaries first. Returns the failure details, the number of packages
 * actually restored (a declared `install: false` is skipped, not a failure)
 * and the number satisfied from the warm tree instead (`warmRoot`, #67 —
 * see reuseWarmTree).
 */
export async function restoreNodePackages({
    workingRoot,
    trackedFiles,
    packages,
    runner,
    existsSyncFn = existsSync,
    warmRoot,
    copyFn = cpSync,
}: {
    workingRoot: string;
    trackedFiles: string[];
    packages: RestoreTarget[];
    runner: Runner;
    existsSyncFn?: Exists;
    /** The root a previous pass restored into; enables warm reuse (#67). */
    warmRoot?: string;
    copyFn?: typeof cpSync;
}): Promise<{ failures: string[]; restored: number; reused: number }> {
    const failures: string[] = [];
    const seen = new Set<string>();
    let restored = 0;
    let reused = 0;

    // Serial by construction: each install writes a shared node_modules tree,
    // so parallel restores would race. The reducer keeps that order without an
    // awaited loop body (Sonar S9382).
    await packages.reduce<Promise<void>>(async (previous, pkg) => {
        await previous;
        const outcome = await restorePackage({
            pkg,
            trackedFiles,
            seen,
            workingRoot,
            runner,
            existsSyncFn,
            warmRoot,
            copyFn,
        });
        if (outcome === null) {
            return;
        }
        if (outcome.failure !== undefined) {
            failures.push(outcome.failure);
        }
        if (outcome.verdict === "reused") {
            reused += 1;
        }
        if (outcome.verdict === "restored") {
            restored += 1;
        }
    }, Promise.resolve());

    return { failures, restored, reused };
}
