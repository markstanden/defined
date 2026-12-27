// Integration test: the opt-in purity/CQS step against the real baked rules.
//
// Two container runs, both through runtime/comply.sh:
//   1. a deliberately impure/CQS-breaking consumer with eslint disabled, a repo
//      config that ignores the tree, and an inline suppression — every opted-in
//      finding must still be reported, green files stay clean, and read-only
//      verify must not touch the checkout;
//   2. the repaired consumer: the file read moves to the caller, the CQS
//      contract is satisfiable, purity passes while an ordinary ESLint finding
//      still fails the eslint step.
//
// Also proves `defined explain` serves the new step/rule guidance offline.
// Requires a container engine + the gate image (comply.sh builds it on first
// run); skips cleanly on a bare machine, like fixture.test.mts.
// Run: node --test runtime/purity-fixture.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { run } from "../lib/proc.mts";
import {
    gateShim,
    hasContainerEngine,
    makeGitRepo,
    parseGate,
    removeFixtureRepo,
    type GateError,
} from "./test-helpers.mts";

function hashTree(root: string): Map<string, string> {
    const hashes = new Map<string, string>();
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            // `.git` is not the checkout: a read-only gate may still let git
            // refresh its index stat cache, which is not a source write.
            if (entry.name === ".git") {
                continue;
            }
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile()) {
                hashes.set(
                    relative(root, full),
                    createHash("sha256").update(readFileSync(full)).digest("hex"),
                );
            }
        }
    };
    walk(root);
    return hashes;
}

const RED_FILES: Record<string, string> = {
    "eslint.config.mjs": 'export default [{ ignores: ["lib/**"] }];\n',
    ".defined.json": `${JSON.stringify(
        {
            eslint: { disable: true },
            purity: {
                pureModules: [
                    "lib/pure/**/*.mts",
                    "lib/pure/**/*.tsx",
                    "lib/pure/**/*.jsx",
                    "lib/pure/imports.mts",
                ],
                commands: [
                    { file: "lib/receipts.mts", name: "saveReceipt" },
                    { file: "lib/receipts.mts", name: "saveExpression" },
                    { file: "lib/receipts.mts", name: "savePayload" },
                    { file: "lib/receipts.mts", name: "saveAndReturn" },
                    { file: "lib/receipts.mts", name: "saveWithCallback" },
                    { file: "lib/receipts.mts", name: "saveUndefined" },
                    { file: "lib/receipts.mts", name: "saveVoid" },
                    { file: "lib/receipts.mts", name: "saveShadowed" },
                    { file: "lib/receipts.mts", name: "saveStale" },
                    { file: "lib/receipts.mts", name: "saveOverload" },
                    { file: "lib/receipts.mts", name: "saveMethod" },
                    { file: "lib/receipts.mts", name: "saveGenerator" },
                    { file: "lib/receipts.mts", name: "saveLet" },
                ],
                queries: [
                    { file: "lib/receipts.mts", name: "readPersisted" },
                    { file: "lib/receipts.mts", name: "readDerived" },
                    { file: "lib/receipts.mts", name: "readSum" },
                    { file: "lib/receipts.mts", name: "writeCache" },
                    { file: "lib/receipts.mts", name: "readAndMutate" },
                    { file: "lib/receipts.mts", name: "readDestruct" },
                    { file: "lib/receipts.mts", name: "readArray" },
                    { file: "lib/receipts.mts", name: "readForOf" },
                ],
            },
        },
        null,
        4,
    )}\n`,
    "lib/pure/imports.mts": [
        'import { readFile } from "node:fs/promises";',
        'import "node:fs";',
        'import fs from "fs";',
        'import { stat } from "fs/promises";',
        'export { readFile as read } from "node:fs/promises";',
        'export * from "node:events";',
        'import os = require("node:os");',
        'const literal = import("node:fs");',
        'const computed = import(`node:${"fs"}`);',
        'const loader = require("node:os");',
        "export const keep = [readFile, fs, stat, os, literal, computed, loader];",
        "",
    ].join("\n"),
    "lib/pure/ambient.mts": [
        "export function readEnv() { return process.env.X; }",
        'export function log() { console.log("x"); }',
        'export function load() { return fetch("x"); }',
        "export function later() { setTimeout(() => {}, 0); }",
        "export function tick() { return setInterval(() => {}, 0); }",
        "export function soon() { setImmediate(() => {}); }",
        "export function stamp() { return Date(); }",
        "export function stampArg() { return Date(1); }",
        "export function now() { return new Date(); }",
        "export function nowMs() { return Date.now(); }",
        "export function random() { return Math.random(); }",
        "export function viaGlobal() { return globalThis.process.env.X; }",
        'export function viaKey() { return globalThis["console"]; }',
        "export function globalNow() { return globalThis.Date.now(); }",
        'export function globalRandom() { return globalThis["Math"]["random"](); }',
        "export function globalCall() { return globalThis.Date(); }",
        "export function globalNew() { return new globalThis.Date(); }",
        "export function mode() { return import.meta.env.MODE; }",
        "export function wait() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1); }",
        "export function waitAsync() { return Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }",
        "export function notify() { return Atomics.notify(new Int32Array(new SharedArrayBuffer(4)), 0); }",
        "export function globalWait() { globalThis.Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1); }",
        "export function globalWaitAsync() { return globalThis.Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }",
        "export function globalNotify() { return globalThis.Atomics.notify(new Int32Array(new SharedArrayBuffer(4)), 0); }",
        "export function boundWait() { return Atomics.wait.bind(null); }",
        "export function globalBoundWait() { return globalThis.Atomics.wait.bind(null); }",
        "",
    ].join("\n"),
    "lib/pure/meta-url.mts": ["export function url() { return import.meta.url; }", ""].join("\n"),
    "lib/pure/atomics-load.mts": [
        "export function read(view: Int32Array) { return Atomics.load(view, 0); }",
        "export function globalRead(view: Int32Array) { return globalThis.Atomics.load(view, 0); }",
        "",
    ].join("\n"),
    "lib/pure/shadow.mts": [
        "export function read(process: { env: string }) { return process.env; }",
        'export function say(console: { log: (value: string) => void }) { console.log("x"); }',
        "export function rand() { const Math = { random: () => 0 }; return Math.random(); }",
        "export function call({ Date }: { Date: () => number }) { return Date(); }",
        "export const biggest = Math.max(1, 2);",
        "export const epoch = new Date(0);",
        'export const parsed = Date.parse("2020-01-01");',
        "export function shadowedAtomics(Atomics: { wait: (...args: unknown[]) => unknown }) { return Atomics.wait(1, 2, 3, 4); }",
        "",
    ].join("\n"),
    "lib/pure/mutate.mts": [
        "export function assign(input: { count: number }) { input.count = 1; }",
        "export function update(input: { count: number }) { input.count++; }",
        "export function remove(input: { count: number }) { delete input.count; }",
        "export function optional(input: { count: number }) { delete input?.count; }",
        "export function destruct(input: { count: number }, source: { count: number }) {",
        "    ({ count: input.count } = source);",
        "}",
        "export function local(input: { items: number[] }) { const out = [...input.items]; out.push(1); return out; }",
        "",
    ].join("\n"),
    "lib/pure/alias.mts": [
        "export function alias(input: { count: number }) { const target = input; target.count = 1; return target; }",
        'export function injected(repo: { write: (value: string) => void }) { repo.write("x"); }',
        "",
    ].join("\n"),
    "lib/pure/type-only.mts": [
        'import type { Stats } from "node:fs";',
        'import { type PathLike } from "node:path";',
        'export type { Stats as S } from "node:fs";',
        'export { type PathLike as P } from "node:path";',
        'export type * from "node:stream";',
        'import type os = require("node:os");',
        'export type X = typeof import("node:fs");',
        "export type F = typeof os;",
        "export const constant = 1;",
        "",
    ].join("\n"),
    "lib/pure/view.tsx": [
        "export function View({ label }: { label: string }) {",
        "    return <span>{label}</span>;",
        "}",
        "",
    ].join("\n"),
    "lib/pure/view.jsx": ["export const View = () => <div />;", ""].join("\n"),
    "lib/pure/with space.mts": [
        'import { join } from "node:path";',
        "export const path = join;",
        "",
    ].join("\n"),
    "lib/pure/suppressed.mts": [
        "// eslint-disable-next-line defined/pure-module",
        'import { readFile } from "node:fs/promises";',
        "export const keep = readFile;",
        "",
    ].join("\n"),
    "lib/pure/helper.mts": [
        'import { double } from "./double.mts";',
        "export function compute(value: number) { return double(value); }",
        "",
    ].join("\n"),
    "lib/pure/double.mts": ["export function double(value: number) { return value * 2; }", ""].join(
        "\n",
    ),
    "lib/pure/wrapper.mts": [
        'import { readText } from "../adapters/io.mts";',
        'export function load() { return readText("x"); }',
        "",
    ].join("\n"),
    "lib/pure/colocated.test.mts": [
        'import { test } from "node:test";',
        "export const keep = test;",
        "",
    ].join("\n"),
    "lib/adapters/io.mts": [
        'import { readFile } from "node:fs/promises";',
        'export async function readText(path: string) { return readFile(path, "utf8"); }',
        "",
    ].join("\n"),
    "lib/not-selected/shell.mts": [
        'import { readFile } from "node:fs/promises";',
        "export const keep = readFile;",
        "",
    ].join("\n"),
    "lib/receipts.mts": [
        "let cache = 0;",
        "",
        "export async function saveReceipt(input: string): Promise<void> {",
        "    cache = input.length;",
        "}",
        "",
        "export const saveExpression = () => 42;",
        "",
        "export const savePayload = async () => ({ ok: true });",
        "",
        "export const saveShadowed = () => {",
        "    const undefined = 1;",
        "    return undefined;",
        "};",
        "",
        "export const saveUndefined = () => undefined;",
        "",
        "export const saveVoid = () => {",
        "    return void saveUndefined();",
        "};",
        "",
        "export function saveWithCallback(): void {",
        "    [1, 2].map((value) => value * 2);",
        "}",
        "",
        "export function saveAndReturn(state: { count: number }) {",
        "    state.count += 1;",
        "    return state.count;",
        "}",
        "",
        "function privateSave(input: string): void {",
        "    cache = input.length;",
        "}",
        "",
        "export const readPersisted = (): number => cache;",
        "",
        "export function readDerived(input: number): number {",
        "    return input * 2;",
        "}",
        "",
        "export function readSum(values: number[]): number {",
        "    let total = 0;",
        "    for (const value of values) {",
        "        total += value;",
        "    }",
        "    return total;",
        "}",
        "",
        "export function writeCache(value: number): void {",
        "    cache = value;",
        "}",
        "",
        "export function readAndMutate(input: { count: number }): number {",
        "    input.count += 1;",
        "    return input.count;",
        "}",
        "",
        "export function readDestruct(source: { count: number }): number {",
        "    ({ count: cache } = source);",
        "    return cache;",
        "}",
        "",
        "export function readArray(values: number[]): number {",
        "    [cache] = values;",
        "    return cache;",
        "}",
        "",
        "export function readForOf(values: number[]): number {",
        "    for (cache of values) {",
        "        cache += 1;",
        "    }",
        "    return cache;",
        "}",
        "",
        "export function saveOverload(value: string): void;",
        "export function saveOverload(value: number): void;",
        "",
        "export function* saveGenerator() {",
        "    yield 1;",
        "}",
        "",
        "export let saveLet = () => 1;",
        "",
        "export class Store {",
        "    saveMethod(): number {",
        "        cache += 1;",
        "        return cache;",
        "    }",
        "}",
        "",
    ].join("\n"),
};

const GREEN_FILES: Record<string, string> = {
    ".defined.json": `${JSON.stringify(
        {
            purity: {
                pureModules: ["lib/status.mts"],
                commands: [
                    { file: "lib/receipts.mts", name: "saveReceipt" },
                    { file: "lib/receipts.mts", name: "saveWithCallback" },
                    {
                        file: "lib/receipts.mts",
                        name: "saveFunctionExpression",
                    },
                    { file: "lib/receipts.mts", name: "saveImplemented" },
                    { file: "lib/receipts.mts", name: "privateSave" },
                ],
                queries: [
                    { file: "lib/receipts.mts", name: "readPersisted" },
                    { file: "lib/receipts.mts", name: "readDerived" },
                ],
            },
        },
        null,
        4,
    )}\n`,
    "lib/status.mts": [
        "export function deriveStatus(contents: string): string {",
        '    return contents.trim() === "" ? "empty" : "ok";',
        "}",
        "",
    ].join("\n"),
    "lib/caller.mts": [
        'import { readFile } from "node:fs/promises";',
        'import { deriveStatus } from "./status.mts";',
        "",
        "export async function readStatus(path: string): Promise<string> {",
        '    return deriveStatus(await readFile(path, "utf8"));',
        "}",
        "",
    ].join("\n"),
    "lib/receipts.mts": [
        "let cache = 0;",
        "",
        "export async function saveReceipt(input: string): Promise<void> {",
        "    cache = input.length;",
        "}",
        "",
        "export function saveWithCallback(): void {",
        "    [1, 2].map((value) => value * 2);",
        "}",
        "",
        "export const saveFunctionExpression = function (",
        "    input: string,",
        "): void {",
        "    cache = input.length;",
        "};",
        "",
        "export function saveImplemented(value: string): void;",
        "export function saveImplemented(value: number): void;",
        "export function saveImplemented(value: string | number): void {",
        "    cache = String(value).length;",
        "}",
        "",
        "function privateSave(input: string): void {",
        "    cache = input.length;",
        "}",
        "",
        "export const readPersisted = (): number => cache;",
        "",
        "export function readDerived(input: number): number {",
        "    return input * 2;",
        "}",
        "",
    ].join("\n"),
    "lib/unrelated.mts": ["const unused = 1;", "export const value = 2;", ""].join("\n"),
};

test(
    "purity reports every opted-in finding despite a consumer ignore, inline suppression and disabled ESLint",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: RED_FILES,
            prefix: "quality-purity-fixture-",
        });
        try {
            const before = hashTree(root);

            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(check.status, 1, `the impure fixture must fail, got:\n${check.stdout}`);
            const gate = parseGate(check.stdout);
            assert.equal(gate.results.purity, "fail");
            const errors = (gate.errors ?? []).filter((error) => error.check === "purity");

            const byFile = (file: string): GateError[] =>
                errors.filter((error) => error.file === file);

            // Runtime dependencies: every import/loader form is red.
            const imports = byFile("lib/pure/imports.mts");
            assert.equal(imports.length, 10);
            assert.ok(imports.every((error) => error.rule === "defined/pure-module"));
            const firstImport = imports.find((error) => error.line === 1);
            assert.match(
                firstImport?.message ?? "",
                /"node:fs\/promises"/u,
                "the first finding must name the built-in",
            );
            assert.match(
                firstImport?.message ?? "",
                /Move the Node built-in use to the caller/u,
                "the first finding must carry the remedy",
            );

            // Ambient effects, including globalThis, literal keys, import.meta.env
            // and the blocking Atomics timing operations. A chained member is one
            // expression and reports once, as the member itself.
            const ambient = byFile("lib/pure/ambient.mts");
            assert.equal(ambient.length, 26);
            const ambientMessages = ambient.map((error) => error.message).join(" ");
            assert.match(ambientMessages, /import\.meta\.env/u);
            assert.match(ambientMessages, /Atomics\.waitAsync/u);
            assert.match(ambientMessages, /Atomics\.notify/u);
            assert.match(ambientMessages, /globalThis\.Atomics\.wait/u);
            assert.doesNotMatch(ambientMessages, /\.bind\(\)/u);
            // Deterministic metadata, non-timing Atomics and shadowed names stay clean.
            assert.equal(byFile("lib/pure/meta-url.mts").length, 0);
            assert.equal(byFile("lib/pure/atomics-load.mts").length, 0);
            assert.equal(byFile("lib/pure/shadow.mts").length, 0);
            // Direct parameter writes only: a local accumulator is clean.
            assert.equal(byFile("lib/pure/mutate.mts").length, 5);
            // The documented limits stay green: aliases and injected effects.
            assert.equal(byFile("lib/pure/alias.mts").length, 0);
            // Type-only specifiers and a relative pure helper stay green.
            assert.equal(byFile("lib/pure/type-only.mts").length, 0);
            assert.equal(byFile("lib/pure/helper.mts").length, 0);
            assert.equal(byFile("lib/pure/wrapper.mts").length, 0);
            // A colocated test under a pure directory glob is never selected.
            assert.equal(byFile("lib/pure/colocated.test.mts").length, 0);
            // A selector with spaces is real, not a glob accident.
            assert.equal(byFile("lib/pure/view.tsx").length, 0);
            assert.equal(byFile("lib/pure/view.jsx").length, 0);
            assert.equal(byFile("lib/pure/with space.mts").length, 1);
            // Inline suppression does not silence the baked rule.
            assert.equal(byFile("lib/pure/suppressed.mts").length, 1);
            // The relative wrapper blind spot is documented, and the adapter
            // shell is not selected.
            assert.equal(byFile("lib/adapters/io.mts").length, 0);
            assert.equal(byFile("lib/not-selected/shell.mts").length, 0);

            // CQS: value-bearing returns, captured writes and parameter writes.
            const receipts = byFile("lib/receipts.mts");
            assert.equal(
                receipts.filter((error) => error.rule === "defined/cqs-command").length,
                4,
                "expression arrows, async payloads, a return after mutation and a shadowed undefined must all fail",
            );
            assert.equal(receipts.filter((error) => error.rule === "defined/cqs-query").length, 6);
            const targets = receipts.filter((error) => error.rule === "defined/cqs-targets");
            assert.equal(targets.length, 5);
            assert.ok(targets.some((error) => error.message.includes('"saveStale"')));
            assert.ok(targets.some((error) => error.message.includes("no implemented body")));

            // Read-only verify never writes to the checkout.
            assert.deepEqual([...hashTree(root)].sort(), [...before].sort());

            // Act (repair): purity is skipped in the repair pass and re-judged
            // in the authoritative verification pass.
            const complied = await run({
                cmd: gateShim(),
                args: ["--full"],
                cwd: root,
            });
            const repaired = parseGate(complied.stdout);

            // Assert
            assert.equal(repaired.results.purity, "fail");
            const repairedPurity = (repaired.errors ?? []).find(
                (error) => error.check === "purity" && error.file === "lib/pure/imports.mts",
            );
            assert.deepEqual(
                {
                    file: repairedPurity?.file,
                    rule: repairedPurity?.rule,
                },
                { file: "lib/pure/imports.mts", rule: "defined/pure-module" },
                "an unrelated repair must not erase the purity finding",
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

test(
    "a repaired consumer passes purity while an ordinary ESLint finding still fails the lint step",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: GREEN_FILES,
            prefix: "quality-purity-fixture-",
        });
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });
            // Assert
            const gate = parseGate(check.stdout);
            assert.equal(gate.results.purity, "pass");
            assert.equal(gate.results.eslint, "fail");
            const unrelatedLint = (gate.errors ?? []).find(
                (error) => error.check === "eslint" && error.file === "lib/unrelated.mts",
            );
            assert.deepEqual(
                {
                    file: unrelatedLint?.file,
                    rule: unrelatedLint?.rule,
                },
                {
                    file: "lib/unrelated.mts",
                    rule: "@typescript-eslint/no-unused-vars",
                },
                "the ordinary ESLint step must still report its own finding",
            );
            assert.equal(
                (gate.errors ?? []).some((error) => error.check === "purity"),
                false,
                "a clean opt-in consumer must produce no purity diagnostics",
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

test(
    "explain serves the purity step and rule guidance offline from the pinned image",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: { ".defined.json": "{}\n" },
            prefix: "quality-purity-fixture-",
        });
        const cases = [
            ["purity", "step"],
            ["defined/pure-module", "rule"],
            ["defined/cqs-command", "rule"],
            ["defined/adapter-surface", "rule"],
        ] as const;
        try {
            // Act
            const answers = [];
            for (const [topic] of cases) {
                const explained = await run({
                    cmd: gateShim(),
                    args: ["explain", topic],
                    cwd: root,
                });
                answers.push({
                    status: explained.status,
                    stderr: explained.stderr,
                    answer: JSON.parse(explained.stdout.trim()) as {
                        kind: string;
                        doc: string;
                        guidance: string;
                    },
                });
            }

            // Assert
            assert.deepEqual(
                answers.map(({ status, stderr }) => (status === 0 ? "ok" : stderr)),
                ["ok", "ok", "ok", "ok"],
            );
            assert.deepEqual(
                answers.map(({ answer }) => answer.kind),
                ["step", "rule", "rule", "rule"],
            );
            assert.deepEqual(
                answers.map(({ answer }) => answer.doc),
                [
                    "standards/node-purity.md",
                    "standards/node-purity.md",
                    "standards/node-purity.md",
                    "standards/node-purity.md",
                ],
            );
            assert.deepEqual(
                answers.map(({ answer }) => [
                    answer.guidance.includes("defined/pure-module"),
                    answer.guidance.includes("defined/cqs-query"),
                ]),
                [
                    [true, true],
                    [true, true],
                    [true, true],
                    [true, true],
                ],
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

const EFFECT_FILES: Record<string, string> = {
    ".defined.json": `${JSON.stringify(
        {
            purity: {
                effects: {
                    scope: ["lib/**"],
                    allow: {
                        "lib/proc.mts": ["subprocess"],
                        "lib/clock.mts": ["clock"],
                        "lib/waits.mts": ["timer"],
                        "lib/atomics-sleep.mts": ["timer"],
                        "lib/import-meta-env.mts": ["env"],
                        "lib/dead.mts": ["random"],
                    },
                },
            },
        },
        null,
        4,
    )}\n`,
    "lib/proc.mts": [
        'import { spawn } from "node:child_process";',
        'import { join } from "node:path";',
        "export function run(cmd: string) {",
        "    return spawn(join(cmd), []);",
        "}",
        "",
    ].join("\n"),
    "lib/clock.mts": ["export function now() {", "    return Date.now();", "}", ""].join("\n"),
    "lib/reads-fs.mts": [
        'import { readFile } from "node:fs/promises";',
        "export const read = readFile;",
        "",
    ].join("\n"),
    "lib/waits.mts": [
        'import { setTimeout as sleep } from "node:timers/promises";',
        "export const wait = (ms: number): Promise<void> => sleep(ms);",
        "",
    ].join("\n"),
    "lib/atomics-sleep.mts": [
        "export function sleep(ms: number) {",
        "    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
        "}",
        "export function sleepAsync(ms: number) {",
        "    return Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
        "}",
        "export function wake(view: Int32Array) {",
        "    return Atomics.notify(view, 0);",
        "}",
        "export function globalSleep(ms: number) {",
        "    globalThis.Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
        "}",
        "",
    ].join("\n"),
    "lib/atomics-load.mts": [
        "export function read(view: Int32Array) {",
        "    return Atomics.load(view, 0);",
        "}",
        "export function globalRead(view: Int32Array) {",
        "    return globalThis.Atomics.load(view, 0);",
        "}",
        "",
    ].join("\n"),
    "lib/import-meta-env.mts": [
        "export function mode() {",
        "    return import.meta.env.MODE;",
        "}",
        "",
    ].join("\n"),
    "lib/reads-import-meta-env.mts": [
        "export function mode() {",
        "    return import.meta.env.MODE;",
        "}",
        "",
    ].join("\n"),
    "lib/import-meta-url.mts": [
        "export function url() {",
        "    return import.meta.url;",
        "}",
        "",
    ].join("\n"),
    "lib/imports-timer.mts": [
        'import { setTimeout as sleep } from "node:timers/promises";',
        "export const wait = (ms: number): Promise<void> => sleep(ms);",
        "",
    ].join("\n"),
    "lib/reads-clock.mts": [
        "export function stamp(): number {",
        "    return performance.now();",
        "}",
        "",
    ].join("\n"),
    "lib/reads-random.mts": [
        "export function id(): string {",
        "    return crypto.randomUUID();",
        "}",
        "",
    ].join("\n"),
    "lib/computed.mts": [
        "export function readEnv(name: string): string | undefined {",
        "    return process.env[name];",
        "}",
        "export function logAt(level: string, message: string): void {",
        "    console[level](message);",
        "}",
        "",
    ].join("\n"),
    "lib/reads-env.mts": ["export function home() {", "    return process.env.HOME;", "}", ""].join(
        "\n",
    ),
    "lib/dead.mts": ["export const nothing = 1;", ""].join("\n"),
    "lib/loader.mts": [
        'const dynamic = import("node:fs");',
        "export const keep = dynamic;",
        "",
    ].join("\n"),

    "scripts/shell.mts": [
        'import { readFile } from "node:fs/promises";',
        "export const read = readFile;",
        "",
    ].join("\n"),
    "lib/clock.test.mts": [
        'import { readFile } from "node:fs/promises";',
        "export const read = readFile;",
        "",
    ].join("\n"),
};

test(
    "the effect frontier reports undeclared effects, dead declarations and exempts tests and the shell",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: EFFECT_FILES,
            prefix: "quality-purity-fixture-",
        });
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(check.status, 1, `must fail, got:\n${check.stdout}`);
            const gate = parseGate(check.stdout);
            assert.equal(gate.results.purity, "fail");
            const errors = (gate.errors ?? []).filter((error) => error.check === "purity");
            const byFile = (file: string): GateError[] =>
                errors.filter((error) => error.file === file);

            // A declared participant keeps its effect, and a deterministic
            // built-in needs no declaration.
            assert.deepEqual(byFile("lib/proc.mts"), []);
            assert.deepEqual(byFile("lib/clock.mts"), []);
            assert.deepEqual(byFile("lib/waits.mts"), []);
            assert.deepEqual(byFile("lib/atomics-sleep.mts"), []);
            assert.deepEqual(byFile("lib/atomics-load.mts"), []);
            assert.deepEqual(byFile("lib/import-meta-env.mts"), []);
            assert.deepEqual(byFile("lib/import-meta-url.mts"), []);
            const importMetaEnv = byFile("lib/reads-import-meta-env.mts");
            assert.equal(importMetaEnv.length, 1);
            assert.match(importMetaEnv[0]?.message ?? "", /"env"/u);

            // An imported effect built-in is the same capability as the global:
            // an undeclared one reports, so a declaration is never dead policy.
            const timer = byFile("lib/imports-timer.mts");
            assert.equal(timer.length, 1);
            assert.match(timer[0]?.message ?? "", /"timer"/u);
            const clock = byFile("lib/reads-clock.mts");
            assert.equal(clock.length, 1);
            assert.match(clock[0]?.message ?? "", /"clock"/u);
            const random = byFile("lib/reads-random.mts");
            assert.equal(random.length, 1);
            assert.match(random[0]?.message ?? "", /"random"/u);

            // A computed key stops static member resolution, so the root's
            // capability is reported rather than nothing — exactly once.
            const computed = byFile("lib/computed.mts");
            assert.equal(computed.length, 2, "each computed ambient read reports once");
            assert.match(computed.map((error) => error.message).join(" "), /"env"/u);
            assert.match(computed.map((error) => error.message).join(" "), /"console"/u);

            // An undeclared effect is reported once, naming the config key.
            const fs = byFile("lib/reads-fs.mts");
            assert.equal(fs.length, 1);
            assert.equal(fs[0]?.rule, "defined/effect-adapter");
            assert.match(fs[0]?.message ?? "", /"fs"/u);
            assert.match(fs[0]?.message ?? "", /purity\.effects\.allow\["lib\/reads-fs\.mts"\]/u);

            const env = byFile("lib/reads-env.mts");
            assert.equal(env.length, 1, "process.env reports once, not twice");
            assert.match(env[0]?.message ?? "", /"env"/u);

            // A dynamic loader is never allowed, declared effect or not.
            const loader = byFile("lib/loader.mts");
            assert.equal(loader.length, 1);
            assert.match(loader[0]?.message ?? "", /dynamic import\(\)/u);

            // A declaration the file never exercises is dead policy.
            const dead = byFile("lib/dead.mts");
            assert.equal(dead.length, 1);
            assert.match(dead[0]?.message ?? "", /never uses it/u);

            // Outside the frontier nothing is judged; a test inside it is exempt.
            assert.deepEqual(byFile("scripts/shell.mts"), []);
            assert.deepEqual(byFile("lib/clock.test.mts"), []);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

const BOUNDARY_FILES: Record<string, string> = {
    ".defined.json": `${JSON.stringify(
        {
            purity: {
                boundaries: [{ from: ["lib/core/**"], deny: ["lib/infra/**"] }],
            },
        },
        null,
        4,
    )}\n`,
    "lib/core/use.mts": [
        'import { read } from "../infra/store.mts";',
        "export const value = read;",
        "",
    ].join("\n"),
    "lib/core/typed.mts": [
        'import type { Store } from "../infra/store.mts";',
        "export type S = Store;",
        "",
    ].join("\n"),
    "lib/core/dynamic.mts": [
        'const loaded = import("../infra/store.mts");',
        "export const keep = loaded;",
        "",
    ].join("\n"),
    "lib/core/emitted.mts": [
        'import { read } from "../infra/store.mjs";',
        "export const value = read;",
        "",
    ].join("\n"),
    "lib/core/directory.mts": [
        'import { read } from "../infra";',
        "export const value = read;",
        "",
    ].join("\n"),
    "lib/core/up.mts": ['import { value } from "..";', "export const keep = value;", ""].join("\n"),
    "lib/core/equals.cts": [
        'import store = require("../infra/store.cts");',
        "export const value = store.read;",
        "",
    ].join("\n"),
    "lib/core/clean.mts": [
        'import { helper } from "./helper.mts";',
        "export const value = helper();",
        "",
    ].join("\n"),
    "lib/core/helper.mts": [
        "/** A local helper. */",
        "export function helper() {",
        "    return 1;",
        "}",
        "",
    ].join("\n"),
    "lib/infra/store.mts": [
        "/** A store read. */",
        "export function read() {",
        "    return 1;",
        "}",
        "",
    ].join("\n"),
    "lib/infra/store.cts": ["export function read(): number {", "    return 1;", "}", ""].join(
        "\n",
    ),
    "lib/infra/index.mts": ['export { read } from "./store.mts";', ""].join("\n"),
    "lib/index.mts": ["export const value = 1;", ""].join("\n"),
};

test(
    "import boundaries flag a forbidden direction and let types and siblings through",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: BOUNDARY_FILES,
            prefix: "quality-purity-fixture-",
        });
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(check.status, 1, `must fail, got:\n${check.stdout}`);
            const gate = parseGate(check.stdout);
            const errors = (gate.errors ?? []).filter((error) => error.check === "purity");
            const byFile = (file: string): GateError[] =>
                errors.filter((error) => error.file === file);

            const breach = byFile("lib/core/use.mts");
            assert.equal(breach.length, 1);
            assert.equal(breach[0]?.rule, "defined/import-boundary");
            assert.match(breach[0]?.message ?? "", /lib\/infra\/store\.mts/u);

            // A literal dynamic import is a dependency edge too.
            assert.equal(byFile("lib/core/dynamic.mts").length, 1);
            // The compiled spelling names the same source module.
            const emitted = byFile("lib/core/emitted.mts");
            assert.equal(emitted.length, 1);
            assert.match(emitted[0]?.message ?? "", /lib\/infra\/store\.mts/u);
            // A directory import reaches a denied file through its index.
            const directory = byFile("lib/core/directory.mts");
            assert.equal(directory.length, 1);
            assert.match(directory[0]?.message ?? "", /directory "lib\/infra"/u);
            // A directory that merely contains a denied one is not a breach:
            // importing it resolves its own index, which the rule allows.
            assert.deepEqual(byFile("lib/core/up.mts"), []);
            // A runtime import-equals loader is a dependency edge as well.
            const equals = byFile("lib/core/equals.cts");
            assert.equal(equals.length, 1);
            assert.match(equals[0]?.message ?? "", /lib\/infra\/store\.cts/u);
            // Erased types and a sibling import cross freely.
            assert.deepEqual(byFile("lib/core/typed.mts"), []);
            assert.deepEqual(byFile("lib/core/clean.mts"), []);
            assert.deepEqual(byFile("lib/infra/store.mts"), []);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

const ALLOW_BOUNDARY_FILES: Record<string, string> = {
    ".defined.json": `${JSON.stringify(
        {
            purity: {
                boundaries: [{ from: ["lib/core/**"], allow: ["lib/core/**"] }],
            },
        },
        null,
        4,
    )}\n`,
    "lib/core/use.mts": [
        'import { read } from "../infra/store.mts";',
        "export const value = read;",
        "",
    ].join("\n"),
    "lib/core/clean.mts": [
        'import { helper } from "./helper.mts";',
        "export const value = helper();",
        "",
    ].join("\n"),
    "lib/core/helper.mts": [
        "/** A local helper. */",
        "export function helper() {",
        "    return 1;",
        "}",
        "",
    ].join("\n"),
    "lib/infra/store.mts": [
        "/** A store read. */",
        "export function read() {",
        "    return 1;",
        "}",
        "",
    ].join("\n"),
};

test(
    "an allow boundary flags an import outside the set and passes once repaired",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: ALLOW_BOUNDARY_FILES,
            prefix: "quality-purity-allow-fixture-",
        });
        try {
            // Act
            const red = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(red.status, 1, `must fail, got:\n${red.stdout}`);
            const breaches = (parseGate(red.stdout).errors ?? []).filter(
                (error) => error.rule === "defined/import-boundary",
            );
            assert.equal(breaches.length, 1);
            assert.equal(breaches[0]?.file, "lib/core/use.mts");
            assert.match(breaches[0]?.message ?? "", /lib\/infra\/store\.mts/u);

            // Act
            writeFileSync(
                join(root, "lib/core/use.mts"),
                [
                    'import { helper } from "./helper.mts";',
                    "export const value = helper();",
                    "",
                ].join("\n"),
            );
            const green = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(green.status, 0, `must pass, got:\n${green.stdout}`);
            assert.deepEqual(
                (parseGate(green.stdout).errors ?? []).filter(
                    (error) => error.rule === "defined/import-boundary",
                ),
                [],
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

const ADAPTER_FILES: Record<string, string> = {
    ".defined.json": `${JSON.stringify(
        {
            purity: {
                effects: {
                    scope: ["lib/**"],
                    allow: {
                        "lib/io.mts": ["fs"],
                        "lib/forward-local.mts": ["fs"],
                        "lib/delegate.mts": ["fs"],
                        "lib/mounts.mts": ["fs"],
                        "lib/private.mts": ["fs"],
                        "lib/undeclared.mts": ["env"],
                    },
                },
            },
        },
        null,
        4,
    )}\n`,
    "lib/pure.mts": [
        "/** A pure module inside the frontier. */",
        "export function label(): string {",
        '    return "pure";',
        "}",
        "",
    ].join("\n"),
    "lib/io.mts": [
        'import { readFile } from "node:fs/promises";',
        "",
        "/** The shape a caller may pass. */",
        "export interface Options {",
        "    path: string;",
        "}",
        "",
        "/** Reads a file as UTF-8 text. */",
        "export async function read(path: string) {",
        '    return readFile(path, "utf8");',
        "}",
        "",
        "/** The file's base name. */",
        "export function baseName(path: string) {",
        '    return path.split("/").pop();',
        "}",
        "",
        "/** The deliberate test seam. */",
        "// Why use adapter-surface here: the fixture pins the honest escape",
        "export function seam(): number {",
        "    return 1;",
        "}",
        "",
        "export const VERSION = 1;",
        "",
    ].join("\n"),
    "lib/forward-local.mts": [
        'import { readFile } from "node:fs/promises";',
        "",
        "function load() {",
        "    return readFile;",
        "}",
        "",
        "/** Forwards to the effectful local. */",
        "export function forward() {",
        "    return load();",
        "}",
        "",
    ].join("\n"),
    "lib/mounts.mts": [
        'import { existsSync } from "node:fs";',
        "",
        "function mountEntryProblems(mount: string): string[] {",
        '    return existsSync(mount) ? [] : ["missing"];',
        "}",
        "",
        "/** Reports each mount that does not exist. */",
        "export function mountProblems(mounts: string[]): string[] {",
        "    return mounts.flatMap(mountEntryProblems);",
        "}",
        "",
        "/** References the effectful local without calling or passing it. */",
        "export function handler() {",
        "    return mountEntryProblems;",
        "}",
        "",
        "/** A pure export, proving this file is analysed at all. */",
        "export function label(): string {",
        '    return "mounts";',
        "}",
        "",
        "/** A parameter hides the local name; nothing here reaches fs. */",
        "export function describe(mountEntryProblems: string): string {",
        "    return String(mountEntryProblems);",
        "}",
        "",
        "/** An array-and-rest pattern binds the shadowing name too. */",
        "export function summarise([...mountEntryProblems]: string[]): string {",
        "    return String(mountEntryProblems);",
        "}",
        "",
        "/** An object pattern with a default binds the shadowing name too. */",
        "export function describeEntry({",
        '    mountEntryProblems = "none",',
        "}: { mountEntryProblems?: string } = {}): string {",
        "    return String(mountEntryProblems);",
        "}",
        "",
    ].join("\n"),
    "lib/delegate.mts": [
        'import { readFile } from "node:fs/promises";',
        'import { read, type Options } from "./io.mts";',
        "",
        "/** Forwards to the other declared adapter. */",
        "export async function load(path: string) {",
        "    return read(path);",
        "}",
        "",
        "/** Exercises the declared fs capability directly. */",
        "export async function bytes(path: string) {",
        "    return readFile(path);",
        "}",
        "",
        "/** A pure helper inside the adapter. */",
        "export function label() {",
        '    return "delegate";',
        "}",
        "",
        "/** Merely names the other adapter's type in its signature. */",
        "export function describe(options: Options) {",
        "    return options.path;",
        "}",
        "",
    ].join("\n"),
    "lib/private.mts": [
        'import { existsSync } from "node:fs";',
        "",
        "/** A private pure helper: behaviour hiding behind an adapter. */",
        "function dangle(): number {",
        "    return 1;",
        "}",
        "",
        "/** A private pure arrow: the const-bound spelling is judged too. */",
        "const arrowed = (): number => 2;",
        "",
        "/** Reaches fs directly, so it is wiring. */",
        "function probe(): boolean {",
        '    return existsSync("/");',
        "}",
        "",
        "/** Reaches fs through the local it calls. */",
        "function viaProbe(): boolean {",
        "    return probe();",
        "}",
        "",
        "/** Reaches fs through a local handed to a call by reference. */",
        "function entryProblems(mount: string): string[] {",
        '    return existsSync(mount) ? [] : ["missing"];',
        "}",
        "",
        "function allEntryProblems(mounts: string[]): string[][] {",
        "    return mounts.map(entryProblems);",
        "}",
        "",
        "/** A nested closure is not a top-level declaration. */",
        "export function mounted(mount: string): boolean {",
        "    const check = (): number => 1;",
        "    return check() === 1 && existsSync(mount);",
        "}",
        "",
        "/** Overload signatures carry no body, so only the implementation is judged. */",
        "function readIt(path: string): string;",
        "function readIt(path: number): string;",
        "function readIt(path: string | number): string {",
        "    return String(existsSync(String(path)));",
        "}",
        "",
        "/** A noted private pure helper is a declared seam. */",
        "// Why use adapter-surface here: the fixture pins the honest escape",
        "function seam(): number {",
        "    return 3;",
        "}",
        "",
        "/** Exported by name: judged as an export, not a private helper. */",
        "function forwarded(): number {",
        "    return 4;",
        "}",
        "",
        "export { forwarded };",
        "",
        "/** A nested closure rebinds the name; the export keeps its binding. */",
        "function shadowed(): number {",
        "    return 5;",
        "}",
        "",
        "export function useShadowed(): boolean {",
        "    const shadowed = (): number => 6;",
        "    return existsSync(String(shadowed()));",
        "}",
        "",
        "export { shadowed };",
        "",
        "/** A default export names its binding, so it is judged as an export. */",
        "function named(): number {",
        "    return 7;",
        "}",
        "",
        "export default named;",
        "",
        "export const VERSION = 3;",
        "",
        "export interface Options {",
        "    readonly path: string;",
        "}",
        "",
    ].join("\n"),
    "lib/undeclared.mts": [
        'import { readFile } from "node:fs/promises";',
        "",
        "/** Reads through an effect this file never declared. */",
        "export async function read(path: string) {",
        '    return readFile(path, "utf8");',
        "}",
        "",
        "/** Reads the declared environment capability. */",
        "export function home() {",
        "    return process.env.HOME;",
        "}",
        "",
    ].join("\n"),
};

test(
    "the adapter surface reports pure exports and private helpers and lets declared, forwarded and noted wiring through",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeGitRepo({
            files: ADAPTER_FILES,
            prefix: "quality-purity-fixture-",
        });
        try {
            // Act
            const check = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full"],
                cwd: root,
            });

            // Assert
            assert.equal(check.status, 1, `must fail, got:\n${check.stdout}`);
            const gate = parseGate(check.stdout);
            assert.equal(
                gate.results.purity,
                "fail",
                `purity must report findings, got:\n${check.stdout}`,
            );
            const errors = (gate.errors ?? []).filter((error) => error.check === "purity");
            const byFile = (file: string): GateError[] =>
                errors.filter((error) => error.file === file);

            // A pure export inside an adapter is the finding, and it names the
            // move-or-note remedy.
            const surface = errors.filter((error) => error.rule === "defined/adapter-surface");
            assert.deepEqual(surface.map((error) => `${error.file}:${error.message}`).sort(), [
                'lib/delegate.mts:export "describe" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/delegate.mts:export "label" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/io.mts:export "baseName" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/mounts.mts:export "describe" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/mounts.mts:export "describeEntry" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/mounts.mts:export "handler" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/mounts.mts:export "label" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/mounts.mts:export "summarise" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/private.mts:export "forwarded" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/private.mts:export "named" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/private.mts:export "shadowed" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/private.mts:private function "arrowed" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
                'lib/private.mts:private function "dangle" reaches none of the effects declared for this adapter (fs): move a pure helper into its own module, or record "Why use adapter-surface here:" above it',
            ]);

            // A private function declaration and a private const arrow are
            // judged alike; an export keeps its own binding and label however a
            // nested closure rebinds the name. Everything else in the file is
            // silent: a nested closure inside an effectful export, an effect
            // reached through a direct call or through a local handed to a
            // call, an overload signature, a noted seam, a constant and a type.
            assert.deepEqual(
                byFile("lib/private.mts")
                    .map((error) => [error.rule, error.line])
                    .sort((left, right) => Number(left[1]) - Number(right[1])),
                [
                    ["defined/adapter-surface", 4],
                    ["defined/adapter-surface", 9],
                    ["defined/adapter-surface", 50],
                    ["defined/adapter-surface", 57],
                    ["defined/adapter-surface", 69],
                ],
            );

            // Reaching the declared effect, one-hop local forwarding, a call
            // into another declared adapter, and a noted seam all stand.
            assert.deepEqual(
                byFile("lib/io.mts").map((error) => error.rule),
                ["defined/adapter-surface"],
            );
            assert.deepEqual(byFile("lib/forward-local.mts"), []);
            // A local passed as a call argument is followed, so the export
            // reaches the declared effect; the file itself is analysed, since
            // its other two exports are reported above.
            assert.deepEqual(
                byFile("lib/mounts.mts").filter((error) =>
                    error.message.includes('"mountProblems"'),
                ),
                [],
            );
            assert.deepEqual(
                byFile("lib/delegate.mts").map((error) => error.rule),
                ["defined/adapter-surface", "defined/adapter-surface"],
            );

            // The surface follows reach, not declaration: an undeclared effect
            // is the frontier rule's finding, reported once, never twice.
            const undeclared = byFile("lib/undeclared.mts");
            assert.equal(undeclared.length, 1);
            assert.equal(undeclared[0]?.rule, "defined/effect-adapter");
            assert.match(undeclared[0]?.message ?? "", /"fs"/u);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);
