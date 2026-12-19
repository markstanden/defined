// Tests for lib/reflect.mts: the collector that gathers boundary facts, the
// last run record, host facts and gate identity into a reflection outcome.
// Run: node --test runtime/lib/reflect.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../../lib/proc.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { loadWorkingConfig } from "./config.mts";
import { scanCircumventions } from "../core/circumvention-scan.mts";
import {
    BaseRefError,
    collectBoundaryFacts,
    type BoundaryFacts,
} from "../core/reflect-facts.mts";
import {
    reflectReport,
    resolveReflectDeps,
    type ReflectDeps,
} from "./reflect.mts";
import { renderReflectGuide } from "../core/reflect-render.mts";
import { readLatestRunRecord } from "./run-record.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const OTHER_SHA = "c".repeat(40);
const VERDICT = '{"status":"compliant"}';

function fakeEnv(
    values: Record<string, string | undefined> = {},
    overrides: Partial<Environment> = {},
): { env: Environment; reads: string[] } {
    const reads: string[] = [];
    const env: Environment = {
        read: ({ name }) => {
            reads.push(name);
            return values[name];
        },
        all: () => ({ ...values }),
        tmpdir: () => "/tmp",
        homedir: () => "/home",
        cpuModel: () => "Test CPU",
        logicalCores: () => 8,
        ...overrides,
    };
    return { env, reads };
}

function sampleFacts(overrides: Partial<BoundaryFacts> = {}): BoundaryFacts {
    return {
        branch: "main",
        base: BASE,
        head: HEAD,
        commits: [
            {
                sha: "abc1234",
                subject: "adds",
                files: ["a file.txt"],
            },
        ],
        scopeFiles: ["a file.txt"],
        publish: { upstream: null, ahead: 0 },
        tree: { dirty: false, count: 0, files: [] },
        ...overrides,
    };
}

function recordText({
    verb = "comply",
    sha = HEAD,
    host = "stormtrooper",
    verdict = VERDICT,
}: {
    verb?: string;
    sha?: string;
    host?: string;
    verdict?: string;
} = {}): string {
    return [
        `defined: identity sha=${sha} host=${host}`,
        "defined: timing ratchet 60ms",
        `defined: timing ${verb} total 3200ms`,
        "defined: cache node hit=1 miss=0",
        verdict,
    ].join("\n");
}

interface Harness {
    deps: ReflectDeps;
    baseRefs: Array<string | undefined>;
    baseRefAbsent: boolean[];
    readDirs: string[];
}

function harness(overrides: Partial<ReflectDeps> = {}): Harness {
    const baseRefs: Array<string | undefined> = [];
    const baseRefAbsent: boolean[] = [];
    const readDirs: string[] = [];
    const defaults: ReflectDeps = {
        env: fakeEnv({
            DEFINED_HOST: "stormtrooper",
            DEFINED_LAUNCHER_REV: "3a434ce956d48bb80ab08989aabec52df1959268",
        }).env,
        cacheDir: "/cache",
        collectFactsFn: async (input) => {
            baseRefs.push(input.baseRef);
            baseRefAbsent.push(!("baseRef" in input));
            return sampleFacts();
        },
        readLatestRecordFn: async ({ dir }) => {
            readDirs.push(dir);
            return { verb: "comply", text: recordText() };
        },
        loadConfigFn: async () => ({ version: "abc12345def0" }),
        scanCircumventionsFn: async () => [],
    };
    return {
        deps: { ...defaults, ...overrides },
        baseRefs,
        baseRefAbsent,
        readDirs,
    };
}

async function documentFor(deps: ReflectDeps): Promise<string> {
    const outcome = await reflectReport({
        effort: "reflect-verb",
        repoRoot: "/work/defined",
        deps,
    });
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        throw new Error("expected ok");
    }
    return outcome.document;
}

test("reflectReport_success_rendersScriptedMeasurements", async () => {
    // Arrange
    const { deps } = harness();

    // Act
    const outcome = await reflectReport({
        effort: "reflect-verb",
        repoRoot: "/work/defined",
        deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        throw new Error("expected ok");
    }
    assert.ok(
        outcome.document.includes(
            "# Reflection: reflect-verb — <one-line outcome>",
        ),
    );
    assert.ok(
        outcome.document.includes(
            `- **Effort boundary:** \`defined · branch main · base ${BASE} · head ${HEAD}\`; \`1 commit, 1 file in scope\`; \`<explicitly out of scope>\``,
        ),
    );
    assert.ok(
        outcome.document.includes(
            "- **Host:** `stormtrooper` · `Test CPU` · `8` logical cores",
        ),
    );
    assert.ok(
        outcome.document.includes(
            "- **Gate pin / image:** `defined 3a434ce / ghcr.io/markstanden/defined:abc12345def0`",
        ),
    );
    assert.ok(
        outcome.document.includes("- **Command:** `defined comply --timings`"),
    );
    assert.ok(
        outcome.document.includes(
            `- **Tested SHA:** \`${HEAD}\` (dirty: not recorded; tree now: clean)`,
        ),
    );
    assert.ok(
        outcome.document.includes('- **Verdict:** `{"status":"compliant"}`'),
    );
    assert.ok(
        outcome.document.includes(`- **Gate:** \`${VERDICT}\` on \`${HEAD}\``),
    );
});

test("reflectReport_recordedDirtyState_marksTheTestedShaAndMetadata", async () => {
    // Arrange
    const h = harness({
        readLatestRecordFn: async () => ({
            verb: "comply",
            text: recordText().replace(
                `host=stormtrooper`,
                "host=stormtrooper dirty=yes",
            ),
        }),
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(
        document.includes(
            `- **Tested SHA:** \`${HEAD}\` (dirty: yes; tree now: clean)`,
        ),
    );
    const metadata = /```json\n([\s\S]*?)\n```/u.exec(document);
    assert.ok(metadata !== null);
    const parsed = JSON.parse(metadata[1]!) as {
        run: { tested_dirty: unknown };
    };
    assert.equal(parsed.run.tested_dirty, true);
});

test("reflectReport_success_returnsTheFillGuide", async () => {
    // Arrange
    const { deps } = harness();

    // Act
    const outcome = await reflectReport({
        effort: "reflect-verb",
        repoRoot: "/work/defined",
        deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    const guide = outcome.kind === "ok" ? outcome.guide : "";
    assert.equal(guide, renderReflectGuide());
});

test("reflectReport_explicitBase_forwardsItToTheCollector", async () => {
    // Arrange
    const h = harness();

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        base: "main",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.baseRefs, ["main"]);
});

test("reflectReport_envBaseRef_usedTrimmedWhenNoExplicitBase", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({ DEFINED_BASE_REF: "  origin/main  " }).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.baseRefs, ["origin/main"]);
});

test("reflectReport_explicitBase_precedesEnvBaseRef", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({ DEFINED_BASE_REF: "origin/main" }).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        base: "main",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.baseRefs, ["main"]);
});

test("reflectReport_withoutBaseOrEnv_omitsTheBaseRefKey", async () => {
    // Arrange
    const h = harness({ env: fakeEnv({}).env });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.baseRefs, [undefined]);
    assert.deepEqual(h.baseRefAbsent, [true]);
});

test("reflectReport_blankEnvBaseRef_omitsTheBaseRefKey", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({ DEFINED_BASE_REF: "   " }).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.baseRefAbsent, [true]);
});

test("reflectReport_baseRefError_returnsUsageError", async () => {
    // Arrange
    const h = harness({
        collectFactsFn: async () => {
            throw new BaseRefError(
                'base ref "nope" does not resolve to a commit in /work/defined',
            );
        },
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "usage-error",
        message:
            'base ref "nope" does not resolve to a commit in /work/defined',
    });
});

test("reflectReport_gitFailure_returnsFailure", async () => {
    // Arrange
    const h = harness({
        collectFactsFn: async () => {
            throw new Error("git status failed (exit 128): fatal");
        },
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "failure",
        message: "git status failed (exit 128): fatal",
    });
});

test("reflectReport_nonErrorThrow_returnsFailureWithStringMessage", async () => {
    // Arrange
    const h = harness({
        collectFactsFn: async () => {
            throw "boom";
        },
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(outcome, { kind: "failure", message: "boom" });
});

test("reflectReport_recordLookup_usesTheLatestRecordProviderResult", async () => {
    // Arrange
    const h = harness({
        readLatestRecordFn: async () => ({
            verb: "verify",
            text: recordText({ verb: "verify" }),
        }),
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(document.includes("- **Command:** `defined verify --timings`"));
});

test("reflectReport_noRecord_rendersNotMeasured", async () => {
    // Arrange
    const h = harness({
        readLatestRecordFn: async ({ dir }) => {
            h.readDirs.push(dir);
            return null;
        },
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(
        document.includes(
            "- **Command:** not measured: no timed run record in the cache volume",
        ),
    );
    assert.ok(document.includes("- **Gate:** not measured"));
});

test("reflectReport_staleRecord_marksTheTestedShaStaleWithBothShas", async () => {
    // Arrange
    const h = harness({
        readLatestRecordFn: async () => ({
            verb: "comply",
            text: recordText({ sha: OTHER_SHA }),
        }),
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(
        document.includes(
            `- **Tested SHA:** \`${OTHER_SHA}\` (stale — current HEAD is \`${HEAD}\`; dirty: not recorded; tree now: clean)`,
        ),
    );
    assert.ok(
        document.includes(`- **Gate:** \`${VERDICT}\` on \`${OTHER_SHA}\``),
    );
});

test("reflectReport_unknownRecordSha_isNotStale", async () => {
    // Arrange
    const h = harness({
        readLatestRecordFn: async () => ({
            verb: "comply",
            text: `defined: timing comply total 50ms\n${VERDICT}`,
        }),
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(
        document.includes(
            "- **Tested SHA:** `unknown` (dirty: not recorded; tree now: clean)",
        ),
    );
});

test("reflectReport_recordHost_overridesTheForwardedHost", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({ DEFINED_HOST: "forwarded-host" }).env,
        readLatestRecordFn: async () => ({
            verb: "comply",
            text: recordText({ host: "recorded-host" }),
        }),
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.ok(
        document.includes(
            "- **Host:** `recorded-host` · `Test CPU` · `8` logical cores",
        ),
    );
});

const HOST_CASES = [
    { name: "trimmed", host: " kylo ", expected: "kylo" },
    { name: "absent", host: undefined, expected: "unknown" },
    { name: "blank", host: "   ", expected: "unknown" },
] as const;

for (const row of HOST_CASES) {
    test(`reflectReport_host_${row.name}_rendersTheHostName`, async () => {
        // Arrange — a record with no identity line falls back to the forwarded host.
        const h = harness({
            env: fakeEnv({ DEFINED_HOST: row.host }).env,
            readLatestRecordFn: async () => ({
                verb: "comply",
                text: `defined: timing comply total 50ms\n${VERDICT}`,
            }),
        });

        // Act
        const document = await documentFor(h.deps);

        // Assert
        assert.ok(
            document.includes(
                `- **Host:** \`${row.expected}\` · \`Test CPU\` · \`8\` logical cores`,
            ),
        );
    });
}

const GATE_CASES = [
    {
        name: "blankLauncherRevUsesImagePin",
        env: { DEFINED_LAUNCHER_REV: "  " },
        config: { version: "abc12345def0" },
        expected: "defined unknown / ghcr.io/markstanden/defined:abc12345def0",
    },
    {
        name: "absentConfigUsesLatest",
        env: { DEFINED_LAUNCHER_REV: "1234567aaa" },
        config: undefined,
        expected: "defined 1234567 / ghcr.io/markstanden/defined:latest",
    },
    {
        name: "omittedVersionUsesLatest",
        env: { DEFINED_LAUNCHER_REV: "1234567aaa" },
        config: { version: "" },
        expected: "defined 1234567 / ghcr.io/markstanden/defined:latest",
    },
    {
        name: "localRuntime",
        env: { DEFINED_LAUNCHER_REV: "1234567aaa", DEFINED_LOCAL_RUNTIME: "1" },
        config: { version: "ignored" },
        expected: "defined 1234567 / local source runtime (runtime/comply.sh)",
    },
] as const;

for (const row of GATE_CASES) {
    test(`reflectReport_gate_${row.name}_rendersTheGateImageLine`, async () => {
        // Arrange
        const h = harness({
            env: fakeEnv(row.env).env,
            loadConfigFn: async () => row.config,
        });

        // Act
        const document = await documentFor(h.deps);

        // Assert
        assert.ok(
            document.includes(`- **Gate pin / image:** \`${row.expected}\``),
        );
    });
}

test("reflectReport_defaultCacheDir_usesDefinedCacheDirOverride", async () => {
    // Arrange
    const h = harness({
        cacheDir: undefined,
        env: fakeEnv({ DEFINED_CACHE_DIR: "/caches/x" }).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.readDirs, ["/caches/x"]);
});

test("reflectReport_defaultCacheDir_fallsBackToHomeCache", async () => {
    // Arrange
    const h = harness({
        cacheDir: undefined,
        env: fakeEnv({}).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.readDirs, ["/home/.cache/defined"]);
});

test("reflectReport_explicitCacheDir_precedesTheEnvironment", async () => {
    // Arrange
    const h = harness({
        cacheDir: "/explicit",
        env: fakeEnv({ DEFINED_CACHE_DIR: "/caches/x" }).env,
    });

    // Act
    await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.deepEqual(h.readDirs, ["/explicit"]);
});

test("resolveReflectDeps_empty_usesTheProductionDefaults", () => {
    // Act
    const resolved = resolveReflectDeps();

    // Assert
    assert.equal(resolved.env, nodeEnv);
    assert.equal(resolved.runner, run);
    assert.equal(resolved.collectFactsFn, collectBoundaryFacts);
    assert.equal(resolved.readLatestRecordFn, readLatestRunRecord);
    assert.equal(resolved.loadConfigFn, loadWorkingConfig);
    assert.equal(resolved.scanCircumventionsFn, scanCircumventions);
});

test("reflectReport_scansTheBoundaryAndRendersCandidates", async () => {
    // Arrange
    const scanned: Array<{ repoRoot: string; base: string; head: string }> = [];
    const h = harness({
        scanCircumventionsFn: async ({ repoRoot, base, head }) => {
            scanned.push({ repoRoot, base, head });
            return [
                {
                    kind: "environment-detection",
                    file: "runtime/a.ts",
                    line: 3,
                    detail: "if (process.env.CI)",
                },
            ];
        },
    });

    // Act
    const document = await documentFor(h.deps);

    // Assert
    assert.deepEqual(scanned, [
        { repoRoot: "/work/defined", base: BASE, head: HEAD },
    ]);
    assert.ok(
        document.includes(
            "- `environment-detection` `runtime/a.ts:3` — `if (process.env.CI)`",
        ),
    );
});

test("resolveReflectDeps_withoutCacheDir_resolvesItFromTheEnvironment", () => {
    // Arrange
    const env = fakeEnv().env;

    // Act
    const resolved = resolveReflectDeps({ env });

    // Assert
    assert.equal(resolved.cacheDir, "/home/.cache/defined");
});

test("reflectReport_repoNameEnv_overridesTheCheckoutDirectoryName", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({
            DEFINED_HOST: "stormtrooper",
            DEFINED_REPO_NAME: " defined ",
        }).env,
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/repo",
        deps: h.deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    const document = outcome.kind === "ok" ? outcome.document : "";
    assert.ok(
        document.includes("- **Effort boundary:** `defined · branch main"),
    );
});

test("reflectReport_blankRepoNameEnv_fallsBackToTheCheckoutName", async () => {
    // Arrange
    const h = harness({
        env: fakeEnv({
            DEFINED_HOST: "stormtrooper",
            DEFINED_REPO_NAME: "   ",
        }).env,
    });

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/defined",
        deps: h.deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    const document = outcome.kind === "ok" ? outcome.document : "";
    assert.ok(
        document.includes("- **Effort boundary:** `defined · branch main"),
    );
});

test("reflectReport_repoName_usesTheCheckoutDirectoryName", async () => {
    // Arrange
    const h = harness();

    // Act
    const outcome = await reflectReport({
        effort: "e",
        repoRoot: "/work/repo-under-test/",
        deps: h.deps,
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    const document = outcome.kind === "ok" ? outcome.document : "";
    assert.ok(
        document.includes(
            "- **Effort boundary:** `repo-under-test · branch main",
        ),
    );
});
