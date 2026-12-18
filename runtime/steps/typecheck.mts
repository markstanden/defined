// steps/typecheck.mts — type-check the repo's root tsconfig with the image's
// TypeScript.
//
// Tools:    tsc — the image's global TypeScript (a pinned floor, like the
//           house ESLint); the repo's own `typescript` devDependency is not
//           used for the gate's verdict.
// Config:   <repo>/tsconfig.json, seeded by `.defined.json` seed "tsconfig"
//           (gate-owned) or owned by the repo. `.defined.json`
//           "typecheck": { "disable": true } switches the step off.
// Fix:      none — a type error has no mechanical repair. Repair skips the
//           step; the authoritative no-fix pass is the only judge (#65).
// No-fix:   runs in the same /tmp scratch working root as node-deps, so the
//           restored dependencies and their .d.ts files resolve there.
// Skip:     no tracked root tsconfig.json, or the step is disabled.
//
// Scope is the project's, not git's: the tsconfig's include/exclude decide
// which files join the program, because a type program is whole-project and a
// named-file selection cannot narrow it. The step therefore takes the whole
// git inventory and is classified with the whole-repo judges in comply.mts.
//
// No cache (#68): a whole-program verdict depends on every file in the
// program, so the ESLint per-file content cache's soundness argument does not
// transfer — a changed import can change an unchanged caller's verdict. The
// native TypeScript compiler makes a re-check cheap.
//
// tsc exits 1 for both a type error and a bad compiler option (measured on
// 7.0.2), so the exit code alone is never a verdict: parsed diagnostics are
// findings, and a non-zero exit without any is an execution/config error.

import { isAbsolute, relative, resolve } from "node:path";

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
import { boundedTail } from "../core/bounded-output.mts";
import { loadConfig } from "../lib/config.mts";

export interface TypecheckRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): one copy serves the write-capable steps. */
    scratch?: Scratch;
    /** Write-capable invocation: no-fix typechecks in the repo (comply). */
    repoWritable?: boolean;
}

type Runner = typeof run;

/** The only project the step runs: the repo-root tsconfig. */
const TSCONFIG = "tsconfig.json";

/**
 * The exact argv: the root project, no emit, machine-readable, and no
 * incremental build info — a normal project then writes no `.tsbuildinfo`. A
 * `composite` project refuses the flag (TS6379) and writes its build info
 * anyway; that write lands in the no-fix scratch root, never the checkout.
 */
const TSC_ARGS = [
    "-p",
    TSCONFIG,
    "--noEmit",
    "--pretty",
    "false",
    "--incremental",
    "false",
];

/** `path(line,col): error TSxxxx: message` — tsc's `--pretty false` shape. */
const DIAGNOSTIC_RE =
    /^(?<file>.+?)\((?<line>\d+),(?<column>\d+)\): error (?<rule>TS\d+): (?<message>.*)$/u;

/** Repo-relative path for a diagnostic, whether tsc printed absolute or not. */
function repoRelative({
    file,
    workingRoot,
}: {
    file: string;
    workingRoot: string;
}): string {
    return relative(
        workingRoot,
        isAbsolute(file) ? file : resolve(workingRoot, file),
    );
}

/**
 * Parse tsc's diagnostics into finding diagnostics, ignoring its summary and
 * any unrelated output. A multi-line explanation is represented by its first
 * line: the location and the message that names the rule.
 *
 * @param root0 the parameter object
 * @param root0.output the combined tsc stdout and stderr
 * @param root0.workingRoot the root the printed paths are relative to
 * @returns one finding per diagnostic line, in output order
 */
export function parseTypecheckDiagnostics({
    output,
    workingRoot,
}: {
    output: string;
    workingRoot: string;
}): StepDiagnostic[] {
    const findings: StepDiagnostic[] = [];
    for (const rawLine of output.split("\n")) {
        const match = DIAGNOSTIC_RE.exec(rawLine.trimEnd());
        if (match?.groups === undefined) {
            continue;
        }
        findings.push({
            kind: "finding",
            file: repoRelative({
                file: match.groups.file!,
                workingRoot,
            }),
            line: Number.parseInt(match.groups.line!, 10),
            column: Number.parseInt(match.groups.column!, 10),
            rule: match.groups.rule!,
            message: match.groups.message!,
        });
    }
    return findings;
}

/**
 * Type-check the repo's root tsconfig. Skips when the step is disabled or no
 * root tsconfig is tracked; runs the image's tsc against the working root the
 * node family restored into, and reports parsed diagnostics.
 *
 * @param root0 the parameter object
 * @param root0.ctx pass mode, repo root and the shared scratch box
 * @param root0.trackedFiles the whole git inventory (the tsconfig must be tracked)
 * @param root0.runner child-process seam; tests inject a fake
 * @returns a pass, a fail carrying the diagnostics, or an execution error
 */
export async function runTypecheckStep({
    ctx,
    trackedFiles,
    runner = run,
}: {
    ctx: TypecheckRunContext;
    trackedFiles: string[];
    runner?: Runner;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot });
    if (config.typecheck?.disable === true) {
        return skipped({ notice: "typecheck: disabled by .defined.json" });
    }
    if (!trackedFiles.includes(TSCONFIG)) {
        return skipped({ notice: "typecheck: no tracked tsconfig.json" });
    }
    if (ctx.mode === "fix") {
        return skipped({ notice: "typecheck: deferred to verification" });
    }

    const workingRoot = resolveWorkingRoot({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        files: trackedFiles,
        target: ctx.repoWritable === true ? "repo" : undefined,
    });
    const result = await runner({
        cmd: "tsc",
        args: TSC_ARGS,
        cwd: workingRoot,
    });
    const findings = parseTypecheckDiagnostics({
        output: `${result.stdout}\n${result.stderr}`,
        workingRoot,
    });
    // A diagnostic against the project file is a configuration fault, not a
    // finding in the repo's source: the repo must be brought into line.
    const configFault = findings.find((finding) => finding.file === TSCONFIG);
    if (configFault !== undefined) {
        return errored({
            message: `typecheck: config error: ${configFault.rule}: ${configFault.message}`,
        });
    }
    if (result.status === 0) {
        return passed({ notice: `typecheck: ${TSCONFIG} clean` });
    }
    if (findings.length === 0) {
        return errored({
            message: `typecheck: tsc failed without diagnostics: ${boundedTail({
                result,
            })}`,
        });
    }
    return failed({
        notice: `typecheck: ${findings.length} finding(s)`,
        errors: findings,
    });
}
