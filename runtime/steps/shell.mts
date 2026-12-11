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
} from "../lib/step-result.mts";
import { run } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import type { Severity } from "../lib/severities.mts";

// Floor 'style' = every shellcheck finding gates (error < warning < info
// < style). Raised from the original 'error' default per decision #18;
// floors only ever move up.
export const SHELLCHECK_DEFAULT_FLOOR: Severity = "style";

export interface ShellRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
}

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
export function parseShellcheck({ text }: { text: string }): StepDiagnostic[] {
    const errors: StepDiagnostic[] = [];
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

    const lint = await runner({
        cmd: "shellcheck",
        args: ["-x", "-S", floor, "-f", "gcc", ...scripts],
    });
    if (lint.status !== 0) {
        const errors = parseShellcheck({
            text: `${lint.stdout}\n${lint.stderr}`,
        });
        if (errors.length === 0) {
            return failed({
                notice: `shell: shellcheck violations at or above '${floor}'`,
            });
        }
        return failed({
            notice: `shell: ${errors.length} shellcheck finding(s) at or above '${floor}'`,
            errors,
        });
    }

    return passed({ notice: `shell: ${scripts.length} file(s) clean` });
}
