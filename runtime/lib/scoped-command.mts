// lib/scoped-command.mts — run a consumer command in the right working root
// and report a failure without dumping its output into the report.
//
// Coverage steps and the naming step all run a consumer-supplied command, then
// act on its exit code. A read-only `verify` cannot write into the repo, so
// no-fix runs the command against a scratch copy of the git scope under /tmp
// (shared across steps via ctx.scratch); fix mode runs in the repo. A
// write-capable comply sets `repoWritable`, so no-fix runs report-producing
// steps in the repo and the artifact survives for a scanner. A child running
// in the scratch copy is also lent the checkout's git context by the pass
// runner (`scratchGitRunner` in scratch.mts), so consumer commands there can
// read the checkout's history. This module owns that shared command step so
// callers differ only in config key and what they do with the result.

import { resolveWorkingRoot, type Scratch } from "./scratch.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { outcomeLabel } from "../../lib/proc-result.mts";
import type { ProcessHost } from "./adapters/process.mts";
import {
    failureOutputTail,
    nodeTestDiagnosticCommand,
} from "../core/coverage-diagnostic.mts";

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
