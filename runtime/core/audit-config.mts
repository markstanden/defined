// core/audit-config.mts — repo-config findings for `defined audit`.
//
// Pure over the raw `.defined.json` and `sonar-project.properties` text: the
// audit reports configured weakenings, exclusions and staged migrations as
// diagnostics, never throwing on malformed config.

import type { DefinedConfig } from "../lib/config.mts";
import { parseConfigText } from "./config-parse.mts";
import { configDrift } from "./ownership-drift.mts";
import type { Diagnostic } from "./report.mts";

const CONFIG_FILE = ".defined.json";
const SONAR_FILE = "sonar-project.properties";
const COVERAGE_ECOSYSTEMS = ["dotnet", "node"] as const;

/** One active Sonar exclusion line, with its 1-based source line number. */
export interface SonarExclusion {
    /** 1-based line number in `sonar-project.properties`. */
    line: number;
    /** The trimmed active line. */
    text: string;
}

// ponytail: config findings carry file but no line; locating a JSON key's line
// robustly is not worth the complexity — upgrade only if line-accurate config
// diagnostics become a requirement.
/** Build one audit diagnostic in the gate's Diagnostic shape. */
function finding({
    rule,
    message,
    file,
    line,
    source,
}: {
    rule: string;
    message: string;
    file: string;
    line?: number;
    source?: string;
}): Diagnostic {
    return {
        check: "audit",
        kind: "finding",
        rule,
        message,
        file,
        ...(line === undefined ? {} : { line }),
        ...(source === undefined ? {} : { source }),
    };
}

/** Wrap every config weakening `configDrift` reports as a finding. */
function weakeningFindings(config: DefinedConfig): Diagnostic[] {
    return configDrift(config).map((notice) =>
        finding({
            rule: "audit/config-weakening",
            message: notice.message,
            file: CONFIG_FILE,
        }),
    );
}

/** One finding per configured coverage exclusion, ecosystems code-unit sorted. */
function coverageExclusionFindings(config: DefinedConfig): Diagnostic[] {
    const findings: Diagnostic[] = [];
    for (const ecosystem of COVERAGE_ECOSYSTEMS) {
        for (const entry of config.coverage?.[ecosystem]?.exclude ?? []) {
            findings.push(
                finding({
                    rule: "audit/coverage-exclusion",
                    message: `coverage exclusion configured: ${JSON.stringify(entry)} (${ecosystem}) — files behind it are never measured`,
                    file: CONFIG_FILE,
                }),
            );
        }
    }
    return findings;
}

/** One finding per staged `legacyCodebase.migrations` entry. */
function legacyMigrationFindings(config: DefinedConfig): Diagnostic[] {
    return (config.legacyCodebase?.migrations ?? []).map((migration) =>
        finding({
            rule: "audit/legacy-migration",
            message: `legacy migration: ${migration.rule} from ${migration.from} to ${migration.to} due ${migration.due} ticket ${migration.ticket} owner ${migration.owner}`,
            file: CONFIG_FILE,
        }),
    );
}

/** Config findings for the raw `.defined.json` text, never throwing. */
function configDiagnostics({
    configText,
}: {
    configText: string | null;
}): Diagnostic[] {
    if (configText === null) {
        return [];
    }
    let config: DefinedConfig;
    try {
        config = parseConfigText({ content: configText });
    } catch (err) {
        return [
            finding({
                rule: "audit/config-invalid",
                message: `config invalid: ${(err as Error).message}`,
                file: CONFIG_FILE,
            }),
        ];
    }
    return [
        ...weakeningFindings(config),
        ...coverageExclusionFindings(config),
        ...legacyMigrationFindings(config),
    ];
}

/**
 * Keep active Sonar exclusion and ignore lines from properties text.
 *
 * @param input The `sonar-project.properties` text, or null when absent.
 * @param input.text Raw properties text, or null.
 * @returns Trimmed active lines with their 1-based numbers.
 */
export function parseSonarExclusions({
    text,
}: {
    text: string | null;
}): SonarExclusion[] {
    if (text === null) {
        return [];
    }
    const active: SonarExclusion[] = [];
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!.trim();
        if (line === "" || line.startsWith("#")) {
            continue;
        }
        if (
            /^sonar\.(?:exclusions|coverage\.exclusions|issue\.ignore\.[^=]+)=.+/u.test(
                line,
            )
        ) {
            active.push({ line: index + 1, text: line });
        }
    }
    return active;
}

/**
 * Audit repo config: `.defined.json` weakenings, exclusions, migrations and
 * `sonar-project.properties` exclusions. Never throws on malformed config.
 *
 * @param input Raw config and Sonar properties text.
 * @param input.configText `.defined.json` text, or null when absent.
 * @param input.sonarText `sonar-project.properties` text, or null when absent.
 * @returns Config findings in canon table order, then Sonar findings in line order.
 */
export function auditConfig({
    configText,
    sonarText,
}: {
    configText: string | null;
    sonarText: string | null;
}): Diagnostic[] {
    const sonarFindings = parseSonarExclusions({ text: sonarText }).map(
        (exclusion) =>
            finding({
                rule: "audit/sonar-exclusion",
                message: `sonar exclusion: ${exclusion.text}`,
                file: SONAR_FILE,
                line: exclusion.line,
                source: exclusion.text,
            }),
    );
    return [...configDiagnostics({ configText }), ...sonarFindings];
}
