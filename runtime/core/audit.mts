// core/audit.mts — assemble `defined audit` findings and render one JSON line.
//
// Mirrors the comply report contract: check `audit`, kind `finding`, canon rule
// ids and `defined explain` hints injected through `isKnownRule`; compact by
// default, `--full` adds the scope and declarations blocks.

import type { AuditDeclarations } from "./audit-declarations.mts";
import { AUDIT_RULE_IDS } from "./audit-rules.mts";
import { hasJsTsExtension } from "./js-files.mts";
import type { Diagnostic, Presentation } from "./report.mts";
import {
    scanSuppressionLine,
    type SuppressionKind,
} from "./suppression-grammar.mts";
import { maskTestSource } from "./test-review/mask.mts";

/** The audit scope modes rendered in the `--full` scope block. */
export type AuditMode = "repo" | "diff" | "files";

/** The `--full` scope block describing what the audit covered. */
export interface AuditScope {
    /** Which scope mode ran. */
    mode: AuditMode;
    /** Repo-relative files the source scan covered. */
    files: string[];
    /** Resolved base commit SHA in `diff` mode. */
    base?: string;
    /** Merge-base SHA in `diff` mode. */
    mergeBase?: string;
    /** Resolved HEAD SHA in `diff` mode. */
    head?: string;
}

const MARKER_RULES: Record<SuppressionKind, { rule: string; label: string }> = {
    "disabled-rule": {
        rule: "audit/suppression-marker",
        label: "suppression marker",
    },
    "skip-or-focus": {
        rule: "audit/skip-or-focus",
        label: "skip or focus marker",
    },
};

/**
 * Find suppression and skip/focus markers in one file's text.
 *
 * @param input The repo-relative path and the file's full text.
 * @param input.file Repo-relative path reported on each finding.
 * @param input.text File contents.
 * @returns Findings in line order, then marker grammar order.
 */
export function markerFindings({
    file,
    text,
}: {
    file: string;
    text: string;
}): Diagnostic[] {
    const findings: Diagnostic[] = [];
    const lines = text.split(/\r?\n/u);
    // Plain JS/TS strings, templates and regex literals are data, not marker
    // sites; mask those files across the whole source so a marker-looking line
    // inside a multi-line template is not read as a comment. Comments stay
    // readable, so real `// @ts-ignore` / `// eslint-disable` lines still
    // report. Other languages and JSX keep raw lines: their comment or JSX
    // text syntax (`# don't`, `<p>don't`) would be misread as a JavaScript
    // string and hide a later marker.
    const maskLiterals =
        hasJsTsExtension({ file }) &&
        !file.endsWith(".jsx") &&
        !file.endsWith(".tsx");
    const scanLines = maskLiterals
        ? maskTestSource(text, { comments: "keep" }).split(/\r?\n/u)
        : lines;
    for (let index = 0; index < lines.length; index += 1) {
        const sourceLine = lines[index]!;
        const scanLine = scanLines[index]!;
        for (const match of scanSuppressionLine({
            text: scanLine,
            line: index + 1,
        })) {
            const info = MARKER_RULES[match.kind];
            findings.push({
                check: "audit",
                kind: "finding",
                rule: info.rule,
                message: `${info.label}: ${match.marker}`,
                file,
                line: match.line,
                source: sourceLine.trim(),
            });
        }
    }
    return findings;
}

function ruleRank(rule: string | undefined): number {
    if (rule === undefined) {
        return AUDIT_RULE_IDS.length;
    }
    const rank = AUDIT_RULE_IDS.indexOf(rule);
    return rank === -1 ? AUDIT_RULE_IDS.length : rank;
}

const MARKER_RULE_IDS: ReadonlySet<string> = new Set(
    Object.values(MARKER_RULES).map((info) => info.rule),
);

function isMarkerFinding(finding: Diagnostic): boolean {
    return finding.rule !== undefined && MARKER_RULE_IDS.has(finding.rule);
}

function orderFindings(findings: readonly Diagnostic[]): Diagnostic[] {
    const configFindings: Diagnostic[] = [];
    const markerFindings: Diagnostic[] = [];
    for (const finding of findings) {
        if (isMarkerFinding(finding)) {
            markerFindings.push(finding);
        } else {
            configFindings.push(finding);
        }
    }
    configFindings.sort(
        (left, right) => ruleRank(left.rule) - ruleRank(right.rule),
    );
    return [...configFindings, ...markerFindings];
}

function withHint({
    finding,
    isKnownRule,
}: {
    finding: Diagnostic;
    isKnownRule?: (rule: string) => boolean;
}): Diagnostic {
    if (finding.rule === undefined || isKnownRule?.(finding.rule) !== true) {
        return finding;
    }
    return { ...finding, hint: `defined explain ${finding.rule}` };
}

/**
 * Render an audit report as one compact JSON line.
 *
 * @param input Findings, scope, declarations and presentation.
 * @param input.findings Raw audit findings; ordered and hinted here.
 * @param input.scope The `--full` scope block.
 * @param input.declarations The `--full` resolved declarations block.
 * @param input.presentation `min` keeps status and findings; `full` adds blocks.
 * @param input.isKnownRule Recognises rule ids `explain` can serve.
 * @returns One compact JSON line.
 */
export function renderAudit({
    findings,
    scope,
    declarations,
    presentation,
    isKnownRule,
}: {
    findings: readonly Diagnostic[];
    scope: AuditScope;
    declarations: AuditDeclarations;
    presentation: Presentation;
    isKnownRule?: (rule: string) => boolean;
}): string {
    const ordered = orderFindings(findings).map((finding) =>
        withHint({ finding, isKnownRule }),
    );
    const result: Record<string, unknown> = { status: "audited" };
    if (ordered.length > 0) {
        result.findings = ordered;
    }
    if (presentation === "full") {
        result.scope = scope;
        result.declarations = declarations;
    }
    return JSON.stringify(result);
}
