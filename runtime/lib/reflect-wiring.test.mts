// Tests for lib/reflect-wiring.mts: production defaults for the reflect collector.
// Run: node --test runtime/lib/reflect-wiring.test.mts

import assert from "node:assert/strict";
import { basename } from "node:path";
import { test } from "node:test";

import { run } from "../../lib/proc.mts";
import { scanCircumventions } from "../core/circumvention-scan.mts";
import {
    collectBoundaryFacts,
    type BoundaryFacts,
} from "../core/reflect-facts.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { BASE_REF_ENV } from "./base-tree.mts";
import { loadWorkingConfig } from "./config.mts";
import {
    reflectReport,
    resolveReflectDeps,
    type ReflectDeps,
} from "./reflect-wiring.mts";
import { readLatestRunRecord } from "./run-record.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

function fakeEnv(values: Record<string, string | undefined> = {}): Environment {
    return {
        read: ({ name }) => values[name],
        all: () => ({ ...values }),
        tmpdir: () => "/tmp",
        homedir: () => "/home",
        cpuModel: () => "Test CPU",
        logicalCores: () => 8,
    };
}

function sampleFacts(): BoundaryFacts {
    return {
        branch: "main",
        base: BASE,
        head: HEAD,
        commits: [],
        scopeFiles: [],
        publish: { upstream: null, ahead: 0 },
        tree: { dirty: false, count: 0, files: [] },
    };
}

test("resolveReflectDeps_empty_usesTheProductionDefaults", () => {
    // Act
    const resolved = resolveReflectDeps();

    // Assert
    assert.equal(resolved.env, nodeEnv);
    assert.equal(resolved.runner, run);
    assert.equal(
        resolved.checkoutNameFn({ repoRoot: "/work/repo-under-test/" }),
        basename("/work/repo-under-test/"),
    );
    assert.equal(resolved.baseRefEnv, BASE_REF_ENV);
    assert.equal(resolved.collectFactsFn, collectBoundaryFacts);
    assert.equal(resolved.readLatestRecordFn, readLatestRunRecord);
    assert.equal(resolved.loadConfigFn, loadWorkingConfig);
    assert.equal(resolved.scanCircumventionsFn, scanCircumventions);
});

test("resolveReflectDeps_withoutCacheDir_resolvesItFromTheEnvironment", () => {
    // Arrange
    const env = fakeEnv();

    // Act
    const resolved = resolveReflectDeps({ env });

    // Assert
    assert.equal(resolved.cacheDir, "/home/.cache/defined");
});

test("resolveReflectDeps_explicitOverrides_takePrecedence", () => {
    // Arrange
    const env = fakeEnv({ DEFINED_CACHE_DIR: "/ignored" });
    const runner = (() => {
        throw new Error("runner must not run");
    }) as unknown as typeof run;
    const checkoutNameFn = ({ repoRoot }: { repoRoot: string }) =>
        `name:${repoRoot}`;
    const collectFactsFn = async () => sampleFacts();
    const readLatestRecordFn = async () => null;
    const loadConfigFn = async () => ({ version: "abc12345def0" });
    const scanCircumventionsFn = async () => [];
    const deps: ReflectDeps = {
        env,
        runner,
        cacheDir: "/explicit",
        checkoutNameFn,
        baseRefEnv: "CUSTOM_BASE_REF",
        collectFactsFn,
        readLatestRecordFn,
        loadConfigFn,
        scanCircumventionsFn,
    };

    // Act
    const resolved = resolveReflectDeps(deps);

    // Assert
    assert.deepEqual(resolved, {
        env,
        runner,
        cacheDir: "/explicit",
        checkoutNameFn,
        baseRefEnv: "CUSTOM_BASE_REF",
        collectFactsFn,
        readLatestRecordFn,
        loadConfigFn,
        scanCircumventionsFn,
    });
});

/** Stubs that stay out of the host while a cache-dir default resolves. */
function wiringDeps({
    env,
    cacheDir,
    readDirs,
}: {
    env: Environment;
    cacheDir?: string;
    readDirs: string[];
}): ReflectDeps {
    return {
        env,
        ...(cacheDir === undefined ? {} : { cacheDir }),
        collectFactsFn: async () => sampleFacts(),
        readLatestRecordFn: async ({ dir }) => {
            readDirs.push(dir);
            return null;
        },
        loadConfigFn: async () => undefined,
        scanCircumventionsFn: async () => [],
    };
}

test("reflectReport_defaultCacheDir_usesDefinedCacheDirOverride", async () => {
    // Arrange
    const readDirs: string[] = [];
    const deps = wiringDeps({
        env: fakeEnv({ DEFINED_CACHE_DIR: "/caches/x" }),
        readDirs,
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    assert.deepEqual(readDirs, ["/caches/x"]);
});

test("reflectReport_defaultCacheDir_fallsBackToHomeCache", async () => {
    // Arrange
    const readDirs: string[] = [];
    const deps = wiringDeps({ env: fakeEnv(), readDirs });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    assert.deepEqual(readDirs, ["/home/.cache/defined"]);
});

test("reflectReport_explicitCacheDir_precedesTheEnvironment", async () => {
    // Arrange
    const readDirs: string[] = [];
    const deps = wiringDeps({
        env: fakeEnv({ DEFINED_CACHE_DIR: "/caches/x" }),
        cacheDir: "/explicit",
        readDirs,
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    assert.deepEqual(readDirs, ["/explicit"]);
});
