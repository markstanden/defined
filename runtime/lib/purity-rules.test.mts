// Tests for config/purity-rules.mjs: AST classification helpers.
// Run: node --test runtime/lib/purity-rules.test.mts
//
// The binding-aware visitors need a real parser, so their red/green semantics
// are exercised by the baked-rule fixture (runtime/purity-fixture.test.mts);
// these tests pin the pure node-shape helpers the rules depend on.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    ambientEffect,
    boundaryTargets,
    builtinEffect,
    effectAdapterRule,
    importBoundaryRule,
    isBuiltinSpecifier,
    isImportMetaEnv,
    isTypeOnlyExportAll,
    isTypeOnlyExportNamed,
    isTypeOnlyImport,
    isUndefinedIdentifier,
    isVoidExpression,
    hasDynamicImportNote,
    memberPath,
    rootIdentifier,
    staticMemberKey,
} from "../config/purity-rules.mjs";

function identifier(name: string): Record<string, unknown> {
    return { type: "Identifier", name };
}

function literal(value: unknown): Record<string, unknown> {
    return { type: "Literal", value };
}

function member(
    object: Record<string, unknown>,
    property: Record<string, unknown>,
    computed = false,
): Record<string, unknown> {
    return { type: "MemberExpression", object, property, computed };
}

test("hasDynamicImportNote recognises only the deliberate loader note", () => {
    // Arrange
    const comments = [
        { value: " Why use dynamic-import here: loads the consumer build" },
        { value: " Why use adapter-surface here: different seam" },
        { value: " plain comment" },
    ];

    // Act & Assert
    assert.deepEqual(
        comments.map((comment) => hasDynamicImportNote([comment])),
        [true, false, false],
    );
});

test("hasDynamicImportNote treats a comment without text as no note", () => {
    // Act & Assert
    assert.equal(hasDynamicImportNote([{}]), false);
});

test("isBuiltinSpecifier covers bare names, subpaths and the node: namespace", () => {
    // Arrange
    const specifiers = [
        "fs",
        "fs/promises",
        "node:fs/promises",
        "node:path",
        "node:not-a-real-builtin",
        "./fs",
        "lodash",
    ];

    // Act
    const actual = specifiers.map((specifier) => isBuiltinSpecifier(specifier));

    // Assert
    assert.deepEqual(actual, [true, true, true, true, true, false, false]);
});

test("isTypeOnlyImport accepts erased declarations and rejects mixed or bare imports", () => {
    // Arrange
    const declarations = [
        { importKind: "type", specifiers: [{ importKind: "value" }] },
        {
            importKind: "value",
            specifiers: [{ importKind: "type" }, { importKind: "type" }],
        },
        {
            importKind: "value",
            specifiers: [{ importKind: "type" }, { importKind: "value" }],
        },
        { importKind: "value", specifiers: [] },
    ];

    // Act
    const actual = declarations.map((node) => isTypeOnlyImport(node as never));

    // Assert
    assert.deepEqual(actual, [true, true, false, false]);
});

test("isTypeOnlyExportNamed accepts erased exports and rejects empty or mixed export-from", () => {
    // Arrange
    const declarations = [
        { exportKind: "type", specifiers: [] },
        { exportKind: "value", specifiers: [{ exportKind: "type" }] },
        {
            exportKind: "value",
            specifiers: [{ exportKind: "type" }, { exportKind: "value" }],
        },
        { exportKind: "value", specifiers: [] },
    ];

    // Act
    const actual = declarations.map((node) => isTypeOnlyExportNamed(node as never));

    // Assert
    assert.deepEqual(actual, [true, true, false, false]);
});

test("isTypeOnlyExportAll reads only the export kind", () => {
    // Act
    const actual = [
        isTypeOnlyExportAll({ exportKind: "type" } as never),
        isTypeOnlyExportAll({ exportKind: "value" } as never),
    ];

    // Assert
    assert.deepEqual(actual, [true, false]);
});

test("staticMemberKey reads a dotted name or a literal computed key only", () => {
    // Act
    const actual = [
        staticMemberKey(member(identifier("a"), identifier("b"))),
        staticMemberKey(member(identifier("a"), literal("b"), true)),
        staticMemberKey(member(identifier("a"), identifier("key"), true)),
    ];

    // Assert
    assert.deepEqual(actual, ["b", "b", null]);
});

test("memberPath resolves nested static keys and gives up on a dynamic link", () => {
    // Arrange
    const nested = member(
        member(identifier("globalThis"), identifier("Math")),
        identifier("random"),
    );
    const dynamic = member(identifier("globalThis"), identifier("name"), true);

    // Act
    const actual = [memberPath(nested), memberPath(dynamic)];

    // Assert
    assert.deepEqual(actual, [{ base: identifier("globalThis"), keys: ["Math", "random"] }, null]);
});

test("isImportMetaEnv recognises only env member chains rooted at import.meta", () => {
    // Arrange — fixed import.meta syntax forms; a constructed key is unread.
    const meta = { type: "MetaProperty", meta: identifier("import"), property: identifier("meta") };
    const newTarget = {
        type: "MetaProperty",
        meta: identifier("new"),
        property: identifier("target"),
    };
    const env = member(meta, identifier("env"));
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
        ["import.meta.env", env, true],
        ["import.meta.env.MODE", member(env, identifier("MODE")), true],
        ["import.meta.env[name]", member(env, identifier("name"), true), true],
        ['import.meta["env"]', member(meta, literal("env"), true), true],
        [
            "(import.meta as Meta).env",
            member({ type: "TSAsExpression", expression: meta }, identifier("env")),
            true,
        ],
        ["import.meta", meta, false],
        ["import.meta.url", member(meta, identifier("url")), false],
        [
            "import.meta[name].env",
            member(member(meta, identifier("name"), true), identifier("env")),
            false,
        ],
        ["new.target.env", member(newTarget, identifier("env")), false],
        ["process.env", member(identifier("process"), identifier("env")), false],
    ];

    // Act
    const actual = cases.map(([, node]) => isImportMetaEnv(node));

    // Assert
    assert.deepEqual(
        actual,
        cases.map(([, , expected]) => expected),
    );
});

test("rootIdentifier walks a member chain through TypeScript wrappers", () => {
    // Arrange
    const wrapped = {
        type: "TSNonNullExpression",
        expression: member(identifier("state"), identifier("count")),
    };

    // Act
    const actual = [rootIdentifier(wrapped as never), rootIdentifier(literal(1) as never)];

    // Assert
    assert.deepEqual(actual, [identifier("state"), null]);
});

test("isVoidExpression sees through TS wrappers and rejects other expressions", () => {
    // Arrange
    const voidCall = {
        type: "TSAsExpression",
        expression: {
            type: "UnaryExpression",
            operator: "void",
            argument: { type: "CallExpression" },
        },
    };

    // Act
    const actual = [
        isVoidExpression(voidCall as never),
        isVoidExpression({
            type: "UnaryExpression",
            operator: "typeof",
        } as never),
        isVoidExpression(identifier("undefined") as never),
    ];

    // Assert
    assert.deepEqual(actual, [true, false, false]);
});

test("isUndefinedIdentifier sees through TS wrappers", () => {
    // Arrange
    const wrapped = {
        type: "TSAsExpression",
        expression: identifier("undefined"),
    };

    // Act
    const actual = [
        isUndefinedIdentifier(wrapped as never),
        isUndefinedIdentifier(identifier("null") as never),
    ];

    // Assert
    assert.deepEqual(actual, [true, false]);
});

test("builtinEffect classifies only the built-ins that leave the process", () => {
    // Arrange
    const cases: Array<[string, string | null]> = [
        ["fs", "fs"],
        ["fs/promises", "fs"],
        ["node:fs/promises", "fs"],
        ["child_process", "subprocess"],
        ["node:child_process", "subprocess"],
        ["node:http2", "network"],
        ["dns/promises", "network"],
        ["node:tls", "network"],
        ["os", "env"],
        ["node:timers", "timer"],
        ["timers/promises", "timer"],
        ["node:console", "console"],
        ["node:process", "process"],
        ["node:perf_hooks", "clock"],
        ["node:sqlite", "fs"],
        ["node:worker_threads", "subprocess"],
        ["node:cluster", "subprocess"],
        ["node:assert", null],
        ["node:async_hooks", null],
        ["node:path", null],
        ["path", null],
        ["node:url", null],
        ["node:crypto", null],
        ["fast-check", null],
        ["./adapter.mts", null],
    ];

    // Act
    const actual = cases.map(([specifier]) => builtinEffect(specifier));

    // Assert
    assert.deepEqual(
        actual,
        cases.map(([, expected]) => expected),
    );
});

test("ambientEffect names the capability a global exercises", () => {
    // Arrange
    const cases: Array<[string, string[], string | null]> = [
        ["process", [], "process"],
        ["process", ["env"], "env"],
        ["process", ["env", "HOME"], "env"],
        ["process", ["kill"], "process"],
        ["process", ["pid"], "process"],
        ["console", ["error"], "console"],
        ["fetch", [], "fetch"],
        ["setTimeout", [], "timer"],
        ["setInterval", [], "timer"],
        ["setImmediate", [], "timer"],
        ["performance", ["now"], "clock"],
        ["performance", [], "clock"],
        ["Atomics", [], null],
        ["Atomics", ["wait"], "timer"],
        ["Atomics", ["waitAsync"], "timer"],
        ["Atomics", ["notify"], "timer"],
        ["Atomics", ["load"], null],
        ["Atomics", ["store"], null],
        ["Atomics", ["compareExchange"], null],
        ["Math", ["wait"], null],
        ["crypto", ["randomUUID"], "random"],
        ["crypto", ["getRandomValues"], "random"],
        ["crypto", ["subtle"], null],
        ["Date", ["now"], null],
        ["Math", ["random"], null],
        ["JSON", ["parse"], null],
    ];

    // Act
    const actual = cases.map(([name, keys]) => ambientEffect(name, keys));

    // Assert
    assert.deepEqual(
        actual,
        cases.map(([, , expected]) => expected),
    );
});

test("boundaryTargets resolves relative edges, compiled spellings and directories", () => {
    // Arrange
    const file = "lib/core/use.mts";
    const cases: Array<[string, { base: string; source: string | null } | null]> = [
        ["../infra/store.mts", { base: "lib/infra/store.mts", source: null }],
        ["../infra/store.mjs", { base: "lib/infra/store.mjs", source: "lib/infra/store.mts" }],
        ["./a.js", { base: "lib/core/a.js", source: "lib/core/a.ts" }],
        ["./a.cjs", { base: "lib/core/a.cjs", source: "lib/core/a.cts" }],
        ["./a.jsx", { base: "lib/core/a.jsx", source: "lib/core/a.tsx" }],
        ["../infra", { base: "lib/infra", source: null }],
        ["../infra/", { base: "lib/infra", source: null }],
        ["node:fs", null],
        ["fast-check", null],
    ];

    // Act
    const actual = cases.map(([specifier]) => boundaryTargets({ file, specifier }));

    // Assert
    assert.deepEqual(
        actual,
        cases.map(([, expected]) => expected),
    );
});

test("boundaryTargets rejects a specifier that climbs out of the repository", () => {
    // Arrange
    const file = "use.mts";

    // Act
    const actual = boundaryTargets({ file, specifier: "../outside.mts" });

    // Assert
    assert.equal(actual, null);
});

/**
 * The smallest ESLint context `importBoundaryRule` accepts: the flattened
 * policy, the importing file, and a report sink. The rule's boundary branch
 * reads no scope information, so the scope manager is empty.
 */
function boundaryContext({ file, denied }: { file: string; denied: string[] }): {
    context: Record<string, unknown>;
    reports: unknown[];
} {
    const reports: unknown[] = [];
    return {
        reports,
        context: {
            cwd: "/repo",
            filename: `/repo/${file}`,
            options: [{ policy: { boundaries: { [file]: denied } } }],
            sourceCode: { scopeManager: { scopes: [] } },
            report: (descriptor: unknown) => reports.push(descriptor),
        },
    };
}

/** Run the boundary rule's visitor for one import in `file`. */
function importIn(context: Record<string, unknown>, specifier: string): void {
    const visitor = (
        importBoundaryRule as {
            create: (value: Record<string, unknown>) => {
                // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
                ImportDeclaration: (node: unknown) => void;
            };
        }
    ).create(context);
    visitor.ImportDeclaration({
        importKind: "value",
        source: { value: specifier },
        specifiers: [],
    });
}

test("importBoundaryRule reports an import of a file in the resolved deny set", () => {
    // Arrange
    const { context, reports } = boundaryContext({
        file: "lib/core/use.mts",
        denied: ["lib/infra/store.mts"],
    });

    // Act
    importIn(context, "../infra/store.mts");

    // Assert
    assert.equal(reports.length, 1);
    assert.match(
        (reports[0] as { message: string }).message,
        /"lib\/infra\/store\.mts", which purity\.boundaries forbids/u,
    );
});

test("importBoundaryRule lets a directory index in the allowed set through", () => {
    // Arrange
    const { context, reports } = boundaryContext({
        file: "lib/core/use.mts",
        denied: ["lib/infra/store.mts"],
    });

    // Act
    importIn(context, "../infra");

    // Assert
    assert.deepEqual(reports, []);
});

const DYNAMIC_IMPORT_NOTE = " Why use dynamic-import here: loads a consumer-supplied module";

/**
 * The smallest ESLint context `effectAdapterRule` accepts for a loader visit:
 * the frontier policy, the file, the comment lookup and a report sink. The
 * loader branch reads no scope information, so the scope manager is empty.
 */
function adapterLoaderContext({
    file,
    notes,
    allow = ["fs"],
    scopes = [],
}: {
    file: string;
    notes: ReadonlyMap<unknown, readonly { value: string }[]>;
    allow?: string[];
    scopes?: readonly unknown[];
}): { context: Record<string, unknown>; reports: unknown[] } {
    const reports: unknown[] = [];
    return {
        reports,
        context: {
            cwd: "/repo",
            filename: `/repo/${file}`,
            options: [
                {
                    policy: {
                        effects: {
                            scope: [file],
                            allow: { [file]: allow },
                        },
                    },
                },
            ],
            sourceCode: {
                ast: { type: "Program" },
                scopeManager: { scopes },
                getCommentsBefore: (node: unknown) => notes.get(node) ?? [],
            },
            report: (descriptor: unknown) => reports.push(descriptor),
        },
    };
}

/** Run the adapter rule's loader visitor for one import expression. */
function loadIn(context: Record<string, unknown>, node: unknown): void {
    const visitor = (
        effectAdapterRule as {
            create: (value: Record<string, unknown>) => Record<string, (value: unknown) => void>;
        }
    ).create(context);
    visitor["ImportExpression"]?.(node);
}

test("effectAdapterRule retains a dynamic import noted above its top-level statement", () => {
    // Arrange
    const statement = {
        type: "VariableDeclaration",
        parent: { type: "Program", body: [] },
    };
    const node = {
        type: "ImportExpression",
        source: { type: "Literal", value: "node:fs" },
        parent: statement,
    };
    const notes = new Map<unknown, readonly { value: string }[]>([
        [statement, [{ value: DYNAMIC_IMPORT_NOTE }]],
    ]);
    const { context, reports } = adapterLoaderContext({
        file: "lib/loader.mts",
        notes,
    });

    // Act
    loadIn(context, node);

    // Assert
    assert.deepEqual(reports, []);
});

test("effectAdapterRule retains a dynamic import noted above its block statement", () => {
    // Arrange
    const statement = {
        type: "ReturnStatement",
        parent: { type: "BlockStatement", body: [] },
    };
    const node = {
        type: "ImportExpression",
        source: { type: "Literal", value: "node:fs" },
        parent: statement,
    };
    const notes = new Map<unknown, readonly { value: string }[]>([
        [statement, [{ value: DYNAMIC_IMPORT_NOTE }]],
    ]);
    const { context, reports } = adapterLoaderContext({
        file: "lib/loader.mts",
        notes,
    });

    // Act
    loadIn(context, node);

    // Assert
    assert.deepEqual(reports, []);
});

const UNNOTED_LOADER_CASES = [
    { name: "no comment", comments: [] },
    {
        name: "an unrelated note",
        comments: [{ value: " Why use adapter-surface here: different seam" }],
    },
];

for (const row of UNNOTED_LOADER_CASES) {
    test(`effectAdapterRule reports a dynamic import carrying ${row.name}`, () => {
        // Arrange
        const statement = {
            type: "VariableDeclaration",
            parent: { type: "Program", body: [] },
        };
        const node = {
            type: "ImportExpression",
            source: { type: "Literal", value: "node:fs" },
            parent: statement,
        };
        const notes = new Map<unknown, readonly { value: string }[]>([[statement, row.comments]]);
        const { context, reports } = adapterLoaderContext({
            file: "lib/loader.mts",
            notes,
        });

        // Act
        loadIn(context, node);

        // Assert
        assert.equal(reports.length, 1);
        assert.match(
            (reports[0] as { message: string }).message,
            /dynamic import\(\)\. An effect adapter loads nothing dynamically without a seam note/u,
        );
    });
}

interface LoaderForm {
    readonly label: string;
    readonly detail: RegExp;
    readonly build: (statement: unknown) => {
        readonly node: Record<string, unknown>;
        readonly scopes: readonly unknown[];
    };
}

const LOADER_FORMS: readonly LoaderForm[] = [
    {
        label: "dynamic import",
        detail: /uses dynamic import\(\)/u,
        build: (statement) => ({
            node: {
                type: "ImportExpression",
                source: { type: "Literal", value: "node:fs" },
                parent: statement,
            },
            scopes: [],
        }),
    },
    {
        label: "ambient require",
        detail: /uses the ambient require\(\) loader/u,
        build: (statement) => {
            const requireIdentifier = {
                type: "Identifier",
                name: "require",
            };
            return {
                node: {
                    type: "CallExpression",
                    callee: requireIdentifier,
                    arguments: [{ type: "Literal", value: "node:fs" }],
                    parent: statement,
                },
                scopes: [
                    {
                        references: [
                            {
                                identifier: requireIdentifier,
                                isValueReference: true,
                                resolved: null,
                            },
                        ],
                    },
                ],
            };
        },
    },
    {
        label: "import-equals require",
        detail: /uses a runtime import-equals loader/u,
        build: (statement) => ({
            node: {
                type: "TSImportEqualsDeclaration",
                importKind: "value",
                moduleReference: {
                    type: "TSExternalModuleReference",
                    expression: { type: "Literal", value: "node:fs" },
                },
                parent: statement,
            },
            scopes: [],
        }),
    },
];

const LOADER_NOTE = {
    value: " Why use dynamic-import here: loads a consumer-supplied module",
};

/** Run the adapter rule over one loader form and return its reports. */
function evaluateLoader({
    form,
    comments,
    allow,
    noteOnNode = false,
}: {
    form: LoaderForm;
    comments: readonly { value: string }[];
    allow: string[];
    noteOnNode?: boolean;
}): unknown[] {
    const statement = {
        type: "VariableDeclaration",
        parent: { type: "Program", body: [] },
    };
    const { node, scopes } = form.build(statement);
    const notes = new Map<unknown, readonly { value: string }[]>([
        [noteOnNode ? node : statement, comments],
    ]);
    const { context, reports } = adapterLoaderContext({
        file: "lib/loader.mts",
        notes,
        allow,
        scopes,
    });
    const visitor = (
        effectAdapterRule as {
            create: (value: Record<string, unknown>) => Record<string, (value?: unknown) => void>;
        }
    ).create(context);
    visitor[node.type as string]?.(node);
    visitor["Program:exit"]?.();
    return reports;
}

// Why not use property here: the rows are the fixed loader syntax forms, not a law
for (const form of LOADER_FORMS) {
    test(`effectAdapterRule allows a noted ${form.label} when its effect is declared`, () => {
        // Act
        const reports = evaluateLoader({
            form,
            comments: [LOADER_NOTE],
            allow: ["fs"],
        });

        // Assert
        assert.deepEqual(reports, []);
    });

    test(`effectAdapterRule reports the undeclared effect of a noted ${form.label}`, () => {
        // Act
        const reports = evaluateLoader({
            form,
            comments: [LOADER_NOTE],
            allow: [],
        });

        // Assert
        assert.equal(reports.length, 1);
        assert.match(
            (reports[0] as { message: string }).message,
            /uses the "fs" effect .* without declaring it/u,
        );
    });

    test(`effectAdapterRule reports an unnoted ${form.label} when its effect is declared`, () => {
        // Act
        const reports = evaluateLoader({
            form,
            comments: [],
            allow: ["fs"],
        });

        // Assert
        assert.equal(reports.length, 1);
        assert.match((reports[0] as { message: string }).message, form.detail);
    });

    test(`effectAdapterRule reports an unnoted ${form.label} without the effect declared once`, () => {
        // Act
        const reports = evaluateLoader({
            form,
            comments: [],
            allow: [],
        });

        // Assert
        assert.equal(reports.length, 1);
        assert.match((reports[0] as { message: string }).message, form.detail);
    });
}

test("effectAdapterRule retains a dynamic import noted on the node itself", () => {
    // Act
    const reports = evaluateLoader({
        form: LOADER_FORMS[0]!,
        comments: [LOADER_NOTE],
        allow: ["fs"],
        noteOnNode: true,
    });

    // Assert
    assert.deepEqual(reports, []);
});
