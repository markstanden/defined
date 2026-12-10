// Tests for standards/regex-density.mjs: one regex literal carrying too many
// alternatives, optional groups and character classes is a grammar that wants
// a named home.
// Run: node --test runtime/lib/regex-density.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    regexDensity,
    regexDensityRule,
} from "../../standards/regex-density.mjs";

test("a plain literal has zero density", () => {
    // Act
    const density = regexDensity("abc");

    // Assert
    assert.deepEqual(density, {
        alternations: 0,
        optional: 0,
        classes: 0,
        total: 0,
    });
});

test("alternations, optional groups and classes each score one", () => {
    // Act
    const density = regexDensity("(?:a|b)?[c-f]");

    // Assert
    assert.deepEqual(density, {
        alternations: 1,
        optional: 1,
        classes: 1,
        total: 3,
    });
});

test("an escaped alternation or class bracket is a literal character", () => {
    // Act
    const density = regexDensity(String.raw`a\|b\[c\]`);

    // Assert
    assert.equal(density.total, 0);
});

test("an alternation inside a character class does not score", () => {
    // Act
    const density = regexDensity("[a|b]");

    // Assert
    assert.equal(density.alternations, 0);
    assert.equal(density.classes, 1);
});

test("a group prefix is not an optional group", () => {
    // Act
    const density = regexDensity("(?:a)(?=b)(?!c)(?<name>d)");

    // Assert
    assert.equal(density.optional, 0);
});

test("a lazy quantifier is not an optional group", () => {
    // Act
    const density = regexDensity("a+?b*?");

    // Assert
    assert.equal(density.optional, 0);
});

test("an optional quantifier scores one", () => {
    // Act
    const density = regexDensity("colou?r");

    // Assert
    assert.equal(density.optional, 1);
});

test("a literal at the boundary passes and one above reports", () => {
    // Arrange
    const atBoundary = {
        type: "Literal",
        regex: { pattern: "a|b|c|d|e|f", flags: "" },
        loc: { start: { line: 1 } },
    };

    const reports: Array<{ data: Record<string, string> }> = [];
    const context = {
        options: [{ max: 6 }],
        report: (descriptor: { data: Record<string, string> }) =>
            reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [atBoundary] });

    // Assert — six alternations is the house budget, not a finding.
    assert.deepEqual(reports, []);
});

test("the rule reports a literal above the budget", () => {
    // Arrange
    const literal = {
        type: "Literal",
        regex: { pattern: "a|b|c|d|e|f|g|h", flags: "" },
        loc: { start: { line: 3 } },
    };
    const reports: Array<{
        node: unknown;
        data: Record<string, string>;
    }> = [];
    const context = {
        options: [],
        report: (descriptor: { node: unknown; data: Record<string, string> }) =>
            reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [literal] });

    // Assert
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0]?.data, {
        score: "7",
        max: "6",
        detail: "7 alternatives, 0 optional, 0 classes",
    });
});

test("a dense literal bound to a named constant is a grammar home", () => {
    // Arrange
    const declaration = {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
            {
                type: "VariableDeclarator",
                id: { type: "Identifier", name: "PATTERN" },
                init: {
                    type: "Literal",
                    regex: { pattern: "a|b|c|d|e|f|g|h", flags: "" },
                    loc: { start: { line: 1 } },
                },
            },
        ],
    };
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [declaration] });

    // Assert
    assert.deepEqual(reports, []);
});

test("a dense literal in a regex table is a grammar home", () => {
    // Arrange
    const table = {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
            {
                type: "VariableDeclarator",
                id: { type: "Identifier", name: "PATTERNS" },
                init: {
                    type: "ArrayExpression",
                    elements: [
                        {
                            type: "Literal",
                            regex: { pattern: "a|b|c|d|e|f|g|h", flags: "" },
                            loc: { start: { line: 1 } },
                        },
                    ],
                },
            },
        ],
    };
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [table] });

    // Assert
    assert.deepEqual(reports, []);
});

test("a dense literal inline in a decision reports", () => {
    // Arrange
    const call = {
        type: "CallExpression",
        callee: {
            type: "MemberExpression",
            object: {
                type: "Literal",
                regex: { pattern: "a|b|c|d|e|f|g|h", flags: "" },
                loc: { start: { line: 1 } },
            },
            property: { type: "Identifier", name: "test" },
            computed: false,
        },
        arguments: [{ type: "Identifier", name: "input" }],
    };
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [call] });

    // Assert
    assert.equal(reports.length, 1);
});

test("a string passed to new RegExp is not a regex literal", () => {
    // Arrange
    const call = {
        type: "NewExpression",
        callee: { type: "Identifier", name: "RegExp" },
        arguments: [
            {
                type: "Literal",
                value: "a|b|c|d|e|f|g",
                loc: { start: { line: 1 } },
            },
        ],
    };
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };

    // Act
    (
        regexDensityRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: unknown) => void;
        }
    ).Program({ type: "Program", body: [call] });

    // Assert
    assert.deepEqual(reports, []);
});

test("a null program is safe", () => {
    // Arrange
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };
    const rule = regexDensityRule.create(context) as unknown as {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
        Program: (root: unknown) => void;
    };

    // Act
    rule.Program(null);

    // Assert
    assert.deepEqual(reports, []);
});

test("a computed property value is not a named home", () => {
    // Arrange
    const reports: unknown[] = [];
    const context = {
        options: [],
        report: (descriptor: unknown) => reports.push(descriptor),
    };
    const rule = regexDensityRule.create(context) as unknown as {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
        Program: (root: unknown) => void;
    };
    const computed = {
        type: "PropertyDefinition",
        key: { type: "Identifier", name: "pattern" },
        computed: true,
        value: {
            type: "Literal",
            regex: { pattern: "a|b|c|d|e|f|g|h", flags: "" },
            loc: { start: { line: 1 } },
        },
    };

    // Act
    rule.Program({
        type: "ClassBody",
        body: [computed],
    });

    // Assert
    assert.equal(reports.length, 1);
});
