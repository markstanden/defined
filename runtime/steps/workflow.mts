// steps/workflow.mts — GitHub Actions workflows: actionlint + zizmor + gitleaks.
//
// Tools:    actionlint, zizmor, gitleaks (all required — missing = loud fail)
// Config:   .gitleaksignore at repo root (optional) — honoured via an explicit
//           --gitleaks-ignore-path pinned to the repo root, so the consumer's
//           fingerprint baseline survives regardless of CWD. zizmor runs at
//           its own default min-severity (informational): every finding it
//           reports fails.
// Fix:      zizmor's *safe* autofixes (--fix) only. This is the repair pass
//           (#65): actionlint, zizmor's own check and gitleaks run once in the
//           authoritative no-fix verification pass, so a fix that leaves
//           breakage can never read as success. Unsafe fixes are deliberately
//           not applied — they encode design decisions (e.g. syntax a validator
//           may not yet accept), and the verification pass surfaces whatever
//           remains. actionlint and gitleaks stay check-only. The gate-managed
//           workflow is never rewritten.
//
// Detection: the workflow tools run only when tracked .github/ YAML exists.
// actionlint parses workflow *definitions* only (.github/workflows/*.yml|yaml)
// — handed dependabot.yml it false-fails; zizmor audits the wider set
// (workflow definitions plus .github/dependabot.yml), where its dependabot
// findings come from (issue #42). gitleaks always runs (scans the repo's git
// scope for secrets).
// The runner is injected so tests need no host binaries.
//
// gitleaks scope (decision: "gate scope = git scope"): gitleaks `dir` walks
// the filesystem and does not honour .gitignore (no flag as of 8.30.x), so a
// whole-tree scan flags secrets in gitignored files — a local `.env` with a
// real key would fail locally while CI (fresh checkout, no `.env`) stays
// green. The gate instead generates a config that keeps the default rules
// ([extend] useDefault) and allowlists exactly the repo's git-ignored paths
// (from `git status --ignored --porcelain`, anchored so an ignored `.env`
// cannot bleed onto a tracked `.env.example`). Effective scope = the same
// git content every other step sees.

import { join } from "node:path";

import { nodeEnv, type Environment } from "../lib/adapters/env.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import { escapeRegex } from "../core/regex-escape.mts";
import { failed, passed, type StepResult } from "../core/step-result.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import {
    filterFixableFiles,
    filterWorkflowAuditFiles,
    filterWorkflowFiles,
} from "../core/workflow-files.mts";

export interface WorkflowRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
}

type Runner = typeof run;

/** Escape a path for use as a regex pattern (gitleaks allowlist paths are regexes). */
export function escapeRegexPath(path: string): string {
    return escapeRegex(path);
}

/**
 * Parse `git status --porcelain --ignored` output into the repo's git-ignored
 * untracked paths. Ignored directories appear collapsed with a trailing slash
 * (`!! bin/`); ignored files appear bare (`!! .env`). Both are kept.
 */
export function parseIgnoredPaths({ status }: { status: string }): string[] {
    return status
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("!! "))
        .map((line) => line.slice(3).trim())
        .filter((path) => path !== "");
}

/**
 * Build a gitleaks config that keeps the default rules ([extend] useDefault)
 * and allowlists exactly the given ignored paths. Paths are anchored regexes
 * in TOML literal strings (single quotes, no escape processing) so regex
 * backslashes survive and an ignored `.env` never bleeds onto a tracked
 * `.env.example`. A directory (trailing `/`) is anchored as a prefix; a file
 * is anchored end-to-end.
 */
export function buildGitleaksConfig({
    ignoredPaths,
}: {
    ignoredPaths: string[];
}): string {
    if (ignoredPaths.length === 0) {
        // No [allowlist] section: an empty `paths = []` is rejected by gitleaks
        // ("[[allowlists]] must contain at least one check"). Just the default
        // rules, so the scan is unchanged.
        return "[extend]\nuseDefault = true\n";
    }
    const patterns = ignoredPaths.map((path) => {
        const escaped = escapeRegexPath(path);
        const anchored = path.endsWith("/") ? `^${escaped}` : `^${escaped}$`;
        return `'${anchored.replaceAll("'", "''")}'`;
    });
    const lines = [
        "[extend]",
        "useDefault = true",
        "",
        "[allowlist]",
        `paths = [${patterns.join(", ")}]`,
        "",
    ];
    return lines.join("\n");
}

/**
 * Write a gitleaks config allowlisting the given ignored paths to a temp file
 * and return its path. The config keeps the default rules via [extend]
 * useDefault, so allowlisting the repo's git-ignored set changes the scope,
 * never the rules.
 */
export async function writeGitleaksConfig({
    ignoredPaths,
    fs = nodeFs,
    env = nodeEnv,
}: {
    ignoredPaths: string[];
    fs?: Pick<FileSystem, "writeText">;
    env?: Pick<Environment, "tmpdir">;
}): Promise<string> {
    const config = buildGitleaksConfig({ ignoredPaths });
    const configPath = join(env.tmpdir(), "defined-gitleaks.toml");
    await fs.writeText({ path: configPath, text: config });
    return configPath;
}

/**
 * Explicit gitleaks ignore-path args. gitleaks reads the consumer's
 * `.gitleaksignore` fingerprint baseline from `--gitleaks-ignore-path`
 * (default ".", resolved against the process CWD). The gate pins it to the
 * repo root so the baseline is honoured regardless of CWD, and only when the
 * file exists (an absent path is not handed to the tool). The baseline
 * suppresses known-good findings; it never widens scope — the generated config
 * still allowlists exactly the repo's git-ignored paths.
 */
export function gitleaksIgnoreArgs({
    repoRoot,
    fs = nodeFs,
}: {
    repoRoot: string;
    fs?: Pick<FileSystem, "existsSync">;
}): string[] {
    return fs.existsSync({ path: join(repoRoot, ".gitleaksignore") })
        ? ["--gitleaks-ignore-path", repoRoot]
        : [];
}

/**
 * Repair pass: apply zizmor's *safe* autofixes before the checks run. The
 * output and exit status are discarded — the checks below are the verdict, so
 * a fix that leaves breakage can never read as success. Unsafe fixes are
 * never applied (they encode design decisions). The gate-managed workflow is
 * excluded: the gate owns it and repairs it upstream.
 */
async function runZizmorFixes({
    ctx,
    trackedFiles,
    runner,
}: {
    ctx: WorkflowRunContext;
    trackedFiles: string[];
    runner: Runner;
}): Promise<void> {
    if (ctx.mode !== "fix") {
        return;
    }
    const fixableFiles = filterFixableFiles({ files: trackedFiles });
    if (fixableFiles.length > 0) {
        await runner({
            cmd: "zizmor",
            args: ["--fix", "--no-progress", ...fixableFiles],
            cwd: ctx.repoRoot,
        });
    }
}

/**
 * actionlint over the workflow definitions, zizmor over the audit set.
 * actionlint parses workflow *definitions* only — handed dependabot.yml it
 * false-fails — while zizmor audits the wider set (issue #42). No
 * --min-severity: zizmor's own default (informational) applies, so nothing is
 * silently filtered out. Findings go to stdout and tool-level errors to
 * stderr; preferring stderr would report "failed" with no findings at all.
 * Returns the failed result, or null when both are clean (or have no files).
 */
async function runWorkflowTools({
    ctx,
    actionlintFiles,
    auditFiles,
    runner,
}: {
    ctx: WorkflowRunContext;
    actionlintFiles: string[];
    auditFiles: string[];
    runner: Runner;
}): Promise<StepResult | null> {
    if (actionlintFiles.length > 0) {
        const actionlint = await runner({
            cmd: "actionlint",
            args: actionlintFiles,
            cwd: ctx.repoRoot,
        });
        if (actionlint.status !== 0) {
            return failed({
                notice: `workflow: actionlint failed: ${failureDetail({
                    result: actionlint,
                })}`,
            });
        }
    }
    if (auditFiles.length > 0) {
        const zizmor = await runner({
            cmd: "zizmor",
            args: ["--no-progress", ...auditFiles],
            cwd: ctx.repoRoot,
        });
        if (zizmor.status !== 0) {
            return failed({
                notice: `workflow: zizmor failed: ${failureDetail({
                    result: zizmor,
                })}`,
            });
        }
    }
    return null;
}

/** Findings named in a gitleaks failure notice before the count takes over. */
const GITLEAKS_NOTICE_FINDINGS = 5;

/** Byte bound for a gitleaks failure notice. */
const NOTICE_BYTES = 480;

/** ANSI SGR escape sequence, built from a char code to keep the lint quiet. */
// The ESC character is literal data, not a regex metacharacter.
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "gu");

/** Strip ANSI colour escapes a tool writes into its log stream. */
export function stripAnsi({ text }: { text: string }): string {
    return text.replace(ANSI_ESCAPE, "");
}

/** Bound a notice to its byte cap, keeping the start (findings lead). */
function capNotice({ text }: { text: string }): string {
    if (Buffer.byteLength(text) <= NOTICE_BYTES) {
        return text;
    }
    const kept: string[] = [];
    let bytes = 0;
    for (const char of text) {
        const width = Buffer.byteLength(char);
        if (bytes + width > NOTICE_BYTES - 3) {
            break;
        }
        kept.push(char);
        bytes += width;
    }
    return `${kept.join("")}...`;
}

/**
 * Render gitleaks JSON report findings as `file:line rule`, dropping entries
 * without a rule id or file (nothing locatable to name).
 */
export function parseGitleaksFindings({ text }: { text: string }): string[] {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) {
            return [];
        }
        const finding = entry as Record<string, unknown>;
        const ruleId = finding["RuleID"];
        const file = finding["File"];
        const startLine = finding["StartLine"];
        if (typeof ruleId !== "string" || typeof file !== "string") {
            return [];
        }
        const line = typeof startLine === "number" ? startLine : 0;
        return [`${file}:${line} ${ruleId}`];
    });
}

/**
 * The findings in a gitleaks JSON report, or none when the file is absent or
 * unparseable — a config or scan failure never writes one.
 */
async function readGitleaksReport({
    reportPath,
    fs,
}: {
    reportPath: string;
    fs: Pick<FileSystem, "readText">;
}): Promise<string[]> {
    try {
        const text = await fs.readText({ path: reportPath });
        return parseGitleaksFindings({ text });
    } catch {
        return [];
    }
}

/**
 * A gitleaks failure as one notice: the locatable findings (bounded, with a
 * count), else the tool's own output with its ANSI colouring stripped. The
 * banner never reaches the notice because the scan runs with --no-banner.
 */
async function gitleaksNotice({
    result,
    reportPath,
    fs,
}: {
    result: CommandResult;
    reportPath: string;
    fs: Pick<FileSystem, "readText">;
}): Promise<string> {
    const findings = await readGitleaksReport({ reportPath, fs });
    if (findings.length === 0) {
        return capNotice({
            text: `workflow: gitleaks failed: ${stripAnsi({
                text: failureDetail({ result }),
            })}`,
        });
    }
    const shown = findings.slice(0, GITLEAKS_NOTICE_FINDINGS);
    const more = findings.length - shown.length;
    const suffix = more > 0 ? ` (+${more} more)` : "";
    return capNotice({
        text: `workflow: gitleaks found ${findings.length} secret(s): ${shown.join(
            "; ",
        )}${suffix}`,
    });
}

/**
 * gitleaks over the repo's git scope. gitleaks `dir` walks the filesystem and
 * ignores .gitignore (no flag as of 8.30.x), so the gate generates a config
 * that keeps default rules and allowlists exactly the repo's git-ignored
 * paths — a local gitignored .env with a real secret must not fail the gate
 * while CI (no .env) stays green. The consumer's `.gitleaksignore`
 * fingerprint baseline is honoured via an explicit --gitleaks-ignore-path
 * pinned to the repo root (issue #24). The scan is quiet (`--no-banner`) and
 * writes a JSON report, so a failure names file:line rule instead of embedding
 * the banner. Returns the failed result, or null.
 */
async function runGitleaks({
    ctx,
    runner,
    fs,
    env,
}: {
    ctx: WorkflowRunContext;
    runner: Runner;
    fs: Pick<
        FileSystem,
        "existsSync" | "writeText" | "readText" | "makeTempDir" | "removeTree"
    >;
    env: Pick<Environment, "tmpdir">;
}): Promise<StepResult | null> {
    const ignoredStatus = await runner({
        cmd: "git",
        args: ["status", "--porcelain", "--ignored"],
        cwd: ctx.repoRoot,
    });
    if (ignoredStatus.status !== 0) {
        return failed({
            notice: `workflow: git status --ignored failed: ${failureDetail({
                result: ignoredStatus,
            })}`,
        });
    }
    const configPath = await writeGitleaksConfig({
        ignoredPaths: parseIgnoredPaths({ status: ignoredStatus.stdout }),
        fs,
        env,
    });
    const reportDir = await fs.makeTempDir({
        parent: env.tmpdir(),
        prefix: "defined-gitleaks-",
    });
    const reportPath = join(reportDir, "report.json");
    try {
        const gitleaks = await runner({
            cmd: "gitleaks",
            args: [
                "dir",
                "--config",
                configPath,
                ...gitleaksIgnoreArgs({
                    repoRoot: ctx.repoRoot,
                    fs,
                }),
                "--no-banner",
                "--report-format",
                "json",
                "--report-path",
                reportPath,
                ".",
            ],
            cwd: ctx.repoRoot,
        });
        if (gitleaks.status !== 0) {
            return failed({
                notice: await gitleaksNotice({
                    result: gitleaks,
                    reportPath,
                    fs,
                }),
            });
        }
        return null;
    } finally {
        await fs.removeTree({ path: reportDir });
    }
}

/** The clean-pass notice, worded by what actually ran. */
function workflowVerdict({
    actionlintFiles,
    auditFiles,
}: {
    actionlintFiles: string[];
    auditFiles: string[];
}): StepResult {
    if (actionlintFiles.length > 0) {
        return passed({
            notice: `workflow: actionlint/zizmor/gitleaks clean (${auditFiles.length} file(s))`,
        });
    }
    if (auditFiles.length > 0) {
        // A dependabot-only run: zizmor audited it, actionlint did not run.
        return passed({
            notice: `workflow: zizmor/gitleaks clean (${auditFiles.length} audit file(s))`,
        });
    }
    return passed({ notice: "workflow: no workflow files; gitleaks clean" });
}

/**
 * Run actionlint, zizmor on workflow files, and gitleaks on the whole repo.
 * Repair (#65) runs zizmor --fix only; the authoritative no-fix pass runs the
 * checks (actionlint/zizmor/gitleaks) and judges their result. Returns pass
 * when clean; fail naming the offending tool. With no workflow files tracked,
 * verification skips actionlint/zizmor but still runs gitleaks.
 */
export async function runWorkflowStep({
    ctx,
    trackedFiles,
    runner = run,
    fs = nodeFs,
    env = nodeEnv,
}: {
    ctx: WorkflowRunContext;
    trackedFiles: string[];
    runner?: Runner;
    fs?: Pick<
        FileSystem,
        "existsSync" | "writeText" | "readText" | "makeTempDir" | "removeTree"
    >;
    env?: Pick<Environment, "tmpdir">;
}): Promise<StepResult> {
    const auditFiles = filterWorkflowAuditFiles({ files: trackedFiles });
    const actionlintFiles = filterWorkflowFiles({ files: trackedFiles });

    await runZizmorFixes({ ctx, trackedFiles, runner });

    // Repair: mutation only. The checks belong to the single authoritative
    // no-fix verification pass (#65).
    if (ctx.mode === "fix") {
        return passed({ notice: "workflow: applied zizmor autofixes" });
    }

    const toolFailure = await runWorkflowTools({
        ctx,
        actionlintFiles,
        auditFiles,
        runner,
    });
    if (toolFailure !== null) {
        return toolFailure;
    }

    const leakFailure = await runGitleaks({ ctx, runner, fs, env });
    if (leakFailure !== null) {
        return leakFailure;
    }
    return workflowVerdict({ actionlintFiles, auditFiles });
}
