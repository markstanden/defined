// Tests for docs/defined: the remedy catalogue's nudge contract.
//
// The catalogue is house policy, not an accident record: every fixed rule id
// the gate can emit has one home, each unbounded family is represented by its
// family doc, every home nudges `defined explain <term>` from its Summary and
// its opening blockquote, and every term it names must resolve.
// Run: node --test runtime/lib/explain-docs.test.mts

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import type { DefinedConfig } from "./config.mts";
import { explainTopic } from "./explain.mts";
import { OWNED_RULE_IDS } from "./explain-topics.mts";
import {
    DEFECT_RULES,
    SUPPRESSIBLE_RULES,
} from "../core/test-review/rules.mts";

const DOCS_DIR = resolve(import.meta.dirname, "../../docs/defined");
const CLAIM_SECTION =
    /^## (?:Facts|Inferred|Tested|Failed approaches|Open questions)\s*$/mu;
const NUDGE_ONE = /`defined explain ([^`\s]+)`/u;
const NUDGE_ALL = /`defined explain ([^`\s]+)`/gu;

/** The doc file names, sorted; `.md` only. */
function docFiles(): string[] {
    return readdirSync(DOCS_DIR)
        .filter((name) => name.endsWith(".md"))
        .sort();
}

/** A doc's text, read from the catalogue directory. */
function readDoc(name: string): string {
    return readFileSync(join(DOCS_DIR, name), "utf8");
}

/** The front-matter fields, parsed from the leading `---` block. */
function frontMatter(text: string): Record<string, string> {
    const block = /^---\n([\s\S]*?)\n---\n/u.exec(text);
    if (block === null) {
        return {};
    }
    const fields: Record<string, string> = {};
    for (const line of block[1]!.split("\n")) {
        const colon = line.indexOf(":");
        if (colon === -1) {
            continue;
        }
        const key = line.slice(0, colon).trim();
        if (!/^[A-Za-z]+$/u.test(key)) {
            continue;
        }
        fields[key] = line.slice(colon + 1).trim();
    }
    return fields;
}

/** The first H1 line, or undefined. */
function titleOf(text: string): string | undefined {
    return /^# (.+)$/mu.exec(text)?.[1];
}

/** Every distinct `defined explain <term>` in the doc, in order. */
function nudgesOf(text: string): string[] {
    return [
        ...new Set([...text.matchAll(NUDGE_ALL)].map((match) => match[1]!)),
    ];
}

/** Deps that never touch the filesystem: fake guidance, config and probe. */
function fakeDeps() {
    return {
        standardsDirFn: () => "/gate/standards",
        readFileFn: async () => "# Fake doc\nbody\n",
        loadConfigFn: async () => ({ version: "" }) as DefinedConfig,
        existsFn: () => false,
    };
}

/** Every term documented by the catalogue, mapped to its home doc. */
function documentedTerms(): Map<string, string[]> {
    const homes = new Map<string, string[]>();
    for (const name of docFiles()) {
        for (const term of nudgesOf(readDoc(name))) {
            homes.set(term, [...(homes.get(term) ?? []), name]);
        }
    }
    return homes;
}

test("remedyDocs_directoryHoldsTheCatalogue", () => {
    // Act
    const files = docFiles();

    // Assert
    assert.ok(
        existsSync(DOCS_DIR),
        `the catalogue directory exists: ${DOCS_DIR}`,
    );
    assert.ok(files.length > 0, "the catalogue holds at least one doc");
});

test("remedyDocs_coverEveryFixedRule", () => {
    // Arrange — every emitted test-review rule plus the fixed gate-owned ids.
    const required = [
        ...DEFECT_RULES,
        ...SUPPRESSIBLE_RULES,
        ...OWNED_RULE_IDS,
    ];

    // Act
    const documented = documentedTerms();

    // Assert
    const missing = required.filter((term) => !documented.has(term));
    assert.deepEqual(
        missing,
        [],
        `undocumented fixed rule ids: ${missing.join(", ")}`,
    );
});

test("remedyDocs_coverEveryCanonAuditRule", () => {
    // Arrange — the ten audit rule ids the verb's findings can carry.
    const required = [
        "audit/config-weakening",
        "audit/coverage-exclusion",
        "audit/legacy-migration",
        "audit/sonar-exclusion",
        "audit/suppression-marker",
        "audit/skip-or-focus",
        "audit/purity-undeclared",
        "audit/undeclared-file",
        "audit/declaration-error",
        "audit/config-invalid",
    ];

    // Act
    const documented = documentedTerms();

    // Assert
    const missing = required.filter((term) => !documented.has(term));
    assert.deepEqual(
        missing,
        [],
        `undocumented audit rule ids: ${missing.join(", ")}`,
    );
});

test("remedyDocs_representEachUnboundedFamily", () => {
    // Arrange — an unbounded family is served by one doc, so a representative
    // per family stands in for the family.
    const representatives = [
        "@typescript-eslint/naming-convention",
        "jsdoc/require-jsdoc",
        "jsdoc/check-param-names",
        "jsdoc/require-param-description",
        "jsdoc/require-param-name",
        "jsdoc/require-returns-description",
        "jsdoc/require-description",
        "regexp/no-super-linear-backtracking",
        "regexp/no-super-linear-move",
        "SC2086",
        "line-length",
    ];

    // Act
    const documented = documentedTerms();

    // Assert
    const missing = representatives.filter((term) => !documented.has(term));
    assert.deepEqual(
        missing,
        [],
        `undocumented family representatives: ${missing.join(", ")}`,
    );
});

test("remedyDocs_everyDocCarriesfrontMatterAnH1AndAClaimSection", () => {
    // Arrange
    const problems: string[] = [];

    // Act
    for (const name of docFiles()) {
        const text = readDoc(name);
        const fields = frontMatter(text);
        if (fields.Area !== "defined") {
            problems.push(`${name}: Area is not "defined"`);
        }
        if (!fields.Keywords) {
            problems.push(`${name}: Keywords is missing`);
        }
        if (!fields.Summary) {
            problems.push(`${name}: Summary is missing`);
        }
        if (fields.Date !== undefined) {
            problems.push(`${name}: Date is derived from git, never written`);
        }
        if (!titleOf(text)) {
            problems.push(`${name}: H1 is missing`);
        }
        if (!CLAIM_SECTION.test(text)) {
            problems.push(`${name}: claim section is missing`);
        }
    }

    // Assert
    assert.deepEqual(problems, []);
});

test("remedyDocs_everySummaryCarriesTheExplainNudge", () => {
    // Arrange
    const problems: string[] = [];

    // Act
    for (const name of docFiles()) {
        const summary = frontMatter(readDoc(name)).Summary ?? "";
        if (!NUDGE_ONE.test(summary)) {
            problems.push(`${name}: Summary does not name defined explain`);
        }
    }

    // Assert
    assert.deepEqual(problems, []);
});

test("remedyDocs_everyDocumentedTermResolves", async () => {
    // Arrange
    const terms = [...documentedTerms().keys()];

    // Act
    const resolutions = await Promise.allSettled(
        terms.map((topic) =>
            explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() }),
        ),
    );

    // Assert — a nudge that does not resolve is a dead pointer.
    const unresolved = terms.filter(
        (_, index) => resolutions[index]!.status === "rejected",
    );
    assert.deepEqual(
        unresolved,
        [],
        `terms explain does not know: ${unresolved.join(", ")}`,
    );
});

test("remedyDocs_openingBlockquoteCarriesTheNudge", () => {
    // Arrange
    const problems: string[] = [];

    // Act — the first blockquote after the H1 is the front-and-centre nudge.
    for (const name of docFiles()) {
        const text = readDoc(name);
        const titleAt = text.indexOf("\n# ");
        const blockquote =
            /(?:^|\n)((?:> ?[^\n]*\n)+)/u.exec(text.slice(titleAt))?.[1] ?? "";
        if (!NUDGE_ONE.test(blockquote)) {
            problems.push(
                `${name}: opening blockquote does not name defined explain`,
            );
        }
    }

    // Assert
    assert.deepEqual(problems, []);
});

test("remedyDocs_eachTermHasExactlyOneHome", () => {
    // Act
    const homes = documentedTerms();

    // Assert
    const shared = [...homes].filter(([, docs]) => docs.length > 1);
    assert.deepEqual(
        shared.map(([term, docs]) => `${term}: ${docs.join(", ")}`),
        [],
    );
});

test("remedyDocs_titlesAreDistinct", () => {
    // Act
    const titles = docFiles().map((name) => titleOf(readDoc(name)));

    // Assert
    assert.equal(new Set(titles).size, titles.length);
});
