// core/suppression-grammar.mts — the one home for gate-circumvention markers.
//
// `reflect`'s circumvention scan and `audit` both consume this grammar: a
// marker is a candidate line for human triage, never a verdict on its own.

/** The two marker families the gate reports. */
export type SuppressionKind = "disabled-rule" | "skip-or-focus";

/** One marker grammar row: its family, canonical name and line pattern. */
export interface SuppressionMarker {
    /** Which finding family the pattern belongs to. */
    kind: SuppressionKind;
    /** Canonical marker name reported to callers. */
    marker: string;
    /** The line pattern that recognises this marker. */
    pattern: RegExp;
}

/** One marker occurrence found on a scanned line. */
export interface SuppressionMatch {
    /** Which finding family the marker belongs to. */
    kind: SuppressionKind;
    /** 1-based line number supplied by the caller. */
    line: number;
    /** Canonical marker name. */
    marker: string;
    /** The raw line text as scanned. */
    text: string;
}

/** Every marker spelling the gate recognises, in report order. */
export const SUPPRESSION_MARKERS: readonly SuppressionMarker[] = [
    {
        kind: "disabled-rule",
        marker: "eslint-disable",
        pattern: /eslint-disable/u,
    },
    { kind: "disabled-rule", marker: "NOSONAR", pattern: /\bNOSONAR\b/u },
    { kind: "disabled-rule", marker: "@ts-ignore", pattern: /@ts-ignore/u },
    {
        kind: "disabled-rule",
        marker: "@ts-expect-error",
        pattern: /@ts-expect-error/u,
    },
    { kind: "disabled-rule", marker: "@ts-nocheck", pattern: /@ts-nocheck/u },
    {
        kind: "disabled-rule",
        marker: "SuppressMessage",
        pattern: /\bSuppressMessage\b/u,
    },
    { kind: "disabled-rule", marker: "noqa", pattern: /\bnoqa\b/u },
    {
        kind: "disabled-rule",
        marker: "#pragma warning disable",
        pattern: /#pragma\s+warning\s+disable/u,
    },
    {
        kind: "disabled-rule",
        marker: "c8 ignore",
        pattern: /\bc8\s+ignore\b/u,
    },
    {
        kind: "disabled-rule",
        marker: "istanbul ignore",
        pattern: /\bistanbul\s+ignore\b/u,
    },
    {
        kind: "disabled-rule",
        marker: "v8 ignore",
        pattern: /\bv8\s+ignore\b/u,
    },
    {
        kind: "disabled-rule",
        marker: "ExcludeFromCodeCoverage",
        pattern: /\bExcludeFromCodeCoverage\b/u,
    },
    { kind: "skip-or-focus", marker: ".skip(", pattern: /\.skip\s*\(/u },
    { kind: "skip-or-focus", marker: ".only(", pattern: /\.only\s*\(/u },
    { kind: "skip-or-focus", marker: ".todo(", pattern: /\.todo\s*\(/u },
    { kind: "skip-or-focus", marker: "xit(", pattern: /\bxit\s*\(/u },
    { kind: "skip-or-focus", marker: "fit(", pattern: /\bfit\s*\(/u },
    { kind: "skip-or-focus", marker: "Skip =", pattern: /\bSkip\s*=/u },
];

/**
 * Find every suppression marker on one line, in grammar order.
 *
 * @param input The line text and its 1-based line number.
 * @param input.text The source line to scan.
 * @param input.line The line's 1-based number.
 * @returns One match per recognised marker; empty when none match.
 */
export function scanSuppressionLine({
    text,
    line,
}: {
    text: string;
    line: number;
}): SuppressionMatch[] {
    const matches: SuppressionMatch[] = [];
    for (const entry of SUPPRESSION_MARKERS) {
        if (entry.pattern.test(text)) {
            matches.push({
                kind: entry.kind,
                line,
                marker: entry.marker,
                text,
            });
        }
    }
    return matches;
}
