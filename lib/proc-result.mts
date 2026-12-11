// lib/proc-result.mts — the diagnostic text a process outcome turns into.
//
// Pure formatting over lib/proc.mts CommandResult: no spawn, no clock, no
// filesystem. Kept apart from the runner so a step can word a failure without
// importing the subprocess adapter.

import type { CommandResult } from "./proc.mts";

/**
 * A command result as actionable diagnostic text. Prefers stdout (test/build
 * failures land there), then stderr; when neither has text the cause still
 * shows. A non-plain outcome — timeout, cancellation, signal, truncation — is
 * named, so a killed or capped command can never read as bare "no output".
 */
export function failureDetail({ result }: { result: CommandResult }): string {
    const output =
        [result.stdout, result.stderr]
            .map((stream) => stream.trim())
            .filter((stream) => stream !== "")
            .join("\n") || "no output";
    const label = outcomeLabel({ result });
    return label === "" ? output : `${label}: ${output}`;
}

/**
 * The outcome prefix failureDetail uses; empty for a plain zero exit. Exported
 * so a step that words its own failure (eslint) keeps the same labels —
 * including the truncation marker — instead of re-deriving them.
 */
export function outcomeLabel({ result }: { result: CommandResult }): string {
    const suffix = result.truncated ? " (output truncated)" : "";
    if (result.timedOut) {
        return `timed out${suffix}`;
    }
    if (result.cancelled) {
        return `cancelled${suffix}`;
    }
    if (result.signal !== null) {
        return `killed by ${result.signal}${suffix}`;
    }
    if (result.status === null) {
        return `did not exit${suffix}`;
    }
    return result.status === 0 ? "" : `exit ${result.status}${suffix}`;
}
