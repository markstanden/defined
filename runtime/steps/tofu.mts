// steps/tofu.mts — OpenTofu: fmt, tflint, init, validate.
//
// Tools:    tofu (OpenTofu), tflint
// Config:   .defined.json "tofu.dirs" (optional) — explicit module directories;
//           absent means auto-discover the top-most tracked .tf directories.
//           tflint otherwise picks up the project's .tflint.hcl when present.
// Fix:      tofu fmt -write and tflint --fix in the repo. This is the repair
//           pass (#65): the fmt check and the tflint/init/validate module
//           checks run once, in the authoritative no-fix verification pass — a
//           fix that leaves diffs can never read as success. tflint --init runs
//           in the scratch copy so plugin setup cannot dirty the checkout.
// No-fix:   fmt checks the mode's working root; tflint/init/validate always
//           run in the shared /tmp scratch copy of the git scope in both modes
//           (a tracked `.terraform.lock.hcl` is never rewritten by the gate in
//           any mode; a repo that wants a lock update runs `tofu init` itself).
//           `tofu init` writes .terraform/ and a lock file, which a read-only
//           verify/CI mount or a compliant `comply` run must not dirty.
//
// Detection is sync and data-driven: activation = at least one tracked *.tf file.
// fmt is scoped to the tracked .tf files (git scope), never a recursive walk of
// the filesystem — that would descend into gitignored .terraform/modules copies.
// tflint/init/validate run once per module directory, so a monorepo module in a
// subdirectory (no root .tf) is actually checked, not silently skipped.
// The runner is injected so tests need no host binaries.

import { dirname, join } from "node:path";

import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import {
    failed,
    passed,
    skipped,
    type StepResult,
} from "../core/step-result.mts";
import {
    cleanupScratch,
    resolveWorkingRoot,
    type Scratch,
} from "../lib/scratch.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import { loadConfig } from "../lib/config.mts";
import { tofuPluginEnv } from "../lib/cache.mts";

export interface TofuRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box: module checks always run in a copy, in both modes. */
    scratch?: Scratch;
    /** True for `scan`: run the fmt check only, never tflint/init/validate. */
    staticTier?: boolean;
    /** Write-capable invocation: fmt checks/repairs in the repo (comply). */
    repoWritable?: boolean;
    /** Shared cache root: OpenTofu's provider plugin cache lives under it. */
    cacheDir?: string;
}

type Runner = typeof run;
type ConfigFs = Pick<FileSystem, "readText">;

/** Tracked OpenTofu modules; the tofu step's fmt/init/validate/tflint scope. */
export function filterTofuFiles({ files }: { files: string[] }): string[] {
    return files.filter((file) => file.endsWith(".tf"));
}

/**
 * The module directories to lint/init/validate: every directory holding a
 * tracked .tf file, reduced to the top-most ones. The repo root (".") is always
 * kept as its own module; a deeper dir is dropped when it has a discovered
 * ancestor other than "." (its parent module already covers it). Sorted for
 * deterministic output.
 */
export function tfDirectories({ files }: { files: string[] }): string[] {
    const dirs = new Set<string>();
    for (const file of filterTofuFiles({ files })) {
        dirs.add(dirname(file));
    }
    return [...dirs]
        .filter((dir) => !hasModuleAncestor({ dir, dirs }))
        .sort(comparePaths);
}

/** Codepoint order for paths: deterministic and locale-independent. */
function comparePaths(a: string, b: string): number {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

/** True when `dir` sits below a discovered module dir other than the root. */
function hasModuleAncestor({
    dir,
    dirs,
}: {
    dir: string;
    dirs: Set<string>;
}): boolean {
    let parent = dirname(dir);
    while (parent !== "." && parent !== "/" && parent !== "") {
        if (dirs.has(parent)) {
            return true;
        }
        const next = dirname(parent);
        if (next === parent) {
            break;
        }
        parent = next;
    }
    return false;
}

function runTofuCommand(
    runner: Runner,
    args: string[],
    cwd: string,
): Promise<CommandResult> {
    return runner({ cmd: "tofu", args, cwd });
}

function runTflintCommand(
    runner: Runner,
    args: string[],
    cwd: string,
): Promise<CommandResult> {
    return runner({ cmd: "tflint", args, cwd });
}

/**
 * Repair's tflint mutation for one module directory: `--init` in the scratch
 * copy (so a project .tflint.hcl's plugins are present — a prerequisite), then
 * `--fix` in the repo so the edits apply. Returns a failure notice naming the
 * directory, or null when the fixer ran.
 */
async function runTflintFixes({
    runner,
    initCwd,
    fixCwd,
    dir,
}: {
    runner: Runner;
    initCwd: string;
    fixCwd: string;
    dir: string;
}): Promise<string | null> {
    const tflintInit = await runTflintCommand(runner, ["--init"], initCwd);
    if (tflintInit.status !== 0) {
        return `tofu: tflint --init failed in ${dir}: ${failureDetail({
            result: tflintInit,
        })}`;
    }
    const tflintFix = await runTflintCommand(runner, ["--fix"], fixCwd);
    // tflint --fix: 0 clean, 2 issues found (left for verification), anything
    // else — a timeout or signal included, status null — is an execution error.
    if (tflintFix.status !== 0 && tflintFix.status !== 2) {
        return `tofu: tflint --fix failed in ${dir}: ${failureDetail({
            result: tflintFix,
        })}`;
    }
    return null;
}

/**
 * Verify tflint, init and validate for one module directory. Returns a failure
 * notice naming the directory, or null when the directory is clean.
 */
async function runModuleChecks({
    runner,
    cwd,
    dir,
}: {
    runner: Runner;
    cwd: string;
    dir: string;
}): Promise<string | null> {
    // --init first so a project .tflint.hcl's plugins land in the plugin cache;
    // then lint. Exit 0 clean / 1 error / 2 issues found.
    const tflintInit = await runTflintCommand(runner, ["--init"], cwd);
    if (tflintInit.status !== 0) {
        return `tofu: tflint --init failed in ${dir}: ${failureDetail({
            result: tflintInit,
        })}`;
    }

    const tflint = await runTflintCommand(runner, [], cwd);
    if (tflint.status !== 0) {
        return `tofu: tflint found issues in ${dir}:\n${tflint.stdout.trim()}`;
    }

    // -backend=false skips backend init (still fetches providers).
    const init = await runTofuCommand(runner, ["init", "-backend=false"], cwd);
    if (init.status !== 0) {
        return `tofu: init failed in ${dir}: ${failureDetail({ result: init })}`;
    }

    const validate = await runTofuCommand(runner, ["validate"], cwd);
    if (validate.status !== 0) {
        return `tofu: validate failed in ${dir}: ${failureDetail({
            result: validate,
        })}`;
    }
    return null;
}

/**
 * Repair's fmt mutation: `-write` over the exact git scope. Returns the failed
 * result, or null when the write succeeded.
 */
async function runFmtPhase({
    runner,
    workingRoot,
    tfFiles,
}: {
    runner: Runner;
    workingRoot: string;
    tfFiles: string[];
}): Promise<StepResult | null> {
    // fmt: exact git scope — the tracked .tf files, never a recursive walk.
    const fmtWrite = await runTofuCommand(
        runner,
        ["fmt", "-write", ...tfFiles],
        workingRoot,
    );
    if (fmtWrite.status !== 0) {
        return failed({
            notice: `tofu: fmt -write failed: ${failureDetail({ result: fmtWrite })}`,
        });
    }
    return null;
}

/**
 * Verification's fmt check: `-check` over the exact git scope. Returns the
 * failed result, or null when formatting is clean.
 */
async function runFmtCheck({
    runner,
    workingRoot,
    tfFiles,
}: {
    runner: Runner;
    workingRoot: string;
    tfFiles: string[];
}): Promise<StepResult | null> {
    const fmtCheck = await runTofuCommand(
        runner,
        ["fmt", "-check", ...tfFiles],
        workingRoot,
    );
    if (fmtCheck.status !== 0) {
        return failed({ notice: "tofu: fmt found diffs (run with --fix)" });
    }
    return null;
}

/**
 * Repair (fix): the mutations — tofu fmt -write, then tflint --init/--fix per
 * module directory. The fmt check and tflint/init/validate checks belong to the
 * single authoritative no-fix verification pass (#65).
 */
async function runTofuRepair({
    ctx,
    runner,
    fs,
    trackedFiles,
    workingRoot,
    moduleRoot,
    tfFiles,
}: {
    ctx: TofuRunContext;
    runner: Runner;
    fs: ConfigFs;
    trackedFiles: string[];
    workingRoot: string;
    moduleRoot: string;
    tfFiles: string[];
}): Promise<StepResult> {
    const fmtFailure = await runFmtPhase({
        runner,
        workingRoot,
        tfFiles,
    });
    if (fmtFailure !== null) {
        return fmtFailure;
    }

    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
    const dirs = config.tofu?.dirs ?? tfDirectories({ files: trackedFiles });
    for (const dir of dirs) {
        const failure = await runTflintFixes({
            runner,
            initCwd: join(moduleRoot, dir),
            fixCwd: join(workingRoot, dir),
            dir,
        });
        if (failure) {
            return failed({ notice: failure });
        }
    }

    return passed({
        notice: `tofu: formatted ${tfFiles.length} file(s); tflint --fix applied in ${dirs.length} module dir(s)`,
    });
}

/**
 * Verification (no-fix): tofu fmt -check, then tflint/init/validate per module
 * directory. The authoritative judgement.
 */
async function runTofuVerify({
    ctx,
    runner,
    fs,
    trackedFiles,
    workingRoot,
    moduleRoot,
    tfFiles,
}: {
    ctx: TofuRunContext;
    runner: Runner;
    fs: ConfigFs;
    trackedFiles: string[];
    workingRoot: string;
    moduleRoot: string;
    tfFiles: string[];
}): Promise<StepResult> {
    const fmtFailure = await runFmtCheck({ runner, workingRoot, tfFiles });
    if (fmtFailure !== null) {
        return fmtFailure;
    }
    if (ctx.staticTier === true) {
        return passed({
            notice: `tofu: fmt clean (${tfFiles.length} file(s))`,
        });
    }

    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
    const dirs = config.tofu?.dirs ?? tfDirectories({ files: trackedFiles });
    for (const dir of dirs) {
        const failure = await runModuleChecks({
            runner,
            cwd: join(moduleRoot, dir),
            dir,
        });
        if (failure) {
            return failed({ notice: failure });
        }
    }

    return passed({
        notice: `tofu: fmt/tflint/init/validate clean (${tfFiles.length} file(s), ${dirs.length} module dir(s))`,
    });
}

/**
 * Give only the `tofu` child the plugin-cache environment; tflint keeps its
 * own environment. Absent cache config returns the runner unchanged.
 */
function tofuScopedRunner({
    runner,
    env,
}: {
    runner: Runner;
    env?: NodeJS.ProcessEnv;
}): Runner {
    if (env === undefined) {
        return runner;
    }
    return (options, spawnFn) =>
        runner(options.cmd === "tofu" ? { ...options, env } : options, spawnFn);
}

/**
 * Run the tofu step over the tracked .tf files: repair mutations only in fix
 * mode, the full checks in no-fix mode (#65). `fmt` is file-scoped; `tflint`
 * and `validate` run per module directory derived from those files. Returns
 * skip when no .tf files tracked; fail naming the failing phase/dir.
 */
export async function runTofuStep({
    ctx,
    trackedFiles,
    scratchFiles = trackedFiles,
    runner = run,
    fs = nodeFs,
}: {
    ctx: TofuRunContext;
    /** The content-check scope: the *.tf files `fmt` reports on. */
    trackedFiles: string[];
    /** The whole git inventory: the working copy is materialised from it. */
    scratchFiles?: string[];
    runner?: Runner;
    fs?: ConfigFs;
}): Promise<StepResult> {
    const tfFiles = filterTofuFiles({ files: trackedFiles });
    if (tfFiles.length === 0) {
        return skipped({ notice: "tofu: no tracked *.tf files" });
    }

    const ownsScratch = ctx.scratch === undefined;
    const scratch: Scratch = ctx.scratch ?? { dir: null };
    try {
        const workingRoot = resolveWorkingRoot({
            mode: ctx.mode,
            repoRoot: ctx.repoRoot,
            scratch,
            files: scratchFiles,
            target: ctx.repoWritable === true ? "repo" : undefined,
        });
        const moduleRoot = resolveWorkingRoot({
            mode: ctx.mode,
            repoRoot: ctx.repoRoot,
            scratch,
            files: scratchFiles,
            target: "scratch",
        });

        const args = {
            ctx,
            runner: tofuScopedRunner({
                runner,
                env: tofuPluginEnv({ cacheDir: ctx.cacheDir }),
            }),
            fs,
            trackedFiles,
            workingRoot,
            moduleRoot,
            tfFiles,
        };
        return ctx.mode === "fix"
            ? await runTofuRepair(args)
            : await runTofuVerify(args);
    } finally {
        if (ownsScratch) {
            cleanupScratch(scratch);
        }
    }
}
