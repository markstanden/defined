// lib/coverage.mts — shared plumbing for the coverage steps: run a consumer
// command in the right working root, and format an exact ratio as a percentage.
//
// Coverage steps and the naming step all run a consumer-supplied command, then
// act on its exit code. A read-only `verify` cannot write into the repo, so
// no-fix runs the command against a scratch copy of the git scope under /tmp
// (shared across steps via ctx.scratch); fix mode runs in the repo. A
// write-capable comply sets `repoWritable`, so no-fix runs report-producing
// steps in the repo and the artifact survives for a scanner. This module owns
// that shared command step so callers differ only in config key and what they
// do with the result, plus `formatPercent` so both ecosystems print the same
// floored percentage.

import { resolveWorkingRoot, type Scratch } from "./scratch.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { outcomeLabel } from "../../lib/proc-result.mts";
import type { ProcessHost } from "./adapters/process.mts";
import {
    failureOutputTail,
    nodeTestDiagnosticCommand,
} from "../core/coverage-diagnostic.mts";

import { isAbsolute, relative } from "node:path";

type Runner = typeof run;

export interface ScopedCommandOutcome {
    /** Repo root (fix) or scratch dir (no-fix) the command ran in. */
    workingRoot: string;
    /** Concise failure summary when the command exited non-zero, else null. */
    failure: string | null;
    /**
     * Trimmed captured stdout/stderr when the command failed with output, else
     * null. Callers may recognise a known failure; never embed it in the report.
     */
    output: string | null;
}

/**
 * Run a consumer command in the right working root: the repo for fix mode, a
 * shared /tmp scratch copy of the git scope for no-fix — unless the invocation
 * is write-capable (`repoWritable`, comply), in which case no-fix also runs in
 * the repo so a report it must keep survives. Returns the working root (so the
 * caller reads generated artifacts from the same place), a concise failure
 * summary when the command exits non-zero and the captured output for
 * caller-specific recognition. A failed command's bounded output tail goes to
 * `process` stderr, never into the failure summary.
 */
export async function runScopedCommand({
    mode,
    repoRoot,
    scratch,
    trackedFiles,
    command,
    runner,
    target,
    process,
}: {
    mode: "fix" | "no-fix";
    repoRoot: string;
    scratch?: Scratch;
    trackedFiles: string[];
    command: string;
    runner: Runner;
    /** `"repo"` for a write-capable no-fix pass; absent follows the mode. */
    target?: "repo" | "scratch";
    /** Stderr sink for the bounded failure output. */
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<ScopedCommandOutcome> {
    const workingRoot = resolveWorkingRoot({
        mode,
        repoRoot,
        scratch,
        files: trackedFiles,
        target,
    });

    const result = await runner({
        cmd: "sh",
        args: ["-c", command],
        cwd: workingRoot,
    });
    if (result.status !== 0) {
        const output = capturedOutput({ result });
        const failure = coverageFailure({
            result,
            workingRoot,
            command,
            output,
        });
        if (output === null) {
            const rerun = await diagnosticRerun({
                command,
                runner,
                cwd: workingRoot,
            });
            if (rerun !== null) {
                writeDiagnostic({
                    process,
                    heading: "diagnostic rerun",
                    text: rerun,
                });
            }
        } else {
            writeDiagnostic({
                process,
                heading: "command output tail",
                text: failureOutputTail({
                    stdout: result.stdout,
                    stderr: result.stderr,
                }),
            });
        }
        return { workingRoot, failure, output };
    }

    return { workingRoot, failure: null, output: null };
}

/** Trimmed non-empty streams joined by a newline, or null when both are empty. */
function capturedOutput({ result }: { result: CommandResult }): string | null {
    const text = [result.stdout, result.stderr]
        .map((stream) => stream.trim())
        .filter((stream) => stream !== "")
        .join("\n");
    return text === "" ? null : text;
}

/**
 * A command's concise failure summary. The shared render names an empty result
 * honestly as `no output`; here the reader is told the likelier cause, because
 * a coverage reporter is the one that consumes its own diagnostics (the
 * lcov-only reporter swallows test-import failures). The working root and
 * failing command let the reader reproduce the failure in the same tree.
 */
function coverageFailure({
    result,
    workingRoot,
    command,
    output,
}: {
    result: CommandResult;
    workingRoot: string;
    command: string;
    output: string | null;
}): string {
    const label = outcomeLabel({ result });
    const where = `working root ${workingRoot}`;
    const failed = `failing command: ${command}`;
    return output === null
        ? `${label}: no output (${where}) — ${failed} — no diagnostics captured; a coverage reporter may have consumed them`
        : `${label} (${where}) — ${failed}`;
}

/** Write a gate-prefixed heading then the bounded diagnostic lines to stderr. */
function writeDiagnostic({
    process,
    heading,
    text,
}: {
    process: Pick<ProcessHost, "writeStderrLine">;
    heading: string;
    text: string;
}): void {
    process.writeStderrLine({ line: `defined: ${heading}:` });
    for (const line of text.split("\n")) {
        process.writeStderrLine({ line });
    }
}

/**
 * Re-run an empty-output Node `--test` failure once with a visible reporter,
 * purely for diagnostics. The original failure and verdict stay authoritative,
 * and any other command shape is never rewritten or retried.
 */
async function diagnosticRerun({
    command,
    runner,
    cwd,
}: {
    command: string;
    runner: Runner;
    cwd: string;
}): Promise<string | null> {
    const diagnosticCommand = nodeTestDiagnosticCommand({ command });
    if (diagnosticCommand === null) {
        return null;
    }
    const rerun = await runner({
        cmd: "sh",
        args: ["-c", diagnosticCommand],
        cwd,
    });
    return failureOutputTail({
        stdout: rerun.stdout,
        stderr: rerun.stderr,
    });
}

/**
 * A report path as a repo-relative path. A reporter may write `file://`, an
 * absolute path, or a `./`-prefixed one; the source selectors and purity
 * adapter declarations are repo-relative, so every shape is normalised before
 * matching. `coverageRoot` is the package root the report's relative paths are
 * written against.
 */
export function normaliseCoveragePath({
    path: rawPath,
    root,
    coverageRoot = "",
}: {
    path: string;
    root: string;
    /** Repo-relative package root the report's relative paths are against. */
    coverageRoot?: string;
}): string {
    const withoutScheme = rawPath.startsWith("file://")
        ? rawPath.slice("file://".length)
        : rawPath;
    if (isAbsolute(withoutScheme)) {
        const relativePath = relative(root, withoutScheme);
        return relativePath.startsWith("./")
            ? relativePath.slice(2)
            : relativePath;
    }
    const relativePath = withoutScheme.startsWith("./")
        ? withoutScheme.slice(2)
        : withoutScheme;
    if (
        coverageRoot === "" ||
        relativePath === coverageRoot ||
        relativePath.startsWith(`${coverageRoot}/`)
    ) {
        return relativePath;
    }
    return `${coverageRoot}/${relativePath}`;
}

/**
 * A percentage from an exact ratio, floored at four decimal places (never
 * rounded up) so a printed value can never read as meeting a minimum the exact
 * comparison failed. Round values keep one decimal ("70.0"); only awkward
 * ratios grow digits ("28.96"). Inputs are non-negative integers — counters,
 * or an exact scaled decimal such as a Cobertura rate expressed as
 * `value / 10^scale`.
 */
export function formatPercent({
    numerator,
    denominator,
}: {
    /** Counted value (an exact non-negative integer). */
    numerator: number | bigint;
    /** Total counted (an exact non-negative integer); 0 reads as "0.0". */
    denominator: number | bigint;
}): string {
    const found = BigInt(denominator);
    if (found === 0n) {
        return "0.0";
    }
    // Ten-thousandths of a percent by exact integer division:
    // (numerator / denominator) * 100 * 10^4.
    const tenThousandths = Number((BigInt(numerator) * 1_000_000n) / found);
    const fixed = (tenThousandths / 10_000).toFixed(4);
    let end = fixed.length;
    while (end > 0 && fixed[end - 1] === "0") {
        end -= 1;
    }
    const trimmed = fixed.slice(0, end);
    return trimmed.endsWith(".") ? `${trimmed}0` : trimmed;
}
