// runtime/core/ownership-drift.mts — advisory config-drift notices.
//
// One source: a consumer `.defined.json` override that weakens the house
// floor. The notices are advisory — the report renders them as `notices`, and
// neither the gate's status nor its exit code ever changes because of them.
// Opted-in artefacts are checked by the bootstrap phase, not here.

import type { DefinedConfig } from "../lib/config.mts";

/** The house default line-coverage minimum; a consumer may tighten, not lower. */
export const HOUSE_COVERAGE_LINE_MINIMUM = 80;

/** One advisory ownership-drift notice. */
export interface DriftNotice {
    /**
     * Consumer config weakening (`config`), the steps a `scan --files` run
     * left whole (`selection`), staged debt a migration still grandfathers
     * (`migration`), or a step's baked-config preview (`preview`).
     */
    kind: "config" | "selection" | "migration" | "preview";
    /** Single-line, single-phrase description of the drift. */
    message: string;
    /** Repo-relative file that owns the drift, when one does. */
    file?: string;
}

const CONFIG_FILE = ".defined.json";

/** A config weakening notice, prefixed with the key that carries it. */
function configNotice(where: string, message: string): DriftNotice {
    return {
        kind: "config",
        file: CONFIG_FILE,
        message: `${where}: ${message}`,
    };
}

const DISABLE_SWITCHES = [
    {
        key: "eslint.disable",
        on: (config: DefinedConfig) => config.eslint?.disable === true,
        message: "disables the house ESLint floor",
    },
    {
        key: "dotnet.disable",
        on: (config: DefinedConfig) => config.dotnet?.disable === true,
        message: "disables the house .NET steps",
    },
    {
        key: "typecheck.disable",
        on: (config: DefinedConfig) => config.typecheck?.disable === true,
        message: "disables the house typecheck step",
    },
] as const;

/** Consumer overrides that switch off or lower a house check. */
export function configDrift(config: DefinedConfig): DriftNotice[] {
    const notices = DISABLE_SWITCHES.filter((switchConfig) =>
        switchConfig.on(config),
    ).map((switchConfig) =>
        configNotice(switchConfig.key, switchConfig.message),
    );
    // A scope is a legitimate narrowing, not a disabled check: it never widens
    // what passes, but it does shrink what is judged, so it must be visible on
    // every verb — including `scan`, which never adopts and so runs no bootstrap
    // check to hang the notice on.
    const scope = config.scope?.include;
    if (scope !== undefined) {
        notices.push(
            configNotice(
                "scope.include",
                `narrows the content checks to ${scope.length} selector(s)`,
            ),
        );
    }
    for (const ecosystem of ["node", "dotnet"] as const) {
        const line = config.coverage?.[ecosystem]?.minimums?.line;
        if (line !== undefined && line < HOUSE_COVERAGE_LINE_MINIMUM) {
            notices.push(
                configNotice(
                    `coverage.${ecosystem}.minimums.line`,
                    `${line} is below the house minimum ${HOUSE_COVERAGE_LINE_MINIMUM}`,
                ),
            );
        }
    }
    return notices;
}
