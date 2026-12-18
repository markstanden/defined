// core/step-result.mts — shared step contract types and constructors.
//
// Every check returns a StepResult. Statuses distinguish a clean pass, a
// skipped (inactive) ecosystem, a tool finding (`fail`), an execution or
// configuration problem (`error`), and a check withheld because a prerequisite
// failed (`blocked`). A step may attach structured diagnostics; report.mts
// owns the canonical envelope and stamps each diagnostic with its check id.

export type StepStatus = "pass" | "fail" | "skip" | "error" | "blocked";

/** An advisory notice a step raises; the report lifts it to the top level. */
export interface StepNotice {
    /** What the notice is about; `migration` for staged debt, `preview` for a baked-config preview, `selection` for a declared subset. */
    kind: "migration" | "preview" | "selection";
    /** Single-line, single-phrase description. */
    message: string;
    /** Repo-relative file that owns the notice, when one does. */
    file?: string;
}

/** The `DiagnosticKind` a step may emit. */
export type DiagnosticKind = "finding" | "execution" | "blocked";

/** A step-scoped diagnostic; the report adds the owning check id. */
export interface StepDiagnostic {
    /** Finding (lint/tool result), execution failure, or blocked dependency. */
    kind: DiagnosticKind;
    /** Human-readable, single-phrase description of the problem. */
    message: string;
    /** Repo-relative file the diagnostic points at, when known. */
    file?: string;
    /** 1-based line, where the tool reports one; else 0. */
    line?: number;
    /** 1-based column, where the tool reports one; else 0. */
    column?: number;
    /** The rule id (shellcheck/yamllint/eslint), when the tool names one. */
    rule?: string;
    /** The finding's source line, when the tool reads one (ESLint). */
    source?: string;
}

export interface StepResult {
    /** Terminal status after the pass: pass/fail/skip/error/blocked. */
    status: StepStatus;
    /** One-line summary for the report notice, when the step carries text. */
    notice?: string;
    /** Advisory notices the report lifts to the top level (`--min` included). */
    notices?: readonly StepNotice[];
    /** Per-rule diagnostics; present when the step has something to name. */
    errors?: StepDiagnostic[];
}

/**
 * Report a clean pass.
 *
 * @param root0 the parameter object
 * @param root0.notice optional one-line summary (see StepResult's contract)
 * @param root0.notices optional advisory notices (see StepResult's contract)
 */
export function passed({
    notice,
    notices,
}: { notice?: string; notices?: readonly StepNotice[] } = {}): StepResult {
    return {
        status: "pass",
        notice,
        ...(notices === undefined ? {} : { notices }),
    };
}

/**
 * Report a failed check, optionally naming per-rule diagnostics.
 *
 * @param root0 the parameter object
 * @param root0.notice optional one-line summary (see StepResult's contract)
 * @param root0.notices optional advisory notices (see StepResult's contract)
 * @param root0.errors diagnostics; present with the step names rules/files
 */
export function failed({
    notice,
    notices,
    errors,
}: {
    notice?: string;
    notices?: readonly StepNotice[];
    errors?: StepDiagnostic[];
} = {}): StepResult {
    return {
        status: "fail",
        notice,
        ...(notices === undefined ? {} : { notices }),
        ...(errors === undefined ? {} : { errors }),
    };
}

/** Skips are clean exits: the ecosystem is absent, nothing was wrong. */
export function skipped({ notice }: { notice: string }): StepResult {
    return { status: "skip", notice };
}

/** The check could not run: a tool/config/execution problem, not a finding. */
export function errored({
    message,
    ...rest
}: { message: string } & Omit<StepDiagnostic, "kind" | "message">): StepResult {
    return {
        status: "error",
        notice: message,
        errors: [{ kind: "execution", message, ...rest }],
    };
}

/** The check did not run because a prerequisite failed. */
export function blocked({ message }: { message: string }): StepResult {
    return {
        status: "blocked",
        notice: message,
        errors: [{ kind: "blocked", message }],
    };
}
