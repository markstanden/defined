// Tests for core/import-graph.mts: relative-import cycles over source text.
// Run: node --test runtime/core/import-graph.test.mts

import assert from "node:assert/strict";
import { posix } from "node:path";
import { test } from "node:test";

import { boundaryTargets } from "../config/purity-rules.mjs";
import {
    findImportCycles,
    findLayerViolations,
    findPureModuleViolations,
    type ImportResolution,
} from "./import-graph.mts";

const RESOLUTION: ImportResolution = {
    boundaryTargets,
    extname: (path) => posix.extname(path),
};

/** Build the module list from path → source. */
function modules(
    sources: Record<string, string>,
): Array<{ file: string; text: string }> {
    return Object.entries(sources).map(([file, text]) => ({ file, text }));
}

test("reports a two-file cycle at the import that closes it", () => {
    // Arrange
    const files = modules({
        "lib/a.mts": 'import { b } from "./b.mts";\nexport const a = b;\n',
        "lib/b.mts": 'import { a } from "./a.mts";\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, [
        {
            file: "lib/a.mts",
            line: 1,
            path: ["lib/a.mts", "lib/b.mts", "lib/a.mts"],
            noted: false,
        },
    ]);
});

test("reports a three-file cycle once", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./c.mts";\n',
        "c.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0]?.path.length, 4);
});

test("reports a self-import as a cycle", () => {
    // Arrange
    const files = modules({ "a.mts": 'import "./a.mts";\n' });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: ["a.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles[0]?.path, ["a.mts", "a.mts"]);
});

test("reports nothing for a DAG", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./c.mts";\n',
        "c.mts": "export const c = 1;\n",
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("ignores a type-only import as an edge", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import type { B } from "./b.mts";\nexport type A = B;\n',
        "b.mts": 'import { a } from "./a.mts";\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("ignores a bare or built-in specifier", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import fs from "node:fs";\nimport x from "pkg";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: ["a.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("resolves a directory import through its index", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./dir";\n',
        "dir/index.mts": 'import "../a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
    assert.match(cycles[0]?.path.join(" ") ?? "", /dir\/index\.mts/u);
});

test("does not resolve a directory with no index", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./dir";\n',
        "dir/other.mts": 'import "../a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("does not resolve an extension-less file import", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./b";\n',
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("keeps a cycle closed only through judged files", () => {
    // Arrange — b.test.mts is inventory, never a judged node.
    const files = modules({
        "a.mts": 'import "./b.test.mts";\n',
    });
    const inventory = ["a.mts", "b.test.mts"];

    // Act
    const cycles = findImportCycles({
        files,
        inventory,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("resolves the compiled spelling to its source module", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./b.mjs";\n',
        "b.mts": 'import "./a.mjs";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
});

test("treats a literal dynamic import and require as edges", () => {
    // Arrange
    const files = modules({
        "a.mts": 'const b = import("./b.mts");\nexport const a = b;\n',
        "b.mts": 'const a = require("./a.mts");\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
});

test("treats a runtime import-equals require as an edge", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import b = require("./b.mts");\nexport const a = b;\n',
        "b.mts": 'import { a } from "./a.mts";\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
});

test("ignores an import-equals whose module specifier is not a literal", () => {
    // Arrange — a no-substitution template literal has `.text` but is not a
    // StringLiteral, so dropping the guard would form a cycle.
    const files = modules({
        "a.mts": "import b = require(`./b.mts`);\nexport const a = b;\n",
        "b.mts": 'import { a } from "./a.mts";\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("marks a cycle whose closing import carries the why-note", () => {
    // Arrange
    const files = modules({
        "a.mts": [
            "// Why use import-cycle here: the pair is one state machine.",
            'import "./b.mts";',
            "",
        ].join("\n"),
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles[0]?.noted, true);
});

test("parses JS, JSX and TSX source modules", () => {
    // Arrange
    const files = modules({
        "a.mjs": 'import "./b.mjs";\n',
        "b.mjs": 'import "./a.mjs";\n',
        "c.jsx": 'import "./d.jsx";\n',
        "d.jsx": 'import "./c.jsx";\n',
        "e.tsx": 'import "./f.tsx";\n',
        "f.tsx": 'import "./e.tsx";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 3);
});

test("counts default, namespace and mixed type/value bindings", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import b from "./b.mts";\nexport const a = b;\n',
        "b.mts": 'import * as a from "./a.mts";\nexport const b = a;\n',
        "c.mts":
            'import { type T, d } from "./d.mts";\nexport type C = T;\nexport const c = d;\n',
        "d.mts": 'import { c } from "./c.mts";\nexport const d = c;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 2);
});

test("counts runtime re-exports and ignores erased ones", () => {
    // Arrange
    const files = modules({
        "a.mts": 'export { b } from "./b.mts";\n',
        "b.mts": 'export * from "./a.mts";\n',
        "c.mts": 'export type { D } from "./d.mts";\n',
        "d.mts": 'import { c } from "./c.mts";\nexport const value = c;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
    assert.match(cycles[0]?.path.join(" ") ?? "", /a\.mts/u);
});

test("counts a namespace re-export as a runtime edge", () => {
    // Arrange
    const files = modules({
        "a.mts": 'export * as b from "./b.mts";\n',
        "b.mts": 'import { a } from "./a.mts";\nexport const b = a;\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
});

test("ignores a computed or non-loader call", () => {
    // Arrange
    const files = modules({
        "a.mts": [
            'const p = "./b.mts";',
            "const one = import(p);",
            "const two = require(p);",
            'load("./b.mts");',
            'const three = import("./b.mts", {});',
            "",
        ].join("\n"),
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("ignores a namespace alias and a type-only import-equals", () => {
    // Arrange
    const files = modules({
        "a.mts": [
            "import x = Foo.Bar;",
            'import type y = require("./b.mts");',
            "export const value = x;",
            "",
        ].join("\n"),
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("ignores an export declaration without a module", () => {
    // Arrange
    const files = modules({
        "a.mts": "const value = 1;\nexport { value };\n",
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: ["a.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, []);
});

test("reports a cycle whose shortest path skips an outside target", () => {
    // Arrange — outside is judged but not in the cycle's component.
    const files = modules({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./outside.mts";\nimport "./c.mts";\n',
        "c.mts": 'import "./a.mts";\n',
        "outside.mts": "export const outside = 1;\n",
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, [
        {
            file: "a.mts",
            line: 1,
            path: ["a.mts", "b.mts", "c.mts", "a.mts"],
            noted: false,
        },
    ]);
});

test("reports a cycle whose shortest path skips a seen node", () => {
    // Arrange — x reaches c too, so overwriting c's predecessor from x would
    // change the reported path if BFS did not skip a node it already saw.
    const files = modules({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./x.mts";\nimport "./c.mts";\n',
        "x.mts": 'import "./c.mts";\n',
        "c.mts": 'import "./a.mts";\n',
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(cycles, [
        {
            file: "a.mts",
            line: 1,
            path: ["a.mts", "b.mts", "c.mts", "a.mts"],
            noted: false,
        },
    ]);
});

test("reports the cycle when other judged files stay outside it", () => {
    // Arrange
    const files = modules({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./a.mts";\n',
        "c.mts": "export const c = 1;\n",
    });

    // Act
    const cycles = findImportCycles({
        files,
        inventory: files.map((file) => file.file),
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(cycles.length, 1);
});

test("reports an import from a lower rank to a higher rank", () => {
    // Arrange
    const files = modules({
        "lib/core.mts":
            'import { app } from "./app.mts";\nexport const core = app;\n',
        "lib/app.mts": "export const app = 1;\n",
    });
    const layers = [
        { rank: 0, files: ["lib/core.mts"] },
        { rank: 1, files: ["lib/app.mts"] },
    ];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, [
        {
            file: "lib/core.mts",
            line: 1,
            to: "lib/app.mts",
            fromRank: 0,
            toRank: 1,
            noted: false,
        },
    ]);
});

test("allows an import from a higher rank to a lower rank", () => {
    // Arrange
    const files = modules({
        "lib/app.mts":
            'import { core } from "./core.mts";\nexport const app = core;\n',
        "lib/core.mts": "export const core = 1;\n",
    });
    const layers = [
        { rank: 0, files: ["lib/core.mts"] },
        { rank: 1, files: ["lib/app.mts"] },
    ];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("allows an import within one rank", () => {
    // Arrange
    const files = modules({
        "lib/a.mts": 'import { b } from "./b.mts";\nexport const a = b;\n',
        "lib/b.mts": "export const b = 1;\n",
    });
    const layers = [{ rank: 0, files: ["lib/a.mts", "lib/b.mts"] }];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("ignores an import whose target carries no rank", () => {
    // Arrange
    const files = modules({
        "lib/core.mts":
            'import { loose } from "./loose.mts";\nexport const core = loose;\n',
        "lib/loose.mts": "export const loose = 1;\n",
    });
    const layers = [{ rank: 0, files: ["lib/core.mts"] }];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("marks a rank inversion whose import carries the why-note", () => {
    // Arrange
    const files = modules({
        "lib/core.mts": [
            "// Why use layer-direction here: the catalogue is a static table.",
            'import { app } from "./app.mts";',
            "export const core = app;",
            "",
        ].join("\n"),
        "lib/app.mts": "export const app = 1;\n",
    });
    const layers = [
        { rank: 0, files: ["lib/core.mts"] },
        { rank: 1, files: ["lib/app.mts"] },
    ];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.equal(violations[0]?.noted, true);
});

test("ignores a type-only import across ranks", () => {
    // Arrange
    const files = modules({
        "lib/core.mts":
            'import type { App } from "./app.mts";\nexport type Core = App;\n',
        "lib/app.mts": "export type App = { id: string };\n",
    });
    const layers = [
        { rank: 0, files: ["lib/core.mts"] },
        { rank: 1, files: ["lib/app.mts"] },
    ];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("reports every inversion in source order", () => {
    // Arrange
    const files = modules({
        "lib/core.mts": [
            'import { one } from "./one.mts";',
            'import { two } from "./two.mts";',
            "export const core = one + two;",
            "",
        ].join("\n"),
        "lib/one.mts": "export const one = 1;\n",
        "lib/two.mts": "export const two = 2;\n",
    });
    const layers = [
        { rank: 0, files: ["lib/core.mts"] },
        { rank: 1, files: ["lib/one.mts", "lib/two.mts"] },
    ];

    // Act
    const violations = findLayerViolations({
        files,
        inventory: files.map((file) => file.file),
        layers,
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(
        violations.map((violation) => violation.line),
        [1, 2],
    );
});

test("reports a pure module that reaches an adapter through a pure helper", () => {
    // Arrange
    const files = modules({
        "lib/pure.mts":
            'import { mid } from "./mid.mts";\nexport const pure = mid;\n',
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/adapter.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, [
        {
            file: "lib/pure.mts",
            line: 1,
            adapter: "lib/adapter.mts",
            path: ["lib/pure.mts", "lib/mid.mts", "lib/adapter.mts"],
        },
    ]);
});

test("reports a direct pure module to adapter import", () => {
    // Arrange
    const files = modules({
        "lib/pure.mts":
            'import { read } from "./adapter.mts";\nexport const pure = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/adapter.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, [
        {
            file: "lib/pure.mts",
            line: 1,
            adapter: "lib/adapter.mts",
            path: ["lib/pure.mts", "lib/adapter.mts"],
        },
    ]);
});

test("keeps a type-only import out of the chain", () => {
    // Arrange
    const files = modules({
        "lib/pure.mts":
            'import type { Mid } from "./mid.mts";\nexport type Pure = Mid;\n',
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/adapter.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("ignores an adapter reached only by a file outside pureModules", () => {
    // Arrange — the orchestrator imports the adapter; the pure module is clean.
    const files = modules({
        "lib/pure.mts": "export const pure = 1;\n",
        "lib/orchestrator.mts":
            'import { read } from "./adapter.mts";\nexport const run = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/adapter.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, []);
});

test("reports the shortest chain and its import line", () => {
    // Arrange — the direct import is the second statement.
    const files = modules({
        "lib/pure.mts": [
            'import { mid } from "./mid.mts";',
            'import { read } from "./adapter.mts";',
            "export const pure = mid + read;",
            "",
        ].join("\n"),
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/adapter.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(violations, [
        {
            file: "lib/pure.mts",
            line: 2,
            adapter: "lib/adapter.mts",
            path: ["lib/pure.mts", "lib/adapter.mts"],
        },
    ]);
});

test("reports every reachable adapter in import order", () => {
    // Arrange
    const files = modules({
        "lib/pure.mts": [
            'import { clock } from "./clock.mts";',
            'import { disk } from "./disk.mts";',
            "export const pure = clock + disk;",
            "",
        ].join("\n"),
        "lib/clock.mts": "export const clock = 1;\n",
        "lib/disk.mts": "export const disk = 2;\n",
    });

    // Act
    const violations = findPureModuleViolations({
        files,
        inventory: files.map((file) => file.file),
        pureModules: ["lib/pure.mts"],
        adapters: ["lib/disk.mts", "lib/clock.mts"],
        resolution: RESOLUTION,
    });

    // Assert
    assert.deepEqual(
        violations.map((violation) => violation.adapter),
        ["lib/clock.mts", "lib/disk.mts"],
    );
});
