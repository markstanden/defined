// steps/node-deps.mts — Node/JS dependency restore, shared by the node family.
//
// Tools:    the consumer's package manager (npm/yarn/pnpm), or a declared
//           install command — never the gate's global tools.
// Config:   .defined.json "node.packages" (or the flat "dir"/"install" form)
//           declares what to restore. Independently, when a consumer Prettier
//           config is tracked at the repo root, the root package is restored
//           too, so a config-declared plugin resolves on a fresh checkout
//           (issue #40) — prettier resolves plugins relative to that config.
// Fix:      restores into the repo (rw mount), where the node family then runs.
// No-fix:   restores into the /tmp scratch copy of the git scope, shared with
//           `node`, `node-checks` and `node-coverage` via ctx.scratch, so a
//           read-only verify never writes node_modules into the checkout.
// Skip:     nothing to restore (no declared packages and no consumer config).
// Reuse:    both passes reuse a current warm tree when the manifest + lockfile
//           bytes still match and the installed metadata is current (a
//           frozen-lockfile install is deterministic): fix mode skips the
//           install in place, no-fix copies the repo tree into the scratch
//           copy — see restoreNodePackages (#67).
//
// Restore is owned here so it happens once per pass, before formatting and
// checks. `node-checks` no longer installs; it runs the consumer's checks
// against what this step restored. Running this before `node` is not merely a
// reorder: restore and formatting resolve the same working root, so plugins
// load from where the dependencies actually are.
// The runner and existsSync are injected so tests need no host binaries.

import { cpSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import {
    failed,
    passed,
    skipped,
    type StepResult,
} from "../lib/step-result.mts";
import { resolveWorkingRoot, type Scratch } from "../lib/scratch.mts";
import { run } from "../../lib/proc.mts";
import { loadConfig, type DefinedConfig } from "../lib/config.mts";
import {
    packagesToRestore,
    resolvePackageDir,
    type RestoreTarget,
    type RootConfigKind,
} from "../lib/node-package-plan.mts";
import { restoreNodePackages } from "../lib/node-packages.mts";

export interface NodeDepsRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): one copy serves the write-capable steps. */
    scratch?: Scratch;
    /**
     * True for `scan`: restore only a root package — a declared root under its
     * own install policy when one exists, else a config-triggered root — never
     * a declared nested package.
     */
    staticTier?: boolean;
    /** Write-capable invocation: no-fix restores in the repo (comply). */
    repoWritable?: boolean;
}

type Runner = typeof run;
type Exists = typeof existsSync;

/**
 * The declared packages rooted at the repo: under the static tier a declared
 * root keeps its install policy, while declared nested packages belong to
 * dynamic commands. A dirless declaration resolves to the sole tracked
 * manifest, which is the root when that manifest is tracked there.
 */
function rootDeclaredTargets({
    declared,
    trackedFiles,
}: {
    declared: RestoreTarget[];
    trackedFiles: string[];
}): RestoreTarget[] {
    return declared.filter((target) => {
        const resolved = resolvePackageDir({
            files: trackedFiles,
            dir: target.dir,
        });
        return "dir" in resolved && resolved.dir === "";
    });
}

/** The restore targets the consumer config implies; a disabled ESLint omits it. */
function configRestoreTargets({
    config,
    trackedFiles,
    staticTier,
}: {
    config: DefinedConfig;
    trackedFiles: string[];
    staticTier?: boolean;
}): RestoreTarget[] {
    const rootConfigs: RootConfigKind[] =
        config.eslint?.disable === true ? ["prettier"] : ["prettier", "eslint"];
    const declared = config.node?.packages ?? [];
    if (staticTier !== true) {
        return packagesToRestore({ declared, trackedFiles, rootConfigs });
    }
    const triggered = packagesToRestore({
        declared: [],
        trackedFiles,
        rootConfigs,
    });
    if (triggered.length === 0) {
        return [];
    }
    const declaredRoot = rootDeclaredTargets({ declared, trackedFiles });
    return declaredRoot.length > 0 ? declaredRoot : triggered;
}

type RestoreSummary = {
    failures: string[];
    restored: number;
    reused: number;
};

/**
 * Present a restore summary: failures name every package; a pass distinguishes
 * warm reuse from fresh installs so cache hits are visible in the report (#67).
 */
function toStepResult({
    failures,
    restored,
    reused,
}: RestoreSummary): StepResult {
    if (failures.length > 0) {
        return failed({ notice: `node-deps: ${failures.join("; ")}` });
    }
    if (restored === 0 && reused === 0) {
        return skipped({ notice: "node-deps: no dependencies to restore" });
    }
    const counts = [
        ...(reused > 0 ? [`reused ${reused} warm tree(s)`] : []),
        ...(restored > 0 ? [`restored ${restored} package(s)`] : []),
    ];
    return passed({ notice: `node-deps: ${counts.join("; ")}` });
}

/**
 * Restore the consumer's Node dependencies for the pass. Skips cleanly when
 * there is nothing to restore; otherwise fails naming every package whose
 * restore failed.
 */
export async function runNodeDepsStep({
    ctx,
    trackedFiles,
    runner = run,
    readFileFn = readFile,
    existsSyncFn = existsSync,
    copyFn = cpSync,
}: {
    ctx: NodeDepsRunContext;
    /**
     * The whole git inventory: dependency restore is machinery, so the content
     * scope never narrows it — a config-declared plugin must resolve wherever
     * its manifest lives.
     */
    trackedFiles: string[];
    runner?: Runner;
    readFileFn?: typeof readFile;
    existsSyncFn?: Exists;
    /** The copy seam; a test injects a copy that races the source. */
    copyFn?: typeof cpSync;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot, readFileFn });
    const packages = configRestoreTargets({
        config,
        trackedFiles,
        staticTier: ctx.staticTier,
    });
    if (packages.length === 0) {
        return skipped({ notice: "node-deps: no dependencies to restore" });
    }

    const workingRoot = resolveWorkingRoot({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        files: trackedFiles,
        target: ctx.repoWritable === true ? "repo" : undefined,
    });
    return toStepResult(
        await restoreNodePackages({
            workingRoot,
            trackedFiles,
            packages,
            runner,
            existsSyncFn,
            warmRoot: ctx.repoRoot,
            copyFn,
        }),
    );
}
