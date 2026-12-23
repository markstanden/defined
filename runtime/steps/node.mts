// steps/node.mts — Node/JS projects: repo-wide formatting via Oxfmt.
//
// Tools:    oxfmt (default) or prettier when `.defined.json` `formatter` is
//           "prettier"; each formatter has its own per-file content cache,
//           keyed by its tool/version, effective ignore/config discovery and
//           `.editorconfig` inputs. Oxfmt uses its own defaults, ignores
//           consumer Prettier configs, and discovers `.oxfmtrc.json(c)` and
//           `oxfmt.config.ts(mts)` files.
// Config:   Oxfmt uses its defaults + the shared prettierignore. Prettier uses
//           runtime/config/prettier.config.mjs (pure defaults) + prettierignore,
//           passed explicitly (--config/--ignore-path) so they travel with the
//           gate. A consumer-owned prettier config at the repo root wins when
//           present (see prettierConfigArgs). Indentation comes from the
//           project's .editorconfig, which prettier reads natively and gives
//           higher priority than --config (verified 2026-08-30) — so a repo
//           opting into .editorconfig makes the formatters, shfmt and IDEs agree
//           from one source, and a consumer config cannot break the indent
//           invariant. NOTE (2026-08-30): prettier resolves ignore patterns
//           relative to the ignore FILE, not CWD (getRelativePath(file,
//           ignoreFile)) — a travelling/temp ignore must live at the repo root
//           for repo-relative directory patterns to match.
// Fix:      Write only (oxfmt --write / prettier --write). This is the repair
//           pass (#65): the check-only run happens once, in the authoritative
//           no-fix verification pass — a fix that leaves diffs is caught there,
//           never read as success here. (A read-only verify cannot write, so it
//           checks the scratch copy.)
//
// Scope is git's (decision: "gate scope = git scope"). The node formatter runs
// over the gate's tracked list (git ls-files -co --exclude-standard — tracked
// plus untracked-but-not-ignored) filtered to the extensions it can parse, NOT
// over the whole CWD tree: a whole-tree walk would format gitignored build dirs
// (bin/obj/dist) and make local vs CI disagree. Build dirs are gitignored, so
// they are absent from the tracked list by construction. The travelling ignore
// still excludes committed-but-not-formatter files (lockfiles, toml, properties)
// and a consumer's own .prettierignore stays additive for the rare
// committed-but-exempt case.
//
// Detection is sync and data-driven: activation = at least one tracked
// package.json (any depth) OR a tracked *.md file. Formatting is repo-wide
// (markdown, JSON/JSONC, YAML, CSS) regardless of Node, so a docs-only repo
// still gets markdown formatting — the house formatter claims repo-wide scope
// and the step must honour it. ESLint/tsc/vitest are not here: they run in the
// dedicated `node-checks` step, against the dependencies `node-deps` restored
// (issue #19/#21/#40).
//
// Working root: prettier runs in the same directory the node family restores
// and checks in — the repo for fix, the shared /tmp scratch copy for no-fix —
// so a consumer config that declares plugins resolves them from the restored
// dependencies on a fresh checkout (issue #40). The runner is injected so tests
// need no host binaries.

import { join } from "node:path";

import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepDiagnostic,
    type StepResult,
} from "../core/step-result.mts";
import { resolveWorkingRoot, type Scratch } from "../lib/scratch.mts";
import { run } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import { gateConfigPath, toolVersionsPath } from "../lib/config-path.mts";
import { filterPackageJsons } from "../core/node-package-plan.mts";
import { CONSUMER_PRETTIER_CONFIGS } from "../core/prettier-config.mts";
import { DEFAULT_NODE_FORMATTER } from "../core/config-parse.mts";
import type { NodeFormatter } from "../lib/config.mts";
import {
    createFileCache,
    hashFileOr,
    partitionByHash,
    readTextFile,
    type FileCache,
} from "../lib/cache.mts";
import {
    identityHash,
    relativeImportSpecifiers,
    reportCacheMetric,
    sha256Hex,
} from "../lib/cache-metrics.mts";

export interface NodeRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): the same copy node-deps restored into. */
    scratch?: Scratch;
    /** Content-cache root (#68); caching is off when absent. */
    cacheDir?: string;
    /** Opt-in metric sink (`--timings`); metrics are silent without it. */
    notify?: (line: string) => void;
    /** Write-capable invocation: no-fix formats in the repo (comply). */
    repoWritable?: boolean;
    /** Resolved node formatter; omitted means the house oxfmt default. */
    formatter?: NodeFormatter;
    /**
     * Opted-in gate-owned target paths (`.defined.json` seed). They stay at
     * the gate's copy, so a consumer formatter must neither rewrite nor judge
     * them — bootstrap owns their content.
     */
    gateOwnedFiles?: readonly string[];
}

type Runner = typeof run;

/** Tracked markdown files; the node step formats the `.md` scope with the formatter. */
export function filterMarkdownFiles({ files }: { files: string[] }): string[] {
    return files.filter((file) => file.endsWith(".md"));
}

/**
 * File extensions the node formatters can parse with pure defaults (no
 * plugins) — verified 2026-09-06 against prettier 3.9.6 in the gate image.
 * Files outside this set are never handed to a formatter as explicit paths:
 * a formatter errors on an explicitly-listed file it cannot parse ("No parser
 * could be inferred"), whereas a whole-tree walk silently skips it.
 */
export const PRETTIER_EXTENSIONS = [
    "js",
    "mjs",
    "cjs",
    "jsx",
    "ts",
    "mts",
    "cts",
    "tsx",
    "json",
    "jsonc",
    "json5",
    "yml",
    "yaml",
    "md",
    "markdown",
    "mdx",
    "css",
    "scss",
    "less",
    "html",
    "htm",
    "vue",
    "graphql",
    "gql",
    "hbs",
    "handlebars",
] as const;

/**
 * Keep only the tracked files the formatter can parse. The input is already
 * git-scoped (tracked + untracked-but-not-ignored), so gitignored build dirs
 * never reach it and no per-tool build-dir ignore is needed.
 */
export function filterPrettierFiles({
    files,
    gateOwnedFiles = [],
}: {
    files: string[];
    gateOwnedFiles?: readonly string[];
}): string[] {
    const owned = new Set(gateOwnedFiles);
    return files.filter((file) => {
        const dot = file.lastIndexOf(".");
        if (dot === -1) {
            return false;
        }
        const ext = file.slice(dot + 1);
        return (PRETTIER_EXTENSIONS as readonly string[]).includes(ext) && !owned.has(file);
    });
}

/**
 * Effective prettier ignore args. The gate's travelling ignore is the base
 * (generic patterns like coverage/ and *.toml match from any location); the
 * host repo's own `.prettierignore` (if present) is additive and resolves
 * correctly because it sits at the repo root. prettier combines repeated
 * --ignore-path flags (its ignorePath is an array), and resolves each file's
 * patterns relative to that file's own location (getRelativePath) — so a
 * merged temp file would silently no-op repo-relative directory patterns.
 */
export async function prettierIgnoreArgs({
    repoRoot,
    fs = nodeFs,
}: {
    repoRoot: string;
    fs?: Pick<FileSystem, "existsSync">;
}): Promise<string[]> {
    const basePath = gateConfigPath({ name: "prettierignore" });
    const args = ["--ignore-path", basePath];
    if (fs.existsSync({ path: join(repoRoot, ".prettierignore") })) {
        args.push("--ignore-path", join(repoRoot, ".prettierignore"));
    }
    return args;
}

/**
 * Effective prettier config args. The gate's own config travels with the image
 * so a repo with no preferences still formats to house defaults; a
 * consumer-owned config at the repo root wins when present, so a project can
 * express its own Prettier preferences without forking the gate. Indentation
 * stays owned by `.editorconfig` (installed when seed names it): prettier gives
 * `.editorconfig` higher priority than `--config`, so the two cannot disagree.
 *
 * `repoRoot` here is the pass's working root: for no-fix it is the scratch
 * copy, which is where node-deps restored the consumer's plugins, so a
 * config-declared plugin resolves (issue #40).
 */
export async function prettierConfigArgs({
    repoRoot,
    fs = nodeFs,
}: {
    repoRoot: string;
    fs?: Pick<FileSystem, "existsSync">;
}): Promise<string[]> {
    const consumer = consumerPrettierConfigPath({ workingRoot: repoRoot, fs });
    return ["--config", consumer ?? gateConfigPath({ name: "prettier.config.mjs" })];
}

/** The consumer prettier config prettier will load from `workingRoot`, if any. */
function consumerPrettierConfigPath({
    workingRoot,
    fs,
}: {
    workingRoot: string;
    fs: Pick<FileSystem, "existsSync">;
}): string | undefined {
    for (const name of CONSUMER_PRETTIER_CONFIGS) {
        const candidate = join(workingRoot, name);
        if (fs.existsSync({ path: candidate })) {
            return candidate;
        }
    }
    return undefined;
}

// prettier --check writes `[warn] <file>` per unformatted file to stderr, then
// a summary line ("[warn] Code style issues found in N files...") which is not
// a file.
const PRETTIER_WARN = /^\[warn\] (.+)$/u;

/** Every unformatted file prettier named, as a structured diagnostic. */
export function parsePrettierFindings({ stderr }: { stderr: string }): StepDiagnostic[] {
    const errors: StepDiagnostic[] = [];
    for (const raw of stderr.split("\n")) {
        const match = PRETTIER_WARN.exec(raw.trim());
        if (match === null) {
            continue;
        }
        const file = match[1]!;
        if (file.startsWith("Code style issues")) {
            continue;
        }
        errors.push({
            kind: "finding",
            file,
            message: "unformatted (run prettier --write)",
        });
    }
    return errors;
}

/**
 * Run prettier over the git-scoped tracked files prettier can parse when the
 * project is a Node project or has markdown. Returns skip with a notice when
 * neither exists, or when no tracked file is prettier-parseable; fail naming
 * the unformatted-file count otherwise.
 */
export async function runNodeStep({
    ctx,
    trackedFiles,
    scratchFiles = trackedFiles,
    runner = run,
    fs = nodeFs,
}: {
    ctx: NodeRunContext;
    /** The content-check scope: the files prettier reports on. */
    trackedFiles: string[];
    /**
     * The whole git inventory. The working copy, the consumer config probe and
     * the cache identity use it, so narrowing the scope never starves the
     * scratch or hides a governing `.editorconfig` from the identity.
     */
    scratchFiles?: string[];
    runner?: Runner;
    fs?: Pick<FileSystem, "existsSync">;
}): Promise<StepResult> {
    // What kind of project this is — Node, docs, or neither — is a whole-repo
    // fact, so both probes read the full inventory: a scope that names only
    // source files must not silence prettier on them. The files it checks are
    // the scoped list.
    const manifests = filterPackageJsons({ files: scratchFiles });
    const markdownFiles = filterMarkdownFiles({ files: scratchFiles });
    if (manifests.length === 0 && markdownFiles.length === 0) {
        return skipped({
            notice: "node: no tracked package.json or *.md files",
        });
    }

    // Gate scope = git scope: format exactly the tracked files prettier can
    // parse (see module header). Gitignored build dirs never appear here.
    // Seeded gate-owned artefacts are installed from the image and stay at
    // that copy, so the formatter never rewrites or judges them.
    const prettierFiles = filterPrettierFiles({
        files: trackedFiles,
        gateOwnedFiles: ctx.gateOwnedFiles,
    });
    if (prettierFiles.length === 0) {
        return skipped({
            notice: "node: no tracked files the formatter can parse",
        });
    }

    // The same working root node-deps restored into: repo for fix, shared
    // scratch copy for no-fix. Prettier's own file paths stay repo-relative
    // (the scratch mirrors the repo layout), but config, ignore file and CWD
    // must point at the working root so consumer plugins resolve.
    const workingRoot = resolveWorkingRoot({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        files: scratchFiles,
        target: ctx.repoWritable === true ? "repo" : undefined,
    });
    const ignoreArgs = await prettierIgnoreArgs({ repoRoot: workingRoot, fs });
    const summary = `${manifests.length} package(s), ${markdownFiles.length} md, ${prettierFiles.length} parseable`;
    if (nodeFormatterFor(ctx) === "oxfmt") {
        return runOxfmtStep({
            ctx,
            files: prettierFiles,
            ignoreArgs,
            workingRoot,
            trackedFiles: scratchFiles,
            runner,
            summary,
        });
    }
    const sharedArgs = [
        ...(await prettierConfigArgs({ repoRoot: workingRoot, fs })),
        ...ignoreArgs,
    ];

    // Repair (#65): mutate only. prettier --write rewrites the tree; the check
    // belongs to the single authoritative no-fix pass, never here. A cached
    // clean verdict skips the file under the verification pass's identity.
    if (ctx.mode === "fix") {
        return repairNode({
            ctx,
            prettierFiles,
            sharedArgs,
            workingRoot,
            trackedFiles: scratchFiles,
            runner,
            fs,
        });
    }

    // Verification: prettier --check decides, via the content cache where the
    // house config lets per-file reuse (#68).
    return verifyNode({
        ctx,
        prettierFiles,
        sharedArgs,
        workingRoot,
        trackedFiles: scratchFiles,
        runner,
        fs,
        summary,
    });
}

/** The resolved node formatter for a pass, applying the house default. */
function nodeFormatterFor(ctx: NodeRunContext): NodeFormatter {
    return ctx.formatter ?? DEFAULT_NODE_FORMATTER;
}

/** Dispatch one oxfmt pass, keeping the main node step's branching shallow. */
function runOxfmtStep({
    ctx,
    files,
    ignoreArgs,
    workingRoot,
    trackedFiles,
    runner,
    summary,
}: {
    ctx: NodeRunContext;
    files: string[];
    ignoreArgs: string[];
    workingRoot: string;
    trackedFiles: string[];
    runner: Runner;
    summary: string;
}): Promise<StepResult> {
    if (ctx.mode === "fix") {
        return repairOxfmt({ ctx, files, ignoreArgs, workingRoot, trackedFiles, runner });
    }
    return verifyOxfmt({
        ctx,
        files,
        ignoreArgs,
        workingRoot,
        trackedFiles,
        runner,
        summary,
    });
}

/** Repair with oxfmt, skipping files with a cached clean oxfmt verdict. */
async function repairOxfmt({
    ctx,
    files,
    ignoreArgs,
    workingRoot,
    trackedFiles,
    runner,
}: {
    ctx: NodeRunContext;
    files: string[];
    ignoreArgs: string[];
    workingRoot: string;
    trackedFiles: string[];
    runner: Runner;
}): Promise<StepResult> {
    const cache = oxfmtFileCache({ ctx, trackedFiles, workingRoot });
    let repairFiles = files;
    if (cache !== undefined) {
        const { cached } = partitionByHash<boolean>({
            paths: files,
            workingRoot,
            cache,
        });
        repairFiles = files.filter((file) => cached.get(file) !== true);
    }
    if (repairFiles.length === 0) {
        return passed({ notice: "node: oxfmt formatted 0 file(s)" });
    }
    const write = await runner({
        cmd: "oxfmt",
        args: ["--write", ...ignoreArgs, ...repairFiles],
        cwd: workingRoot,
    });
    if (write.status !== 0) {
        return errored({
            message: `node: oxfmt --write failed: ${failureDetail({
                result: write,
            })}`,
        });
    }
    return passed({
        notice: `node: oxfmt formatted ${repairFiles.length} file(s)`,
    });
}

/** The authoritative no-fix oxfmt check, via the per-file oxfmt cache. */
async function verifyOxfmt({
    ctx,
    files,
    ignoreArgs,
    workingRoot,
    trackedFiles,
    runner,
    summary,
}: {
    ctx: NodeRunContext;
    files: string[];
    ignoreArgs: string[];
    workingRoot: string;
    trackedFiles: string[];
    runner: Runner;
    summary: string;
}): Promise<StepResult> {
    const cache = oxfmtFileCache({ ctx, trackedFiles, workingRoot });
    if (cache === undefined) {
        return runOxfmtCheck({ files, ignoreArgs, workingRoot, runner, summary });
    }
    const { cached, missing, hashes } = partitionByHash<boolean>({
        paths: files,
        workingRoot,
        cache,
    });
    const dirty = cachedDirtyFiles({ cached });
    const outcome =
        missing.length > 0
            ? await checkOxfmt({ files: missing, ignoreArgs, workingRoot, runner })
            : { findings: [] };
    if ("error" in outcome) {
        return errored({ message: outcome.error });
    }
    for (const finding of outcome.findings) {
        dirty.add(finding.file ?? "");
    }
    recordMissingVerdicts({ cache, missing, hashes, dirty });
    cache.flush();
    reportCacheMetric({ notify: ctx.notify, step: "node", cache });
    return oxfmtCacheResult({ files, dirty, cache, missing, summary });
}

/** The files a prior oxfmt check found unformatted, from cached verdicts. */
function cachedDirtyFiles({ cached }: { cached: Map<string, boolean> }): Set<string> {
    const dirty = new Set<string>();
    for (const [file, clean] of cached) {
        if (!clean) {
            dirty.add(file);
        }
    }
    return dirty;
}

/** Record this run's oxfmt verdicts for every file it checked. */
function recordMissingVerdicts({
    cache,
    missing,
    hashes,
    dirty,
}: {
    cache: FileCache<boolean>;
    missing: string[];
    hashes: Map<string, string>;
    dirty: Set<string>;
}): void {
    for (const file of missing) {
        const hash = hashes.get(file);
        if (hash !== undefined) {
            cache.record({ path: file, hash }, !dirty.has(file));
        }
    }
}

/** Turn the merged cached/fresh oxfmt verdicts into a step result. */
function oxfmtCacheResult({
    files,
    dirty,
    cache,
    missing,
    summary,
}: {
    files: string[];
    dirty: Set<string>;
    cache: FileCache<boolean>;
    missing: string[];
    summary: string;
}): StepResult {
    const errors = files
        .filter((file) => dirty.has(file))
        .map((file) => ({
            kind: "finding" as const,
            file,
            message: "unformatted (run oxfmt --write)",
        }));
    const counts = `${cache.hits} cached, ${missing.length} checked`;
    if (errors.length > 0) {
        return failed({
            notice: `node: oxfmt found ${errors.length} unformatted file(s) (${counts})`,
            errors,
        });
    }
    return passed({ notice: `node: tree formatted (${summary}; oxfmt; ${counts})` });
}

/** A whole-scope (uncached) oxfmt --list-different and its result. */
async function runOxfmtCheck({
    files,
    ignoreArgs,
    workingRoot,
    runner,
    summary,
}: {
    files: string[];
    ignoreArgs: string[];
    workingRoot: string;
    runner: Runner;
    summary: string;
}): Promise<StepResult> {
    const outcome = await checkOxfmt({ files, ignoreArgs, workingRoot, runner });
    if ("error" in outcome) {
        return errored({ message: outcome.error });
    }
    if (outcome.findings.length > 0) {
        return failed({
            notice: `node: oxfmt found ${outcome.findings.length} unformatted file(s)`,
            errors: outcome.findings,
        });
    }
    return passed({ notice: `node: tree formatted (${summary}; oxfmt)` });
}

/** Run oxfmt --list-different over `files` and parse its findings. */
async function checkOxfmt({
    files,
    ignoreArgs,
    workingRoot,
    runner,
}: {
    files: string[];
    ignoreArgs: string[];
    workingRoot: string;
    runner: Runner;
}): Promise<{ findings: StepDiagnostic[] } | { error: string }> {
    const check = await runner({
        cmd: "oxfmt",
        args: ["--list-different", ...ignoreArgs, ...files],
        cwd: workingRoot,
    });
    if (check.status === 0) {
        return { findings: [] };
    }
    const findings = parseOxfmtFindings({ stdout: check.stdout });
    if (findings.length === 0) {
        return {
            error: `node: oxfmt --list-different failed: ${failureDetail({
                result: check,
            })}`,
        };
    }
    return { findings };
}

const OXFMT_CONFIG_NAMES = new Set([
    ".oxfmtrc.json",
    ".oxfmtrc.jsonc",
    "oxfmt.config.ts",
    "oxfmt.config.mts",
]);
const OXFMT_TS_CONFIG_NAMES = new Set(["oxfmt.config.ts", "oxfmt.config.mts"]);

/** The oxfmt content cache: own manifest and identity, never Prettier's. */
function oxfmtFileCache({
    ctx,
    trackedFiles,
    workingRoot,
}: {
    ctx: NodeRunContext;
    trackedFiles: string[];
    workingRoot: string;
}): FileCache<boolean> | undefined {
    if (ctx.cacheDir === undefined) {
        return undefined;
    }
    const parts = oxfmtIdentityParts({ trackedFiles, workingRoot });
    if (parts === undefined) {
        return undefined;
    }
    return createFileCache<boolean>({
        dir: ctx.cacheDir,
        step: "oxfmt",
        identity: identityHash({ parts }),
        inventory: trackedFiles,
    });
}

/**
 * Both house formatter config shas: the Prettier config and the shared ignore
 * policy. Hashing the pair in every node cache identity means a house formatter
 * config change invalidates both Prettier's and Oxfmt's cached verdicts.
 */
function houseFormatterConfigParts(): Record<string, string> {
    return {
        "formatter-config": hashFileOr({
            path: gateConfigPath({ name: "prettier.config.mjs" }),
            fallback: "unknown",
        }),
        "formatter-ignore": hashFileOr({
            path: gateConfigPath({ name: "prettierignore" }),
            fallback: "unknown",
        }),
    };
}

/**
 * Oxfmt's per-file verdict inputs: the pinned tool, both house formatter config
 * shas, the repo ignore file, tracked `.editorconfig` files, tracked
 * `.gitignore` files (Oxfmt honours VCS ignore), and discovered
 * `.oxfmtrc.json(c)` / `oxfmt.config.ts(mts)` configs. A TypeScript config with
 * a relative import bypasses the cache (the imported module is outside the
 * hashed bytes).
 */
function oxfmtIdentityParts({
    trackedFiles,
    workingRoot,
}: {
    trackedFiles: string[];
    workingRoot: string;
}): Record<string, string> | undefined {
    const parts: Record<string, string> = {
        step: "oxfmt",
        tool: hashFileOr({
            path: toolVersionsPath(),
            fallback: "unknown",
        }),
        ...houseFormatterConfigParts(),
        "ignore-repo": hashFileOr({
            path: join(workingRoot, ".prettierignore"),
            fallback: "missing",
        }),
    };
    for (const file of trackedFiles) {
        const name = file.split("/").pop() ?? "";
        if (OXFMT_CONFIG_NAMES.has(name)) {
            const config = oxfmtConfigHash({ file, name, workingRoot });
            if (config === "bypass") {
                return undefined;
            }
            parts[`oxfmt-config:${file}`] = config.hash;
        } else if (name === ".editorconfig") {
            parts[`editorconfig:${file}`] = hashFileOr({
                path: join(workingRoot, file),
                fallback: "missing",
            });
        } else if (name === ".gitignore") {
            parts[`gitignore:${file}`] = hashFileOr({
                path: join(workingRoot, file),
                fallback: "missing",
            });
        }
    }
    return parts;
}

/** One Oxfmt config's identity hash, or bypass when a TS config has an unhashed import. */
function oxfmtConfigHash({
    file,
    name,
    workingRoot,
}: {
    file: string;
    name: string;
    workingRoot: string;
}): { hash: string } | "bypass" {
    if (OXFMT_TS_CONFIG_NAMES.has(name)) {
        const content = readTextFile({ path: join(workingRoot, file) });
        if (content === undefined || relativeImportSpecifiers({ content }).length > 0) {
            return "bypass";
        }
    }
    return {
        hash: hashFileOr({
            path: join(workingRoot, file),
            fallback: "missing",
        }),
    };
}

/** Every non-empty stdout line from oxfmt --list-different is an unformatted file. */
function parseOxfmtFindings({ stdout }: { stdout: string }): StepDiagnostic[] {
    return stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((file) => ({
            kind: "finding" as const,
            file,
            message: "unformatted (run oxfmt --write)",
        }));
}

/** Repair only files without a cached clean verdict; the cache is read, never written. */
async function repairNode({
    ctx,
    prettierFiles,
    sharedArgs,
    workingRoot,
    trackedFiles,
    runner,
    fs,
}: {
    ctx: NodeRunContext;
    prettierFiles: string[];
    sharedArgs: string[];
    workingRoot: string;
    trackedFiles: string[];
    runner: Runner;
    fs: Pick<FileSystem, "existsSync">;
}): Promise<StepResult> {
    const cache = nodeFileCache({ ctx, trackedFiles, workingRoot, fs });
    let repairFiles = prettierFiles;
    if (cache !== undefined) {
        const { cached } = partitionByHash<boolean>({
            paths: prettierFiles,
            workingRoot,
            cache,
        });
        repairFiles = prettierFiles.filter((file) => cached.get(file) !== true);
    }
    if (repairFiles.length === 0) {
        return passed({ notice: "node: formatted 0 file(s)" });
    }
    const write = await runner({
        cmd: "prettier",
        args: ["--write", ...sharedArgs, ...repairFiles],
        cwd: workingRoot,
    });
    if (write.status !== 0) {
        return errored({
            message: `node: prettier --write failed: ${failureDetail({
                result: write,
            })}`,
        });
    }
    return passed({
        notice: `node: formatted ${repairFiles.length} file(s)`,
    });
}

/**
 * The authoritative no-fix prettier check. With the house config unchanged
 * files are served from the content cache and only misses reach prettier (#68);
 * the merge is in scope order so cached and uncached verdicts agree. Caching
 * off (a consumer config, or no cache dir) falls back to one whole-scope check.
 */
async function verifyNode({
    ctx,
    prettierFiles,
    sharedArgs,
    workingRoot,
    trackedFiles,
    runner,
    fs,
    summary,
}: {
    ctx: NodeRunContext;
    prettierFiles: string[];
    sharedArgs: string[];
    workingRoot: string;
    trackedFiles: string[];
    runner: Runner;
    fs: Pick<FileSystem, "existsSync">;
    /** Human counts for the notice: "N package(s), M md, K parseable". */
    summary: string;
}): Promise<StepResult> {
    const cache = nodeFileCache({ ctx, trackedFiles, workingRoot, fs });
    if (cache === undefined) {
        return runPrettierCheck({
            files: prettierFiles,
            sharedArgs,
            workingRoot,
            runner,
            summary,
        });
    }

    const { cached, missing, hashes } = partitionByHash<boolean>({
        paths: prettierFiles,
        workingRoot,
        cache,
    });
    const dirty = new Set<string>();
    for (const [file, clean] of cached) {
        if (!clean) {
            dirty.add(file);
        }
    }
    const outcome = await checkPrettier({
        files: missing,
        sharedArgs,
        workingRoot,
        runner,
    });
    if ("error" in outcome) {
        return errored({ message: outcome.error });
    }
    for (const finding of outcome.findings) {
        dirty.add(finding.file ?? "");
    }
    for (const file of missing) {
        const hash = hashes.get(file);
        if (hash !== undefined) {
            cache.record({ path: file, hash }, !dirty.has(file));
        }
    }
    cache.flush();
    reportCacheMetric({ notify: ctx.notify, step: "node", cache });

    const errors = prettierFiles
        .filter((file) => dirty.has(file))
        .map((file) => ({
            kind: "finding" as const,
            file,
            message: "unformatted (run prettier --write)",
        }));
    const counts = `${cache.hits} cached, ${missing.length} checked`;
    if (errors.length > 0) {
        return failed({
            notice: `node: prettier found ${errors.length} unformatted file(s) (${counts})`,
            errors,
        });
    }
    return passed({ notice: `node: tree formatted (${summary}; ${counts})` });
}

/** A whole-scope (uncached) prettier --check and its result. */
async function runPrettierCheck({
    files,
    sharedArgs,
    workingRoot,
    runner,
    summary,
}: {
    files: string[];
    sharedArgs: string[];
    workingRoot: string;
    runner: Runner;
    summary: string;
}): Promise<StepResult> {
    const outcome = await checkPrettier({
        files,
        sharedArgs,
        workingRoot,
        runner,
    });
    if ("error" in outcome) {
        return errored({ message: outcome.error });
    }
    if (outcome.findings.length > 0) {
        return failed({
            notice: `node: prettier found ${outcome.findings.length} unformatted file(s)`,
            errors: outcome.findings,
        });
    }
    return passed({ notice: `node: tree formatted (${summary})` });
}

/**
 * Run prettier --check over `files` and return the parsed per-file findings, or
 * an execution error. An empty list short-circuits: the all-cached run spawns
 * no process.
 */
async function checkPrettier({
    files,
    sharedArgs,
    workingRoot,
    runner,
}: {
    files: string[];
    sharedArgs: string[];
    workingRoot: string;
    runner: Runner;
}): Promise<{ findings: StepDiagnostic[] } | { error: string }> {
    if (files.length === 0) {
        return { findings: [] };
    }
    const check = await runner({
        cmd: "prettier",
        args: ["--check", ...sharedArgs, ...files],
        cwd: workingRoot,
    });
    if (check.status === 0) {
        return { findings: [] };
    }
    const findings = parsePrettierFindings({ stderr: check.stderr });
    if (findings.length === 0) {
        return {
            error: `node: prettier --check failed: ${failureDetail({
                result: check,
            })}`,
        };
    }
    return { findings };
}

/**
 * The content cache for this pass, or undefined when caching is off (no cache
 * dir) or a consumer config reaches a relative import outside the hashed
 * files. The fix pass reads the same cache and never writes it.
 */
function nodeFileCache({
    ctx,
    trackedFiles,
    workingRoot,
    fs,
}: {
    ctx: NodeRunContext;
    trackedFiles: string[];
    workingRoot: string;
    fs: Pick<FileSystem, "existsSync">;
}): FileCache<boolean> | undefined {
    if (ctx.cacheDir === undefined) {
        return undefined;
    }
    const parts = prettierIdentityParts({ trackedFiles, workingRoot, fs });
    if (parts === undefined) {
        return undefined;
    }
    return createFileCache<boolean>({
        dir: ctx.cacheDir,
        step: "node",
        identity: identityHash({ parts }),
        inventory: trackedFiles,
    });
}

/** Root lockfile names that pin a consumer toolchain. */
const ROOT_LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"] as const;

/**
 * Every input that can change prettier's per-file verdict: the pinned tool and
 * house config, the ignore policy (travelling plus a consumer .prettierignore),
 * every tracked .editorconfig (prettier reads them natively and they override
 * --config), and for a consumer config its bytes plus the root manifest and
 * lockfiles that pin its toolchain. Undefined when a consumer config reaches a
 * relative import the identity cannot cover — that config bypasses the cache.
 */
function prettierIdentityParts({
    trackedFiles,
    workingRoot,
    fs,
}: {
    trackedFiles: string[];
    workingRoot: string;
    fs: Pick<FileSystem, "existsSync">;
}): Record<string, string> | undefined {
    const parts: Record<string, string> = {
        step: "prettier",
        tool: hashFileOr({
            path: toolVersionsPath(),
            fallback: "unknown",
        }),
        ...houseFormatterConfigParts(),
        "ignore-repo": hashFileOr({
            path: join(workingRoot, ".prettierignore"),
            fallback: "missing",
        }),
    };
    const consumer = consumerPrettierConfigPath({ workingRoot, fs });
    if (consumer !== undefined) {
        const content = readTextFile({ path: consumer });
        if (content === undefined || relativeImportSpecifiers({ content }).length > 0) {
            return undefined;
        }
        parts["consumer-config"] = sha256Hex({ data: content });
        parts["package-json"] = hashFileOr({
            path: join(workingRoot, "package.json"),
            fallback: "missing",
        });
        for (const lock of ROOT_LOCKFILES) {
            parts[`lockfile:${lock}`] = hashFileOr({
                path: join(workingRoot, lock),
                fallback: "missing",
            });
        }
    }
    for (const file of trackedFiles) {
        if (file.split("/").pop() === ".editorconfig") {
            parts[`editorconfig:${file}`] = hashFileOr({
                path: join(workingRoot, file),
                fallback: "missing",
            });
        }
    }
    return parts;
}
