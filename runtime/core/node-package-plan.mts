// core/node-package-plan.mts — which Node packages a pass resolves and restores.
//
// Pure: the tracked file list and the declared targets in, the resolved
// package plan out. lib/node-packages.mts owns the effects (filesystem probes,
// warm-tree copies, installs); this module owns the decision.

import { hasConsumerPrettierConfig } from "./prettier-config.mts";
import { hasConsumerEslintConfig } from "./eslint-config.mts";

/** A package the gate may restore: its directory and optional install command. */
export interface RestoreTarget {
    /** Package directory relative to the repo root; `""` is the repo root. */
    dir?: string;
    /** Restore command; `false` skips restore; absent auto-detects. */
    install?: string | false;
}

/** Tracked package.json manifests at any depth, one entry per manifest. */
export function filterPackageJsons({ files }: { files: string[] }): string[] {
    return files.filter((file) => file.split("/").pop() === "package.json");
}

/**
 * Resolve a package's directory from the declared dir and the tracked file
 * list. An explicit dir (including `""` for the repo root) is used as-is; an
 * omitted dir uses the sole tracked package.json at any depth, or fails loudly
 * when there is none or more than one (a monorepo must name its packages).
 */
export function resolvePackageDir({
    files,
    dir,
}: {
    files: string[];
    dir: string | undefined;
}): { dir: string } | { error: string } {
    if (dir !== undefined) {
        return { dir };
    }
    const manifests = filterPackageJsons({ files });
    if (manifests.length === 0) {
        return { error: "no tracked package.json found" };
    }
    if (manifests.length > 1) {
        return {
            error: `multiple package.json tracked (${manifests.join(", ")}); set "dir" or "packages"`,
        };
    }
    return { dir: manifests[0]!.split("/").slice(0, -1).join("/") };
}

/** Human label for a resolved package directory (`""` is the repo root). */
export function packageLabel(dir: string): string {
    return dir === "" ? "." : dir;
}

/** A consumer config kind that can trigger a root dependency restore. */
export type RootConfigKind = "prettier" | "eslint";

/**
 * The packages to restore for a pass: every declared package, plus the repo
 * root when a consumer Prettier or ESLint config is tracked and the root is
 * not already declared. A root restore is what makes a config-declared plugin
 * resolve on a fresh checkout (issue #40 / #63): prettier and eslint both
 * resolve plugins relative to the config file at the repo root. A declared
 * root (even `install: false`) wins, so an explicit opt-out is honoured, and a
 * disabled ESLint step never forces an ESLint-only root restore.
 *
 * Targets are deduplicated by their resolved package directory, so two
 * declarations for the same package (e.g. an explicit `""` plus an auto-added
 * root) restore once.
 */
export function packagesToRestore({
    declared,
    trackedFiles,
    rootConfigs = ["prettier", "eslint"],
}: {
    declared: RestoreTarget[];
    trackedFiles: string[];
    /**
     * The consumer config kinds that trigger a root restore. The caller names
     * the decision (a disabled ESLint step omits `"eslint"`) rather than
     * passing a boolean mode.
     */
    rootConfigs?: readonly RootConfigKind[];
}): RestoreTarget[] {
    const result = [...declared];
    const rootDeclared = declared.some((pkg) => pkg.dir === "");
    const configTriggersRoot =
        (rootConfigs.includes("prettier") &&
            hasConsumerPrettierConfig({ files: trackedFiles })) ||
        (rootConfigs.includes("eslint") &&
            hasConsumerEslintConfig({ files: trackedFiles }));
    if (
        !rootDeclared &&
        trackedFiles.includes("package.json") &&
        configTriggersRoot
    ) {
        result.push({ dir: "" });
    }
    return dedupeByResolvedDir({ targets: result, trackedFiles });
}

/** Keep the first target for each resolved package directory. */
function dedupeByResolvedDir({
    targets,
    trackedFiles,
}: {
    targets: RestoreTarget[];
    trackedFiles: string[];
}): RestoreTarget[] {
    const seen = new Set<string>();
    const result: RestoreTarget[] = [];
    for (const target of targets) {
        const resolved = resolvePackageDir({
            files: trackedFiles,
            dir: target.dir,
        });
        if ("error" in resolved) {
            // Unresolvable targets are kept so restore reports the error.
            result.push(target);
            continue;
        }
        if (seen.has(resolved.dir)) {
            continue;
        }
        seen.add(resolved.dir);
        result.push(target);
    }
    return result;
}
