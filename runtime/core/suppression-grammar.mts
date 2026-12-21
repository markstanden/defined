// core/suppression-grammar.mts — the one home for gate-circumvention markers.
//
// `reflect`'s circumvention scan and `audit` both consume this grammar: a
// marker is a candidate line for human triage, never a verdict on its own.
// `reflect` keeps its historical marker surface so its report does not move;
// `audit` reports the full grammar.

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
    /** Whether `reflect`'s circumvention scan reports this marker. */
    reflect: boolean;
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
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "NOSONAR",
        pattern: /\bNOSONAR\b/u,
        reflect: false,
    },
    {
        kind: "disabled-rule",
        marker: "@ts-ignore",
        pattern: /@ts-ignore/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "@ts-expect-error",
        pattern: /@ts-expect-error/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "@ts-nocheck",
        pattern: /@ts-nocheck/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "SuppressMessage",
        pattern: /\bSuppressMessage\b/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "noqa",
        pattern: /\bnoqa\b/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "#pragma warning disable",
        pattern: /#pragma\s+warning\s+disable/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "c8 ignore",
        pattern: /\bc8\s+ignore\b/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "istanbul ignore",
        pattern: /\bistanbul\s+ignore\b/u,
        reflect: true,
    },
    {
        kind: "disabled-rule",
        marker: "v8 ignore",
        pattern: /\bv8\s+ignore\b/u,
        reflect: false,
    },
    {
        kind: "disabled-rule",
        marker: "ExcludeFromCodeCoverage",
        pattern: /\bExcludeFromCodeCoverage\b/u,
        reflect: true,
    },
    {
        kind: "skip-or-focus",
        marker: ".skip(",
        pattern: /\.skip\s*\(/u,
        reflect: true,
    },
    {
        kind: "skip-or-focus",
        marker: ".only(",
        pattern: /\.only\s*\(/u,
        reflect: true,
    },
    {
        kind: "skip-or-focus",
        marker: ".todo(",
        pattern: /\.todo\s*\(/u,
        reflect: false,
    },
    {
        kind: "skip-or-focus",
        marker: "xit(",
        pattern: /\bxit\s*\(/u,
        reflect: true,
    },
    {
        kind: "skip-or-focus",
        marker: "fit(",
        pattern: /\bfit\s*\(/u,
        reflect: true,
    },
    {
        kind: "skip-or-focus",
        marker: "Skip =",
        pattern: /\bSkip\s*=/u,
        reflect: true,
    },
];

const NON_CODE_EXTENSIONS = [".md", ".json"] as const;

/**
 * True when per-line marker scanning applies to the file's extension; docs
 * and JSON data mention markers as prose without suppressing anything.
 *
 * @param input The repo-relative file path.
 * @param input.file Path whose extension is checked.
 * @returns True when the file is marker-scannable source.
 */
export function isMarkerSourceFile({ file }: { file: string }): boolean {
    return !NON_CODE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

/**
 * Find every suppression marker on one line, in grammar order.
 *
 * @param input The line text, its 1-based line number and the marker surface.
 * @param input.text The source line to scan.
 * @param input.line The line's 1-based number.
 * @param input.surface `all` (audit default) or `reflect`'s historical subset.
 * @returns One match per recognised marker; empty when none match.
 */
export function scanSuppressionLine({
    text,
    line,
    surface = "all",
}: {
    text: string;
    line: number;
    surface?: "all" | "reflect";
}): SuppressionMatch[] {
    const matches: SuppressionMatch[] = [];
    for (const entry of SUPPRESSION_MARKERS) {
        if (surface === "reflect" && !entry.reflect) {
            continue;
        }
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
