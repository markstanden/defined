// Tests for core/reflect-render.mts: the reflection Markdown document and the
// stderr filling guide. Scripted fields are pinned by whole-document equality
// plus one test per decision that can vary independently.
// Run: node --test runtime/core/reflect-render.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { BoundaryFacts } from "./reflect-facts.mts";
import {
    renderReflectGuide,
    renderReflection,
    type Measurements,
    type ReflectReportInput,
} from "./reflect-render.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

function sampleFacts(overrides: Partial<BoundaryFacts> = {}): BoundaryFacts {
    return {
        branch: "adds-reflect-verb",
        base: BASE,
        head: HEAD,
        commits: [
            {
                sha: "abc1234",
                subject: "adds the verb",
                files: ["a file.txt", "two words.txt"],
            },
        ],
        scopeFiles: ["a file.txt", "two words.txt"],
        publish: { upstream: "origin/adds-reflect-verb", ahead: 1 },
        tree: { dirty: false, count: 0, files: [] },
        ...overrides,
    };
}

function sampleMeasurements(): Measurements {
    return {
        kind: "record",
        verb: "comply",
        stale: false,
        record: {
            entries: [
                { kind: "identity", sha: HEAD, host: "stormtrooper" },
                {
                    kind: "formatters",
                    node: "prettier",
                    dotnet: "dotnet-format",
                },
                { kind: "timing", label: "ratchet", ms: 60 },
                { kind: "timing", label: "inventory", ms: 5 },
                { kind: "timing", label: "setup", ms: 10 },
                { kind: "timing", label: "fix pass", ms: 1000 },
                { kind: "timing", label: "fix/node", ms: 900 },
                {
                    kind: "timing",
                    label: "formatter/fix/prettier",
                    ms: 312,
                },
                { kind: "timing", label: "no-fix pass", ms: 2000 },
                { kind: "timing", label: "no-fix/node", ms: 1200 },
                { kind: "timing", label: "no-fix/eslint", ms: 300 },
                {
                    kind: "timing",
                    label: "formatter/no-fix/dotnet-format",
                    ms: 3800,
                },
                { kind: "timing", label: "comply total", ms: 3200 },
                { kind: "cache", step: "node", hits: 10, misses: 1 },
                { kind: "cache", step: "purity", hits: 2, misses: 0 },
                { kind: "cache", step: "eslint", hits: 5, misses: 2 },
            ],
            verdict: '{"status":"compliant"}',
        },
    };
}

function sampleInput(
    overrides: Partial<ReflectReportInput> = {},
): ReflectReportInput {
    return {
        effort: "reflect-verb",
        repo: "defined",
        facts: sampleFacts(),
        measurements: sampleMeasurements(),
        host: {
            hostname: "stormtrooper",
            cpuModel: "AMD Ryzen 7 5700G with Radeon Graphics",
            logicalCores: 16,
        },
        gate: {
            launcherRev: "3a434ce956d48bb80ab08989aabec52df1959268",
            pin: "abc12345def0",
            localRuntime: false,
        },
        circumventions: [],
        ...overrides,
    };
}

/** The line of a rendered document that starts with `prefix`. */
function lineStarting(document: string, prefix: string): string {
    const line = document
        .split("\n")
        .find((candidate) => candidate.startsWith(prefix));
    assert.ok(line !== undefined, `no line starting with ${prefix}`);
    return line;
}

/** The parsed Reflection metadata JSON block from a rendered document. */
function metadataFrom(document: string): Record<string, unknown> {
    const match =
        /## Reflection metadata\n\n(`{3,})json\n([\s\S]*?)\n\1\n/u.exec(
            document,
        );
    assert.ok(match !== null, "missing reflection metadata block");
    return JSON.parse(match[2]!) as Record<string, unknown>;
}

/** The scripted metadata object sampleInput renders before any judgement is filled. */
const SAMPLE_METADATA = {
    schema: 1,
    effort: "reflect-verb",
    repo: "defined",
    branch: "adds-reflect-verb",
    base: BASE,
    head: HEAD,
    publish: {
        state: "local only (1 unpushed)",
        upstream: "origin/adds-reflect-verb",
        ahead: 1,
    },
    tree: { dirty: false, count: 0, files: [] },
    commits: 1,
    files_in_scope: 2,
    gate: {
        pin: "abc12345def0",
        launcher_rev: "3a434ce",
        local_runtime: false,
    },
    host: {
        hostname: "stormtrooper",
        cpu_model: "AMD Ryzen 7 5700G with Radeon Graphics",
        logical_cores: 16,
    },
    run: {
        verb: "comply",
        command: "defined comply --timings",
        tested_sha: HEAD,
        tested_dirty: null,
        stale: false,
        verdict: '{"status":"compliant"}',
        timings_ms: { total: 3200, fix_pass: 1000, no_fix_pass: 2000 },
        no_fix_steps_ms: {
            ratchet: 60,
            inventory: 5,
            setup: 10,
            node: 1200,
            eslint: 300,
        },
        formatters: { node: "prettier", dotnet: "dotnet-format" },
        formatter_timings_ms: {
            "fix/prettier": 312,
            "no-fix/dotnet-format": 3800,
        },
        cache: {
            node: { hits: 10, misses: 1 },
            purity: { hits: 2, misses: 0 },
            eslint: { hits: 5, misses: 2 },
        },
    },
    circumvention_candidates: { total: 0, by_kind: {} },
    judgement: {
        outcome: null,
        reviews: { code: null, test: null, round_two: null },
        gate_usefulness: null,
        incidents: null,
        open_decisions: null,
        rules_read_gaps: null,
    },
};

test("renderReflection_scriptedFields_renderTheWholeDocument", () => {
    // Act
    const document = renderReflection(sampleInput());

    // Assert
    const expected = [
        "---",
        "Area: defined",
        "Keywords: defined, reflection, reflect-verb",
        "Summary: <one-line outcome>",
        "---",
        "",
        "# Reflection: reflect-verb — <one-line outcome>",
        "",
        "## Reflection metadata",
        "",
        "```json",
        ...JSON.stringify(SAMPLE_METADATA, null, 2).split("\n"),
        "```",
        "",
        "## Facts",
        "",
        "### Effort metadata",
        "",
        "- **Effort boundary:** `defined · branch adds-reflect-verb · base {BASE} · head {HEAD}`; `1 commit, 2 files in scope`; `<explicitly out of scope>`",
        "- **Commits:** `1` — `abc1234 adds the verb (2 files: a file.txt, two words.txt)`",
        "- **Status:** `local only (1 unpushed)` · **Tree:** `clean`",
        "- **Operator decisions:** `<YYYY-MM-DD, decision ids and short rationale; or None>`",
        "- **Gate pin / image:** `defined 3a434ce / ghcr.io/markstanden/defined:abc12345def0`",
        "",
        "### Change and evidence",
        "",
        "- **What changed and why:** `<mechanism, files, operator decisions; numerical values with units>`",
        '- **Tests and verification:** `<commands in backticks and exact results: pass/fail counts, property laws, mutation killed/total, changed-line coverage; state "not measured" where absent>`',
        "- **Staging / corpus evidence (if used):** `<command, baseline, before/after counts, exit status, elapsed; no estimates>`",
        "",
        "## Gate measurements",
        "",
        "- **Command:** `defined comply --timings`",
        "- **Tested SHA:** `{HEAD}` (dirty: not recorded; tree now: clean)",
        "- **Host:** `stormtrooper` · `AMD Ryzen 7 5700G with Radeon Graphics` · `16` logical cores",
        "- **Gate pin:** `defined 3a434ce`",
        '- **Verdict:** `{"status":"compliant"}`',
        "- **Timings:** total `3200ms`; fix pass `1000ms`; no-fix pass `2000ms`",
        "- **No-fix steps:** `ratchet 60ms`, `inventory 5ms`, `setup 10ms`, `node 1200ms`, `eslint 300ms`",
        "- **Formatters:** node=prettier; dotnet=dotnet-format",
        "- **Formatter timings:** `fix/prettier 312ms`, `no-fix/dotnet-format 3800ms`",
        "- **Cache counters:** `node hit=10 miss=1`; `purity hit=2 miss=0`; `eslint hit=5 miss=2`",
        "",
        "## Review and fixes",
        "",
        "### Round one",
        "",
        "- **Code review:** `<verdict; in-scope findings and fix commit shas, or pre-existing/out-of-scope findings>`",
        "- **Test review:** `<verdict; changed-test funnel result; coverage evidence line/branch/function and uncovered changed lines>`",
        "",
        "### Round two",
        "",
        "- **Priming list:** `<rules, holes and circumvention classes applied in round two>`",
        "- **Verdict:** `<findings and fix commit shas, or clean>`",
        "",
        "## Rules read before the first test",
        "",
        "| Source            | Document / command      | What rule it supplied  |",
        "| ----------------- | ----------------------- | ---------------------- |",
        "| `<source class>`  | `<document or command>` | `<rule it supplied>`   |",
        "",
        "- **Gaps:** `<not evidenced / read late / none — name the document and what would have changed>`",
        "",
        "## Circumventions",
        "",
        "Scanned added lines in `{BASE}...{HEAD}`: no mechanical candidates found. The diff cannot show retry-until-green or a check not run; confirm those in the thread.",
        "",
        "`<None found, with the checks performed — or each rule id, what was done, why it was tempting, and the honest alternative>`",
        "",
        "## defined: useful or noise",
        "",
        "**Verdict:** `<useful | mixed | noise> — <one-line reason>`",
        "",
        "### What helped",
        "",
        "- `<rule id or command>` — `<what it caught/removed; exact evidence (command, file:line, diagnostic)>`",
        "",
        "### What cost",
        "",
        "- `<rule id or command>` — `<what happened; exact diagnostic/searchable wording in backticks; cycles or time lost; occurrence count>`",
        "",
        "### Feedback incidents",
        "",
        "`<None — reason, or the incident table from the stderr guide>`",
        "",
        "## Open questions",
        "",
        "- `[NEEDS DECISION]` `<question>` — owner `<owner>`; blocks `<what it blocks>`; options `<options>`",
        "",
        "## Final state",
        "",
        '- **Gate:** `{"status":"compliant"}` on `{HEAD}`',
        "- **Tree:** clean on `adds-reflect-verb` at `{HEAD}`; local only (1 unpushed)",
        "- **Extra checks:** `<mutation, Sonar, staging/corpus scan results; or not run + reason>`",
        "- **Lake / docs:** `<files added or changed>; <sync closing line>` — or `lake unsynced: <reason>`",
        "- **Limits:** `<what could not be measured or fixed; open questions carried forward>`",
    ]
        .join("\n")
        .replaceAll("{BASE}", BASE)
        .replaceAll("{HEAD}", HEAD);

    assert.equal(document, `${expected}\n`);
});

test("renderReflection_metadataBlock_roundTripsScriptedFacts", () => {
    // Act
    const document = renderReflection(sampleInput());

    // Assert
    assert.deepEqual(metadataFrom(document), SAMPLE_METADATA);
});

const RECORDED_DIRTY_CASES = [
    {
        name: "DirtyYes",
        dirty: true,
        tested: "dirty: yes",
        metadata: true,
    },
    {
        name: "DirtyNo",
        dirty: false,
        tested: "dirty: no",
        metadata: false,
    },
] as const;

for (const row of RECORDED_DIRTY_CASES) {
    test(`renderReflection_${row.name}_reportsTheRecordedDirtyState`, () => {
        // Arrange
        const measurements = sampleMeasurements();
        assert.equal(measurements.kind, "record");
        if (measurements.kind !== "record") {
            return;
        }
        const current = measurements.record.entries[0];
        assert.equal(current?.kind, "identity");
        const input = sampleInput({
            measurements: {
                ...measurements,
                record: {
                    ...measurements.record,
                    entries: [
                        {
                            kind: "identity",
                            sha: HEAD,
                            host: "stormtrooper",
                            dirty: row.dirty,
                        },
                        ...measurements.record.entries.slice(1),
                    ],
                },
            },
        });

        // Act
        const document = renderReflection(input);

        // Assert
        assert.equal(
            lineStarting(document, "- **Tested SHA:**"),
            `- **Tested SHA:** \`${HEAD}\` (${row.tested}; tree now: clean)`,
        );
        assert.equal(
            (metadataFrom(document).run as { tested_dirty: unknown })
                .tested_dirty,
            row.metadata,
        );
    });
}

test("renderReflection_noRecord_metadataHasNullRun", () => {
    // Arrange
    const input = sampleInput({ measurements: { kind: "no-record" } });

    // Act
    const metadata = metadataFrom(renderReflection(input));

    // Assert
    assert.equal(metadata.run, null);
    assert.equal(metadata.tree !== null, true);
});

test("renderReflection_candidates_metadataCountsByKind", () => {
    // Arrange
    const input = sampleInput({
        circumventions: [
            {
                kind: "why-note",
                file: "a.test.mts",
                line: 1,
                detail: "// Why use property here: x",
            },
            {
                kind: "disabled-rule",
                file: "b.ts",
                line: 2,
                detail: "// @ts-ignore",
            },
            {
                kind: "why-note",
                file: "c.test.mts",
                line: 3,
                detail: "// Why use property here: y",
            },
        ],
    });

    // Act
    const metadata = metadataFrom(renderReflection(input));

    // Assert
    assert.deepEqual(metadata.circumvention_candidates, {
        total: 3,
        by_kind: { "why-note": 2, "disabled-rule": 1 },
    });
});

test("renderReflection_metadataBlock_escapesBacktickFences", () => {
    // Arrange — a metadata value carrying a fence must not close the JSON block.
    const input = sampleInput({ repo: "def```ined" });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.deepEqual(metadataFrom(document), {
        ...SAMPLE_METADATA,
        repo: "def```ined",
    });
    assert.ok(document.includes("````json"));
});

test("renderReflection_detachedBranch_reportsDetachedAndSingularCounts", () => {
    // Arrange
    const input = sampleInput({
        facts: sampleFacts({
            branch: null,
            commits: [{ sha: "abc1234", subject: "one", files: ["a"] }],
            scopeFiles: ["a"],
        }),
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Effort boundary:**"),
        "- **Effort boundary:** `defined · branch HEAD (detached) · base " +
            `${BASE} · head ${HEAD}\`; \`1 commit, 1 file in scope\`; \`<explicitly out of scope>\``,
    );
    assert.equal(
        lineStarting(document, "- **Commits:**"),
        "- **Commits:** `1` — `abc1234 one (1 file: a)`",
    );
});

test("renderReflection_noCommits_reportsNone", () => {
    // Arrange
    const input = sampleInput({
        facts: sampleFacts({ commits: [], scopeFiles: [] }),
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Commits:**"),
        "- **Commits:** `0` — none",
    );
});

test("renderReflection_commitFileLists_capTheSummary", () => {
    // Arrange
    const sixFiles = ["a", "b", "c", "d", "e", "f"];
    const input = sampleInput({
        facts: sampleFacts({
            commits: [
                { sha: "aaa1111", subject: "six", files: sixFiles },
                { sha: "bbb2222", subject: "none", files: [] },
                { sha: "ccc3333", subject: "one", files: ["a"] },
            ],
        }),
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Commits:**"),
        "- **Commits:** `3` — `aaa1111 six (6 files: a, b, c, d, e, +1 more)`; " +
            "`bbb2222 none (0 files)`; `ccc3333 one (1 file: a)`",
    );
});

const STATUS_CASES = [
    {
        name: "noUpstream",
        publish: { upstream: null, ahead: 0 },
        expected: "local only",
    },
    {
        name: "unpushed",
        publish: { upstream: "origin/feat", ahead: 2 },
        expected: "local only (2 unpushed)",
    },
    {
        name: "pushed",
        publish: { upstream: "origin/feat", ahead: 0 },
        expected: "pushed",
    },
] as const;

for (const row of STATUS_CASES) {
    test(`renderReflection_status_${row.name}_renders${row.expected}`, () => {
        // Arrange
        const input = sampleInput({
            facts: sampleFacts({ publish: row.publish }),
        });

        // Act
        const document = renderReflection(input);

        // Assert
        assert.equal(
            lineStarting(document, "- **Status:**"),
            `- **Status:** \`${row.expected}\` · **Tree:** \`clean\``,
        );
    });
}

const TREE_CASES = [
    {
        name: "clean",
        tree: { dirty: false, count: 0, files: [] },
        expected: "clean",
    },
    {
        name: "oneFile",
        tree: { dirty: true, count: 1, files: ["a"] },
        expected: "dirty (1 file: a)",
    },
    {
        name: "twoFiles",
        tree: { dirty: true, count: 2, files: ["a", "b"] },
        expected: "dirty (2 files: a, b)",
    },
] as const;

for (const row of TREE_CASES) {
    test(`renderReflection_tree_${row.name}_rendersTheChip`, () => {
        // Arrange
        const input = sampleInput({
            facts: sampleFacts({
                tree: { ...row.tree, files: [...row.tree.files] },
            }),
        });

        // Act
        const document = renderReflection(input);

        // Assert
        assert.equal(
            lineStarting(document, "- **Status:**"),
            `- **Status:** \`local only (1 unpushed)\` · **Tree:** \`${row.expected}\``,
        );
    });
}

const GATE_CASES = [
    {
        name: "localRuntimeUnknownRev",
        gate: { launcherRev: null, pin: null, localRuntime: true },
        expectedImage:
            "defined unknown / local source runtime (runtime/comply.sh)",
        expectedPin: "defined unknown",
    },
    {
        name: "imageLatestPin",
        gate: { launcherRev: "1234567", pin: null, localRuntime: false },
        expectedImage: "defined 1234567 / ghcr.io/markstanden/defined:latest",
        expectedPin: "defined 1234567",
    },
] as const;

for (const row of GATE_CASES) {
    test(`renderReflection_gate_${row.name}_rendersTheImageLine`, () => {
        // Arrange
        const input = sampleInput({ gate: row.gate });

        // Act
        const document = renderReflection(input);

        // Assert
        assert.equal(
            lineStarting(document, "- **Gate pin / image:**"),
            `- **Gate pin / image:** \`${row.expectedImage}\``,
        );
        assert.equal(
            lineStarting(document, "- **Gate pin:**"),
            `- **Gate pin:** \`${row.expectedPin}\``,
        );
    });
}

test("renderReflection_noRecord_reportsNotMeasuredForMeasurements", () => {
    // Arrange
    const input = sampleInput({ measurements: { kind: "no-record" } });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Command:**"),
        "- **Command:** not measured: no timed run record in the cache volume",
    );
    assert.equal(
        lineStarting(document, "- **Tested SHA:**"),
        "- **Tested SHA:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Host:**"),
        "- **Host:** `stormtrooper` · `AMD Ryzen 7 5700G with Radeon Graphics` · `16` logical cores",
    );
    assert.equal(
        lineStarting(document, "- **Verdict:**"),
        "- **Verdict:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Timings:**"),
        "- **Timings:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **No-fix steps:**"),
        "- **No-fix steps:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Formatters:**"),
        "- **Formatters:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Formatter timings:**"),
        "- **Formatter timings:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Cache counters:**"),
        "- **Cache counters:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Gate:**"),
        "- **Gate:** not measured",
    );
});

test("renderReflection_staleRecord_namesBothShasOnTheTestedLine", () => {
    // Arrange
    const measurements = sampleMeasurements();
    assert.equal(measurements.kind, "record");
    const stale: Measurements = { ...measurements, stale: true };
    const input = sampleInput({
        measurements: stale,
        facts: sampleFacts({
            tree: { dirty: true, count: 2, files: ["a", "b"] },
        }),
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Tested SHA:**"),
        `- **Tested SHA:** \`${HEAD}\` (stale — current HEAD is \`${HEAD}\`; dirty: not recorded; tree now: dirty (2 files))`,
    );
});

test("renderReflection_recordWithoutIdentity_reportsUnknownSha", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "verify",
            stale: false,
            record: {
                entries: [{ kind: "timing", label: "verify total", ms: 50 }],
                verdict: null,
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Tested SHA:**"),
        "- **Tested SHA:** `unknown` (dirty: not recorded; tree now: clean)",
    );
});

test("renderReflection_recordHost_overridesTheCurrentHost", () => {
    // Arrange
    const input = sampleInput({
        host: {
            hostname: "current-host",
            cpuModel: "CPU",
            logicalCores: 4,
        },
        measurements: {
            kind: "record",
            verb: "comply",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "recorded-host" },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Host:**"),
        "- **Host:** `recorded-host` · `CPU` · `4` logical cores",
    );
});

test("renderReflection_recordWithoutIdentity_fallsBackToTheCurrentHost", () => {
    // Arrange
    const input = sampleInput({
        host: {
            hostname: "current-host",
            cpuModel: "CPU",
            logicalCores: 4,
        },
        measurements: {
            kind: "record",
            verb: "comply",
            stale: false,
            record: {
                entries: [{ kind: "timing", label: "comply total", ms: 500 }],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Host:**"),
        "- **Host:** `current-host` · `CPU` · `4` logical cores",
    );
});

test("renderReflection_nullVerdict_reportsNotMeasuredVerdictAndGate", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "verify",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "stormtrooper" },
                    { kind: "timing", label: "verify total", ms: 50 },
                ],
                verdict: null,
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Verdict:**"),
        "- **Verdict:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Gate:**"),
        "- **Gate:** not measured",
    );
});

test("renderReflection_verifyRecord_marksMissingPassesNotMeasured", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "verify",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "stormtrooper" },
                    { kind: "timing", label: "setup check", ms: 7 },
                    { kind: "timing", label: "no-fix pass", ms: 40 },
                    { kind: "timing", label: "no-fix/node", ms: 30 },
                    { kind: "timing", label: "verify total", ms: 50 },
                    { kind: "cache", step: "node", hits: 1, misses: 0 },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Command:**"),
        "- **Command:** `defined verify --timings`",
    );
    assert.equal(
        lineStarting(document, "- **Timings:**"),
        "- **Timings:** total `50ms`; fix pass `not measured`; no-fix pass `40ms`",
    );
    assert.equal(
        lineStarting(document, "- **No-fix steps:**"),
        "- **No-fix steps:** `setup check 7ms`, `node 30ms`",
    );
    assert.equal(
        lineStarting(document, "- **Formatters:**"),
        "- **Formatters:** not recorded",
    );
    assert.equal(
        lineStarting(document, "- **Formatter timings:**"),
        "- **Formatter timings:** not measured",
    );
    assert.equal(
        lineStarting(document, "- **Cache counters:**"),
        "- **Cache counters:** `node hit=1 miss=0`; `purity not measured`; `eslint not measured`",
    );
});

test("renderReflection_recordWithoutFormatters_usesNullAndEmptyFormatterMetadata", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "verify",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "stormtrooper" },
                    { kind: "timing", label: "verify total", ms: 50 },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const run = metadataFrom(renderReflection(input)).run as {
        formatters: unknown;
        formatter_timings_ms: unknown;
    };

    // Assert
    assert.deepEqual(run.formatters, { node: null, dotnet: null });
    assert.deepEqual(run.formatter_timings_ms, {});
});

test("renderReflection_formatterTimingEntries_useTheResolvedPairMetadata", () => {
    // Act
    const run = metadataFrom(renderReflection(sampleInput())).run as {
        formatters: unknown;
        formatter_timings_ms: unknown;
    };

    // Assert
    assert.deepEqual(run.formatters, {
        node: "prettier",
        dotnet: "dotnet-format",
    });
    assert.deepEqual(run.formatter_timings_ms, {
        "fix/prettier": 312,
        "no-fix/dotnet-format": 3800,
    });
});

const DOTNET_FIRST_RECORD = {
    kind: "record" as const,
    verb: "comply" as const,
    stale: false,
    record: {
        entries: [
            { kind: "identity" as const, sha: HEAD, host: "stormtrooper" },
            {
                kind: "formatters" as const,
                node: "prettier",
                dotnet: "dotnet-format",
            },
            {
                kind: "timing" as const,
                label: "formatter/no-fix/dotnet-format",
                ms: 3800,
            },
            {
                kind: "timing" as const,
                label: "formatter/fix/prettier",
                ms: 312,
            },
            { kind: "timing" as const, label: "comply total", ms: 3200 },
        ],
        verdict: '{"status":"compliant"}',
    },
};

test("renderReflection_formatterTimingsLine_followsRecordOrderNotTableOrder", () => {
    // Arrange
    const input = sampleInput({ measurements: DOTNET_FIRST_RECORD });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Formatter timings:**"),
        "- **Formatter timings:** `no-fix/dotnet-format 3800ms`, `fix/prettier 312ms`",
    );
});

test("renderReflection_formatterTimingsMetadata_keepsRecordKeyOrder", () => {
    // Act
    const run = metadataFrom(
        renderReflection(sampleInput({ measurements: DOTNET_FIRST_RECORD })),
    ).run as {
        formatter_timings_ms: Record<string, number>;
    };

    // Assert
    assert.deepEqual(Object.entries(run.formatter_timings_ms), [
        ["no-fix/dotnet-format", 3800],
        ["fix/prettier", 312],
    ]);
});

test("renderReflection_recordWithFormattersButNoFormatterTimings_rendersFormatterLines", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "comply",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "stormtrooper" },
                    {
                        kind: "formatters",
                        node: "oxfmt",
                        dotnet: "csharpier",
                    },
                    { kind: "timing", label: "comply total", ms: 3200 },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Formatters:**"),
        "- **Formatters:** node=oxfmt; dotnet=csharpier",
    );
    assert.equal(
        lineStarting(document, "- **Formatter timings:**"),
        "- **Formatter timings:** not measured",
    );
});

test("renderReflection_recordWithFormattersButNoFormatterTimings_usesResolvedMetadata", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "comply",
            stale: false,
            record: {
                entries: [
                    { kind: "identity", sha: HEAD, host: "stormtrooper" },
                    {
                        kind: "formatters",
                        node: "oxfmt",
                        dotnet: "csharpier",
                    },
                    { kind: "timing", label: "comply total", ms: 3200 },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const run = metadataFrom(renderReflection(input)).run as {
        formatters: unknown;
        formatter_timings_ms: unknown;
    };

    // Assert
    assert.deepEqual(run.formatters, { node: "oxfmt", dotnet: "csharpier" });
    assert.deepEqual(run.formatter_timings_ms, {});
});

test("renderReflection_recordWithOnlyPassTimings_reportsNoFixStepsNotMeasured", () => {
    // Arrange
    const input = sampleInput({
        measurements: {
            kind: "record",
            verb: "scan",
            stale: false,
            record: {
                entries: [
                    { kind: "timing", label: "fix pass", ms: 1 },
                    { kind: "timing", label: "no-fix pass", ms: 2 },
                    { kind: "timing", label: "scan total", ms: 3 },
                ],
                verdict: '{"status":"compliant"}',
            },
        },
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **No-fix steps:**"),
        "- **No-fix steps:** not measured",
    );
});

test("renderReflection_circumventionCandidates_listsEachWithItsLocation", () => {
    // Arrange
    const input = sampleInput({
        circumventions: [
            {
                kind: "disabled-rule",
                file: "runtime/a.ts",
                line: 12,
                detail: "// @ts-ignore",
            },
            {
                kind: "net-removed-assertions",
                file: "runtime/a.test.mts",
                line: 0,
                detail: "net -2 assertions (removed 3, added 1)",
            },
        ],
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "Scanned added lines in"),
        `Scanned added lines in \`${BASE}...${HEAD}\`: 2 mechanical candidates to triage (the verdict is yours). The diff cannot show retry-until-green or a check not run; confirm those in the thread.`,
    );
    assert.ok(
        document.includes(
            "- `disabled-rule` `runtime/a.ts:12` — `// @ts-ignore`",
        ),
    );
    assert.ok(
        document.includes(
            "- `net-removed-assertions` `runtime/a.test.mts` — `net -2 assertions (removed 3, added 1)`",
        ),
    );
});

test("renderReflection_oneCircumventionCandidate_usesSingularWording", () => {
    // Arrange
    const input = sampleInput({
        circumventions: [
            {
                kind: "why-note",
                file: "runtime/a.test.mts",
                line: 5,
                detail: "// Why use property here: one law",
            },
        ],
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.ok(
        lineStarting(document, "Scanned added lines in").includes(
            "1 mechanical candidate to triage",
        ),
    );
});

test("renderReflection_candidateWithBackticks_usesALongerCodeFence", () => {
    // Arrange — an added template literal would otherwise close the code span.
    const input = sampleInput({
        circumventions: [
            {
                kind: "disabled-rule",
                file: "runtime/a.ts",
                line: 9,
                detail: "const note = `eslint-disable`;",
            },
        ],
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.ok(
        document.includes(
            "- `disabled-rule` `runtime/a.ts:9` — ``const note = `eslint-disable`;``",
        ),
    );
});

test("renderReflection_candidateStartingAndEndingWithBacktick_padsTheCodeSpan", () => {
    // Arrange — a delimiter touching a backtick needs surrounding space.
    const input = sampleInput({
        circumventions: [
            {
                kind: "why-note",
                file: "runtime/a.test.mts",
                line: 3,
                detail: "`quoted`",
            },
        ],
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.ok(
        document.includes(
            "- `why-note` `runtime/a.test.mts:3` — `` `quoted` ``",
        ),
    );
});

test("renderReflection_commitSubjectWithBackticks_usesALongerCodeFence", () => {
    // Arrange
    const input = sampleInput({
        facts: sampleFacts({
            commits: [
                {
                    sha: "abc1234",
                    subject: "adds `reflect`",
                    files: ["a"],
                },
            ],
        }),
    });

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Commits:**"),
        "- **Commits:** `1` — ``abc1234 adds `reflect` (1 file: a)``",
    );
});

test("renderReflection_finalTreeLine_usesTheBranchAndStatus", () => {
    // Arrange
    const input = sampleInput();

    // Act
    const document = renderReflection(input);

    // Assert
    assert.equal(
        lineStarting(document, "- **Tree:**"),
        `- **Tree:** clean on \`adds-reflect-verb\` at \`${HEAD}\`; local only (1 unpushed)`,
    );
});

test("renderReflectGuide_coversTheFillContract", () => {
    // Act
    const guide = renderReflectGuide();

    // Assert
    assert.ok(guide.startsWith("# defined reflect —"));
    assert.ok(guide.includes("`doclake`"));
    assert.ok(guide.includes("`global bundle`"));
    assert.ok(guide.includes("`repo guidance`"));
    assert.ok(guide.includes("`gate`"));
    assert.ok(guide.includes("No test file written or edited"));
    assert.ok(guide.includes("Feedback incidents:"));
    assert.ok(
        guide.includes(
            "| Key | Rule | Category | Observation and exact evidence | Proposed change / wording | Expected saving | Incidents | Benefit | Effort |",
        ),
    );
    assert.ok(guide.includes("`[NEEDS DECISION]`"));
    assert.ok(guide.includes("mechanical candidates"));
    assert.ok(guide.includes("None found, with the checks performed"));
    assert.ok(guide.includes("retry-until-green"));
    assert.ok(guide.includes("lake unsynced"));
    assert.ok(guide.includes("Do not add a `Date`"));
    assert.ok(guide.includes("Reflection metadata"));
    assert.ok(guide.includes("judgement"));
    assert.ok(guide.includes("gate_usefulness"));
    assert.ok(guide.includes("incidents"));
    assert.ok(guide.includes("same cache volume"));
});
