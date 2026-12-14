// Guards the executable worked examples in docs/defined: every
// `<!-- before: <rule> -->` block must fail its named ESLint rule, and every
// `<!-- after: <rule> -->` block must pass the house lint config clean.
//
// The host has no ESLint plugins, so the check runs through the gate shim in
// the baked container image, like cognitive-fixture.test.mts.
// Run: node --test runtime/remedy-fixture.test.mts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { run } from "../lib/proc.mts";
import {
    gateShim,
    hasContainerEngine,
    makeGitRepo,
    parseGate,
    removeFixtureRepo,
} from "./test-helpers.mts";

const DOCS_DIR = resolve(import.meta.dirname, "../docs/defined");
const MARKER = /^<!-- (?<kind>before|after): (?<rule>[a-z0-9@._/-]+) -->$/u;
const FENCE_OPEN = /^```ts$/u;
const FENCE_CLOSE = /^```$/u;

const EXPECTED_MARKERS = [
    "boolean-flag.md:house/no-boolean-flag",
    "complexity.md:house/cognitive-complexity",
    "duplicate-conditionals.md:house/duplicate-conditionals",
    "optional-spread-duplication.md:house/optional-spread-duplication",
    "regex-density.md:house/regex-density",
    "super-linear-regex.md:regexp/no-super-linear-backtracking",
];

interface RemedyExample {
    page: string;
    kind: "before" | "after";
    rule: string;
    file: string;
    code: string;
}

/** Extract every marked example fence from the docs/defined catalogue. */
function markedExamples(): RemedyExample[] {
    const examples: RemedyExample[] = [];
    const pages = readdirSync(DOCS_DIR)
        .filter((name) => name.endsWith(".md"))
        .sort();
    for (const page of pages) {
        const lines = readFileSync(join(DOCS_DIR, page), "utf8").split("\n");
        const counts = new Map<string, number>();
        for (let index = 0; index < lines.length; index += 1) {
            const marker = MARKER.exec(lines[index] ?? "");
            if (marker === null) {
                continue;
            }
            const kind = marker.groups?.["kind"];
            const rule = marker.groups?.["rule"];
            if ((kind !== "before" && kind !== "after") || rule === undefined) {
                continue;
            }
            const nextMarker = lines.findIndex(
                (line, candidate) => candidate > index && MARKER.test(line),
            );
            const regionEnd = nextMarker === -1 ? lines.length : nextMarker;
            const open = lines.findIndex(
                (line, candidate) =>
                    candidate > index &&
                    candidate < regionEnd &&
                    FENCE_OPEN.test(line),
            );
            if (open === -1) {
                throw new Error(
                    `${page}: ${kind} marker for ${rule} has no ts fence`,
                );
            }
            const close = lines.findIndex(
                (line, candidate) =>
                    candidate > open &&
                    candidate < regionEnd &&
                    FENCE_CLOSE.test(line),
            );
            if (close === -1) {
                throw new Error(
                    `${page}: ${kind} marker for ${rule} has an unterminated fence`,
                );
            }
            const ordinal = (counts.get(kind) ?? 0) + 1;
            counts.set(kind, ordinal);
            const stem = page.replace(/\.md$/u, "");
            examples.push({
                page,
                kind,
                rule,
                file: `lib/${stem}-${kind}-${ordinal}.mts`,
                code: lines.slice(open + 1, close).join("\n"),
            });
        }
    }
    return examples;
}

/** The sorted `page:rule` names for each marker kind. */
function markerPairs(examples: RemedyExample[]): {
    before: string[];
    after: string[];
} {
    const namesFor = (kind: RemedyExample["kind"]): string[] =>
        examples
            .filter((example) => example.kind === kind)
            .map((example) => `${example.page}:${example.rule}`)
            .sort();
    return { before: namesFor("before"), after: namesFor("after") };
}

test("remedyExamples_catalogue_marksEachPairedRuleExample", () => {
    // Arrange
    const examples = markedExamples();

    // Act
    const { before, after } = markerPairs(examples);

    // Assert
    assert.deepEqual(after, before);
    assert.deepEqual(before, [...EXPECTED_MARKERS].sort());
});

test(
    "remedyExamples_markedExamples_failTheirRuleAndPassClean",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const examples = markedExamples();
        const files: Record<string, string> = { ".defined.json": "{}\n" };
        for (const example of examples) {
            files[example.file] = `${example.code}\n`;
        }
        const root = await makeGitRepo({
            files,
            prefix: "quality-remedy-fixture-",
        });
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(
                check.status,
                1,
                `the before examples must fail, got:\n${check.stdout}`,
            );
            const gate = parseGate(check.stdout);
            const eslintErrors = (gate.errors ?? []).filter(
                (error) => error.check === "eslint",
            );
            const failures: string[] = [];
            for (const example of examples) {
                const messages = eslintErrors.filter(
                    (error) => error.file === example.file,
                );
                if (example.kind === "before") {
                    if (
                        !messages.some((error) => error.rule === example.rule)
                    ) {
                        failures.push(
                            `${example.page} before must fail ${example.rule}, got ${
                                messages
                                    .map((error) => error.rule ?? "unknown")
                                    .join(", ") || "no findings"
                            }`,
                        );
                    }
                    continue;
                }
                if (messages.length > 0) {
                    failures.push(
                        `${example.page} after must pass clean, got ${messages
                            .map(
                                (error) =>
                                    `${error.rule ?? "unknown"}: ${error.message}`,
                            )
                            .join("; ")}`,
                    );
                }
            }
            assert.deepEqual(failures, []);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);
