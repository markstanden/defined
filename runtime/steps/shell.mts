// steps/shell.mts — shell script quality: shfmt + shellcheck.
//
// Tools:    shfmt (format), shellcheck (analysis)
// Config:   severity floor via raiseFloor; per-project ignores travel in
//           runtime/config/ when needed
// Fix:      shfmt -w only. This is the repair pass (#65): the format check and
//           shellcheck run once, in the authoritative no-fix verification pass.
//
// Detection is sync and data-driven: the orchestrator supplies the tracked
// file list (lib/git.mts); this module only filters it. The runner is
// injected so tests need no host binaries.

import {
    errored,
    failed,
    passed,
    skipped,
    type StepDiagnostic,
    type StepResult,
} from "../core/step-result.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import type { Severity } from "../core/severities.mts";

// Floor 'style' = every shellcheck finding gates (error < warning < info
// < style). Raised from the original 'error' default per decision #18;
// floors only ever move up.
export const SHELLCHECK_DEFAULT_FLOOR: Severity = "style";

export interface ShellRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Parallel shellcheck chunks; absent uses the gate's default bound (4). */
    concurrency?: number;
}

/** Default shellcheck chunk count when the pass supplies no concurrency bound. */
const DEFAULT_SHELLCHECK_CHUNKS = 4;

type Runner = typeof run;

/** Tracked shell scripts; the shfmt/shellcheck step's lint scope. */
export function filterShellScripts({ files }: { files: string[] }): string[] {
    return files.filter((file) => file.endsWith(".sh"));
}

/** `shfmt -l` lists one differing file per line. */
export function parseShfmtFiles({
    stdout,
}: {
    stdout: string;
}): StepDiagnostic[] {
    return stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((file) => file !== "")
        .map((file) => ({
            kind: "finding" as const,
            file,
            message: "not shfmt-formatted (run shfmt -w)",
        }));
}

// shellcheck's gcc format: `file:line:col: level: message [SCxxxx]`.
const SHELLCHECK_LINE = /^(.+?):(\d+):(\d+): ([a-z]+): (.*?) \[(SC\d+)\]$/u;

/** Every shellcheck finding as a structured diagnostic. */
export function parseShellcheck({
    text,
}: {
    text: string;
}): Array<StepDiagnostic & { file: string }> {
    const errors: Array<StepDiagnostic & { file: string }> = [];
    for (const raw of text.split("\n")) {
        const match = SHELLCHECK_LINE.exec(raw.trim());
        if (match === null) {
            continue;
        }
        errors.push({
            kind: "finding",
            file: match[1]!,
            line: Number(match[2]),
            column: Number(match[3]),
            rule: match[6]!,
            message: match[5]!,
        });
    }
    return errors;
}

/**
 * Split the scripts into at most `chunks` contiguous slices, preserving order.
 * A non-positive bound clamps to one chunk; an empty list has no chunks.
 */
export function splitShellcheckChunks({
    scripts,
    chunks,
}: {
    scripts: string[];
    chunks: number;
}): string[][] {
    const lanes = Math.max(1, Math.min(scripts.length, Math.floor(chunks)));
    const size = Math.ceil(scripts.length / lanes);
    const result: string[][] = [];
    for (let start = 0; start < scripts.length; start += size) {
        result.push(scripts.slice(start, start + size));
    }
    return result;
}

/** One chunk's findings, parsed only from the chunks that exited non-zero. */
function shellcheckFailure({
    results,
    scripts,
    floor,
}: {
    results: CommandResult[];
    scripts: string[];
    floor: Severity;
}): StepResult | null {
    const failedResults = results.filter((result) => result.status !== 0);
    if (failedResults.length === 0) {
        return null;
    }
    const position = new Map(
        scripts.map((file, index) => [file, index] as const),
    );
    const errors = parseShellcheck({
        text: failedResults
            .map((result) => `${result.stdout}\n${result.stderr}`)
            .join("\n"),
    }).sort(
        (left, right) =>
            (position.get(left.file) ?? scripts.length) -
            (position.get(right.file) ?? scripts.length),
    );
    return errors.length === 0
        ? failed({
              notice: `shell: shellcheck violations at or above '${floor}'`,
          })
        : failed({
              notice: `shell: ${errors.length} shellcheck finding(s) at or above '${floor}'`,
              errors,
          });
}

/** Run shellcheck over contiguous chunks concurrently, preserving chunk order. */
async function runShellcheck({
    scripts,
    runner,
    floor,
    concurrency,
}: {
    scripts: string[];
    runner: Runner;
    floor: Severity;
    concurrency: number | undefined;
}): Promise<StepResult> {
    const chunks = splitShellcheckChunks({
        scripts,
        chunks: concurrency ?? DEFAULT_SHELLCHECK_CHUNKS,
    });
    const results = await Promise.all(
        chunks.map((chunk) =>
            runner({
                cmd: "shellcheck",
                args: ["-x", "-S", floor, "-f", "gcc", ...chunk],
            }),
        ),
    );
    const failure = shellcheckFailure({ results, scripts, floor });
    if (failure !== null) {
        return failure;
    }
    return passed({ notice: `shell: ${scripts.length} file(s) clean` });
}

/**
 * Run shfmt + shellcheck over the tracked shell scripts. Returns skip with
 * a notice when none are present; fail naming the offending tool otherwise.
 */
export async function runShellStep({
    ctx,
    trackedFiles,
    runner = run,
    floor = SHELLCHECK_DEFAULT_FLOOR,
}: {
    ctx: ShellRunContext;
    trackedFiles: string[];
    runner?: Runner;
    floor?: Severity;
}): Promise<StepResult> {
    const scripts = filterShellScripts({ files: trackedFiles });
    if (scripts.length === 0) {
        return skipped({ notice: "shell: no tracked *.sh files" });
    }

    // Repair (#65): mutate only — shfmt -w. The format check and shellcheck
    // belong to the single authoritative no-fix verification pass.
    if (ctx.mode === "fix") {
        const fmt = await runner({ cmd: "shfmt", args: ["-w", ...scripts] });
        if (fmt.status !== 0) {
            return errored({
                message: `shell: shfmt -w failed: ${failureDetail({ result: fmt })}`,
            });
        }
        return passed({ notice: `shell: formatted ${scripts.length} file(s)` });
    }
    // -l lists the files still needing formatting (and exits 0 even when it
    // lists them); treat any listed file as the diff, and a nonzero exit as a
    // genuine shfmt execution failure.
    const check = await runner({ cmd: "shfmt", args: ["-l", ...scripts] });
    if (check.status !== 0) {
        return errored({
            message: `shell: shfmt failed: ${failureDetail({ result: check })}`,
        });
    }
    const errors = parseShfmtFiles({ stdout: check.stdout });
    if (errors.length > 0) {
        return failed({
            notice: `shell: shfmt found formatting diffs (${errors.length} files)`,
            errors,
        });
    }

    return runShellcheck({
        scripts,
        runner,
        floor,
        concurrency: ctx.concurrency,
    });
}
