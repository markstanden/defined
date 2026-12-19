// runtime/lib/reflect.mts — assemble a reflection outcome for `defined reflect`.
//
// Gathers git boundary facts, the last timed run record, host machine facts
// and gate identity, then renders the report document and its fill guide. A
// total result: usage errors (an unresolvable base ref) and runtime failures
// are returned with their kind so the CLI picks the exit code; nothing here
// throws to the caller.

import { basename } from "node:path";

import { run } from "../../lib/proc.mts";
import type { ResultVerb } from "../core/argv.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { BASE_REF_ENV } from "./base-tree.mts";
import { resolveCacheDir } from "./cache.mts";
import { loadWorkingConfig } from "./config.mts";
import { scanCircumventions } from "../core/circumvention-scan.mts";
import {
    BaseRefError,
    collectBoundaryFacts,
    type BoundaryFacts,
} from "../core/reflect-facts.mts";
import {
    recordedSha,
    renderReflectGuide,
    renderReflection,
    type GateIdentityFacts,
    type HostFacts,
    type Measurements,
} from "../core/reflect-render.mts";
import { readLatestRunRecord } from "./run-record.mts";
import { parseRunRecord, type RunRecord } from "../core/timing-grammar.mts";

/** The verbs whose run records are candidates for the last measured run. */
const RECORD_VERBS: readonly ResultVerb[] = ["comply", "verify", "scan"];

/** The env var the launcher/shim forward for the report's repo slot. */
const REPO_NAME_ENV = "DEFINED_REPO_NAME";

/** The part of `.defined.json` the gate pin line reads. */
export interface ReflectConfig {
    /** The image pin written in `.defined.json`; empty when omitted. */
    version: string;
}

/** Reads the consumer config for its pin; injectable for tests. */
export type ReflectConfigReader = (input: {
    repoRoot: string;
}) => Promise<ReflectConfig | undefined>;

/** The total result of rendering a reflection report. */
export type ReflectOutcome =
    | {
          /** The report rendered. */
          kind: "ok";
          /** The Markdown document for stdout. */
          document: string;
          /** The placeholder filling guide for stderr. */
          guide: string;
      }
    | {
          /** A usage error (bad or unresolvable base ref); exit 2. */
          kind: "usage-error";
          /** Concise error for stderr. */
          message: string;
      }
    | {
          /** A runtime failure (git or record read); exit 1. */
          kind: "failure";
          /** Concise error for stderr. */
          message: string;
      };

/** Injectable effects for {@link reflectReport}. */
export interface ReflectDeps {
    /** Boundary-fact collector; defaults to collectBoundaryFacts. */
    collectFactsFn?: typeof collectBoundaryFacts;
    /** Latest run-record reader; defaults to readLatestRunRecord. */
    readLatestRecordFn?: typeof readLatestRunRecord;
    /** Working-config reader; defaults to loadWorkingConfig. */
    loadConfigFn?: ReflectConfigReader;
    /** Circumvention diff scanner; defaults to scanCircumventions. */
    scanCircumventionsFn?: typeof scanCircumventions;
    /** Environment and host port; defaults to nodeEnv. */
    env?: Environment;
    /** Git/tar command runner; defaults to lib/proc.mts's run. */
    runner?: typeof run;
    /** Cache directory holding run records; defaults to resolveCacheDir. */
    cacheDir?: string;
}

/** One reflect request: the effort, checkout and optional base ref. */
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

/** A concise message for an unknown thrown value. */
function messageFor(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The base ref argument: explicit flag, then `DEFINED_BASE_REF`, else absent. */
function baseArgument({
    base,
    env,
}: {
    base: string | undefined;
    env: Environment;
}): string | undefined {
    if (base !== undefined) {
        return base;
    }
    const fromEnv = env.read({ name: BASE_REF_ENV })?.trim() ?? "";
    return fromEnv === "" ? undefined : fromEnv;
}

/** The collector input, omitting `baseRef` entirely when no base was named. */
function collectInput({
    repoRoot,
    baseRef,
    runner,
}: {
    repoRoot: string;
    baseRef: string | undefined;
    runner: typeof run;
}): Parameters<typeof collectBoundaryFacts>[0] {
    return baseRef === undefined
        ? { repoRoot, runner }
        : { repoRoot, baseRef, runner };
}

/** True when the record's identity SHA names a commit other than HEAD. */
function isStale({
    record,
    head,
}: {
    record: RunRecord;
    head: string;
}): boolean {
    const sha = recordedSha({ record });
    return sha !== "unknown" && sha !== head;
}

/** Parse the newest stored run record for a report, or report none. */
async function measurementsFor({
    readLatestRecordFn,
    cacheDir,
    head,
}: {
    readLatestRecordFn: typeof readLatestRunRecord;
    cacheDir: string;
    head: string;
}): Promise<Measurements> {
    const latest = await readLatestRecordFn({
        dir: cacheDir,
        verbs: RECORD_VERBS,
    });
    if (latest === null) {
        return { kind: "no-record" };
    }
    const record = parseRunRecord({ text: latest.text });
    return {
        kind: "record",
        verb: latest.verb,
        record,
        stale: isStale({ record, head }),
    };
}

/** The host name the launcher forwarded, or `unknown` when absent/blank. */
function hostnameFor({ env }: { env: Environment }): string {
    const value = env.read({ name: "DEFINED_HOST" })?.trim();
    return value === undefined || value === "" ? "unknown" : value;
}

/** The launcher revision forwarded by the launcher, or null when unknown. */
function launcherRevFor({ env }: { env: Environment }): string | null {
    const value = env.read({ name: "DEFINED_LAUNCHER_REV" })?.trim() ?? "";
    return value === "" ? null : value;
}

/** The checkout name the launcher forwarded, else the mount directory name. */
function repoNameFor({
    env,
    repoRoot,
}: {
    env: Environment;
    repoRoot: string;
}): string {
    const fromEnv = env.read({ name: REPO_NAME_ENV })?.trim();
    return fromEnv === undefined || fromEnv === ""
        ? basename(repoRoot)
        : fromEnv;
}

/** Host facts from the environment port. */
function hostFactsFor({ env }: { env: Environment }): HostFacts {
    return {
        hostname: hostnameFor({ env }),
        cpuModel: env.cpuModel(),
        logicalCores: env.logicalCores(),
    };
}

/** Gate identity from the environment and `.defined.json` pin. */
async function gateFactsFor({
    env,
    repoRoot,
    loadConfigFn,
}: {
    env: Environment;
    repoRoot: string;
    loadConfigFn: ReflectConfigReader;
}): Promise<GateIdentityFacts> {
    const config = await loadConfigFn({ repoRoot });
    const version = config?.version ?? "";
    return {
        launcherRev: launcherRevFor({ env }),
        pin: version === "" ? null : version,
        localRuntime: env.read({ name: "DEFINED_LOCAL_RUNTIME" }) === "1",
    };
}

/** The resolved dependencies with every production default applied. */
export type ResolvedReflectDeps = Required<ReflectDeps>;

/**
 * Resolve the injectable deps, applying every production default: nodeEnv,
 * lib/proc's run, collectBoundaryFacts, readRunRecord, loadWorkingConfig and
 * the cache directory from the environment.
 *
 * @param deps The partial injectable deps; defaults to {}.
 * @returns The deps with every seam filled.
 */
export function resolveReflectDeps(
    deps: ReflectDeps = {},
): ResolvedReflectDeps {
    const env = deps.env ?? nodeEnv;
    return {
        env,
        runner: deps.runner ?? run,
        cacheDir:
            deps.cacheDir ??
            resolveCacheDir({ env: env.all(), home: env.homedir() }),
        collectFactsFn: deps.collectFactsFn ?? collectBoundaryFacts,
        readLatestRecordFn: deps.readLatestRecordFn ?? readLatestRunRecord,
        loadConfigFn: deps.loadConfigFn ?? loadWorkingConfig,
        scanCircumventionsFn: deps.scanCircumventionsFn ?? scanCircumventions,
    };
}

/**
 * Assemble the reflection outcome for `defined reflect`: boundary facts, the
 * last timed run record, host and gate facts, rendered document and guide.
 *
 * @param input The reflect request.
 * @param input.effort The effort name the report is filed under.
 * @param input.repoRoot The checkout to describe.
 * @param input.base Explicit base ref, when named.
 * @param input.deps Injectable effects; production passes none.
 * @returns `ok` with document and guide, or a typed usage/failure outcome.
 */
export async function reflectReport({
    effort,
    repoRoot,
    base,
    deps = {},
}: ReflectRequest): Promise<ReflectOutcome> {
    const {
        env,
        runner,
        cacheDir,
        collectFactsFn,
        readLatestRecordFn,
        loadConfigFn,
        scanCircumventionsFn,
    } = resolveReflectDeps(deps);
    const baseRef = baseArgument({ base, env });
    try {
        const facts: BoundaryFacts = await collectFactsFn(
            collectInput({ repoRoot, baseRef, runner }),
        );
        const measurements = await measurementsFor({
            readLatestRecordFn,
            cacheDir,
            head: facts.head,
        });
        const gate = await gateFactsFor({ env, repoRoot, loadConfigFn });
        const circumventions = await scanCircumventionsFn({
            repoRoot,
            base: facts.base,
            head: facts.head,
            runner,
        });
        const document = renderReflection({
            effort,
            repo: repoNameFor({ env, repoRoot }),
            facts,
            measurements,
            host: hostFactsFor({ env }),
            gate,
            circumventions,
        });
        return { kind: "ok", document, guide: renderReflectGuide() };
    } catch (error) {
        if (error instanceof BaseRefError) {
            return { kind: "usage-error", message: messageFor(error) };
        }
        return { kind: "failure", message: messageFor(error) };
    }
}
