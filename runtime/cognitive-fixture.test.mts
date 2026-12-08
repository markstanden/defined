// Integration test: the in-house cognitive-complexity rule against the baked
// house config, over a committed corpus.
//
// Every row of runtime/lib/cognitive-corpus.mts lands in one temp git repo as
// `lib/<n>-<name>.mts`; one `comply --check-only` pass with the rule's door
// pinned to 1 makes every function report, and the fixture asserts the score in
// each `house/cognitive-complexity` message equals the corpus's expected value.
// A second repo proves the default boundary: 10 clean, 11 and 16 reported.
//
// Requires a container engine + the gate image (comply.sh builds it on first
// run); skips cleanly on a bare machine, like purity-fixture.test.mts.
// Run: node --test runtime/cognitive-fixture.test.mts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { run } from "../lib/proc.mts";
import { COGNITIVE_CORPUS } from "./lib/cognitive-corpus.mts";

function hasEngine(): boolean {
    if (process.env.ACT === "true") {
        return false;
    }
    return existsSync("/usr/bin/podman") || existsSync("/usr/bin/docker");
}

function gateShim(): string {
    return resolve(import.meta.dirname, "comply.sh");
}

interface GateError {
    check: string;
    kind: string;
    file?: string;
    line?: number;
    column?: number;
    rule?: string;
    message: string;
}

interface GateResult {
    status: string;
    results: Record<string, string>;
    errors?: GateError[];
}

function parseGate(stdout: string): GateResult {
    const line = stdout.trim().split("\n").filter(Boolean).at(-1);
    assert.ok(line, "the gate must print a JSON result line");
    return JSON.parse(line!) as GateResult;
}

async function makeGitRepo(files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "quality-cognitive-fixture-"));
    for (const [path, content] of Object.entries(files)) {
        const dir = path.split("/").slice(0, -1).join("/");
        if (dir !== "") {
            await mkdir(join(root, dir), { recursive: true });
        }
        await writeFile(join(root, path), content);
    }
    for (const args of [
        ["init", "-q"],
        ["config", "user.email", "fixture@test"],
        ["config", "user.name", "fixture"],
        // Never inherit the host's signing policy: an expired gpg-agent turns
        // this commit into a pinentry prompt and a 60s timeout.
        ["config", "commit.gpgsign", "false"],
        ["config", "maintenance.auto", "false"],
        ["config", "gc.auto", "0"],
        ["add", "-A"],
        ["commit", "-qm", "fixture"],
    ]) {
        const result = await run({ cmd: "git", args, cwd: root });
        assert.equal(
            result.status,
            0,
            `git ${args.join(" ")}: ${result.stderr}`,
        );
    }
    return root;
}

interface ReportedScore {
    file: string;
    name: string;
    score: number;
}

/** Scores named out of the rule's stable message, in file order. */
function reportedScores(errors: GateError[]): ReportedScore[] {
    const pattern = /^"([^"]+)" has cognitive complexity (\d+) \(max \d+\)/u;
    return errors
        .filter((error) => error.rule === "house/cognitive-complexity")
        .flatMap((error) => {
            const match = pattern.exec(error.message);
            if (match === null) {
                return [];
            }
            return [
                {
                    file: error.file ?? "",
                    name: match[1]!,
                    score: Number.parseInt(match[2]!, 10),
                },
            ];
        });
}

function corpusRepo(): Record<string, string> {
    const files: Record<string, string> = {
        ".defined.json": `${JSON.stringify(
            { eslint: { cognitiveComplexityMax: 1 } },
            null,
            4,
        )}\n`,
    };
    COGNITIVE_CORPUS.forEach((entry, index) => {
        files[`lib/${String(index).padStart(3, "0")}-${entry.name}.mts`] =
            `${entry.code}\n`;
    });
    return files;
}

test(
    "every corpus snippet reports its committed cognitive score",
    { skip: !hasEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo(corpusRepo());
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert — the snippets deliberately fail, so the gate is red.
            assert.equal(
                check.status,
                1,
                `the corpus fixture must fail, got:\n${check.stdout}`,
            );
            const gate = parseGate(check.stdout);
            assert.equal(gate.results.eslint, "fail");
            const scores = reportedScores(gate.errors ?? []);
            assert.ok(scores.length > 0, "the rule must report at max 1");
            // A corpus row at 0 or 1 cannot report at max 1: the assertion
            // proves the rule scores it at most 1. The exact 0-vs-1 boundary
            // (a switch, one if) is pinned by the host AST tests.

            const failures: string[] = [];
            COGNITIVE_CORPUS.forEach((entry, index) => {
                const file = `lib/${String(index).padStart(3, "0")}-${entry.name}.mts`;
                const inFile = scores.filter((score) => score.file === file);
                const reported = inFile.find(
                    (score) => score.name === entry.fn,
                );
                if (entry.expected <= 1) {
                    if (reported !== undefined) {
                        failures.push(
                            `${entry.name}: expected no report, got ${String(reported.score)}`,
                        );
                    }
                    return;
                }
                if (reported === undefined) {
                    failures.push(
                        `${entry.name}: no report for "${entry.fn}" (max 1)`,
                    );
                    return;
                }
                if (reported.score !== entry.expected) {
                    failures.push(
                        `${entry.name}: expected ${String(entry.expected)}, got ${String(reported.score)} (${entry.source})`,
                    );
                }
            });

            // Assert
            assert.deepEqual(failures, []);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    },
);

const BOUNDARY_FILES: Record<string, string> = {
    ".defined.json": "{}\n",
    "lib/bounds.mts": [
        "export function atTen(a: boolean, b: boolean, c: boolean, d: boolean): number {",
        "    if (a) {",
        "        if (b) {",
        "            if (c) {",
        "                if (d) {",
        "                    return 1;",
        "                }",
        "            }",
        "        }",
        "    }",
        "    return 0;",
        "}",
        "",
        "export function atEleven(a: boolean, b: boolean, c: boolean, d: boolean): number {",
        "    if (a) {",
        "        return -1;",
        "    }",
        "    if (a) {",
        "        if (b) {",
        "            if (c) {",
        "                if (d) {",
        "                    return 1;",
        "                }",
        "            }",
        "        }",
        "    }",
        "    return 0;",
        "}",
        "",
        "export function atSixteen(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean): number {",
        "    if (a) {",
        "        return -1;",
        "    }",
        "    if (a) {",
        "        if (b) {",
        "            if (c) {",
        "                if (d) {",
        "                    if (e) {",
        "                        return 1;",
        "                    }",
        "                }",
        "            }",
        "        }",
        "    }",
        "    return 0;",
        "}",
        "",
    ].join("\n"),
};

test(
    "the default threshold passes exactly ten and reports eleven and sixteen",
    { skip: !hasEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo(BOUNDARY_FILES);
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
                `the boundary fixture must fail, got:\n${check.stdout}`,
            );
            const gate = parseGate(check.stdout);
            assert.equal(gate.results.eslint, "fail");
            const scores = reportedScores(gate.errors ?? []).filter(
                (score) => score.file === "lib/bounds.mts",
            );
            assert.deepEqual(
                scores.map(({ name, score }) => [name, score]),
                [
                    ["atEleven", 11],
                    ["atSixteen", 16],
                ],
                "ten stays clean; eleven and sixteen fail by name and score",
            );
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    },
);
