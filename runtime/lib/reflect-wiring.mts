// lib/reflect-wiring.mts — production wiring for `defined reflect`.
//
// Resolves the environment, command runner, cache directory, checkout name,
// boundary-fact collector, run-record store, config reader and circumvention
// scanner that runtime/core/reflect.mts consumes as ports.

import { basename } from "node:path";

import { run } from "../../lib/proc.mts";
import { scanCircumventions } from "../core/circumvention-scan.mts";
import {
    reflectReport as assembleReflect,
    type ReflectConfig,
    type ReflectConfigReader,
    type ReflectOutcome,
    type ReflectResolvedDeps,
} from "../core/reflect.mts";
import { collectBoundaryFacts } from "../core/reflect-facts.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { BASE_REF_ENV } from "./base-tree.mts";
import { resolveCacheDir } from "./cache.mts";
import { loadWorkingConfig } from "./config.mts";
import { readLatestRunRecord } from "./run-record.mts";

export type { ReflectConfig, ReflectConfigReader, ReflectOutcome };
export type ResolvedReflectDeps = ReflectResolvedDeps;

/** Injectable production seams; omitted keys use the real gate ports. */
export type ReflectDeps = Partial<ReflectResolvedDeps>;

/** One reflect request with optional dependency overrides. */
export interface ReflectRequest {
    /** Effort name the report is filed under. */
    effort: string;
    /** The checkout to describe. */
    repoRoot: string;
    /** Explicit base ref; `DEFINED_BASE_REF`, else `origin/HEAD`, when absent. */
    base?: string;
    /** Injectable effects; production passes none. */
    deps?: ReflectDeps;
}

/** The cache directory: explicit override, else resolved from the environment. */
function cacheDirFor({
    env,
    cacheDir,
}: {
    env: Environment;
    cacheDir: string | undefined;
}): string {
    return cacheDir ?? resolveCacheDir({ env: env.all(), home: env.homedir() });
}

/** The checkout-name port: explicit override, else the path's directory name. */
function checkoutNameFnFor(
    checkoutNameFn: ((input: { repoRoot: string }) => string) | undefined,
): (input: { repoRoot: string }) => string {
    return checkoutNameFn ?? (({ repoRoot }) => basename(repoRoot));
}

/**
 * Resolve the injectable deps with production defaults.
 *
 * @param deps The partial injectable deps; defaults to {}.
 * @returns The deps with every production seam filled.
 */
export function resolveReflectDeps(
    deps: ReflectDeps = {},
): ReflectResolvedDeps {
    const env = deps.env ?? nodeEnv;
    return {
        env,
        runner: deps.runner ?? run,
        cacheDir: cacheDirFor({ env, cacheDir: deps.cacheDir }),
        checkoutNameFn: checkoutNameFnFor(deps.checkoutNameFn),
        baseRefEnv: deps.baseRefEnv ?? BASE_REF_ENV,
        collectFactsFn: deps.collectFactsFn ?? collectBoundaryFacts,
        readLatestRecordFn: deps.readLatestRecordFn ?? readLatestRunRecord,
        loadConfigFn: deps.loadConfigFn ?? loadWorkingConfig,
        scanCircumventionsFn: deps.scanCircumventionsFn ?? scanCircumventions,
    };
}

/**
 * Assemble the reflection outcome using production wiring for omitted ports.
 *
 * @param request The effort, checkout, optional base ref and injected deps.
 * @param request.effort The effort name the report is filed under.
 * @param request.repoRoot The checkout to describe.
 * @param request.base Explicit base ref, when named.
 * @param request.deps Injectable effects; production passes none.
 * @returns `ok` with document and guide, or a typed usage/failure outcome.
 */
export async function reflectReport({
    effort,
    repoRoot,
    base,
    deps,
}: ReflectRequest): Promise<ReflectOutcome> {
    return assembleReflect({
        effort,
        repoRoot,
        base,
        deps: resolveReflectDeps(deps),
    });
}
