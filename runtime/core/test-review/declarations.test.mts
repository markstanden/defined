// Tests for core/test-review/declarations.mts: Jest/Vitest/node:test discovery.
// Run: node --test runtime/core/test-review/declarations.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { lineAt, scanTestDeclarations } from "./declarations.mts";

const NODE_IMPORT = 'import { it } from "node:test";\n';

/** A `[Theory]` whose data source is a same-file member. */
function xunitTheoryWithDataMember({
    attribute = "[MemberData(nameof(Mutations))]",
    member,
}: {
    attribute?: string;
    member: string;
}): string {
    return [
        "public sealed class MutationTests",
        "{",
        "    [Theory]",
        `    ${attribute}`,
        "    public void Checks_ForAnyRow_Holds(MutationCase mutation)",
        "    {",
        "        // Act",
        "        bool verdict = mutation.Judge();",
        "",
        "        // Assert",
        "        verdict.ShouldBeTrue();",
        "    }",
        "",
        member,
        "}",
    ].join("\n");
}

const VITEST_MODIFIERS = `import { describe, it, expect } from "vitest";

describe.only("focused", () => {
  it.skip("skipped", () => {
    expect(true).toBe(true);
  });

  it.only("focused test", () => {
    expect(true).toBe(true);
  });

  it("plain", () => {
    expect(true).toBe(true);
  });
});
`;

test("scanTestDeclarations reports declaration names with their lines", () => {
    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content: VITEST_MODIFIERS,
    });

    // Assert
    assert.deepEqual(
        declarations.map((declaration) => ({
            name: declaration.name,
            line: declaration.line,
        })),
        [
            { name: "skipped", line: 4 },
            { name: "focused test", line: 8 },
            { name: "plain", line: 12 },
        ],
    );
});

test("scanTestDeclarations records each marker as written", () => {
    // Act
    const markers = scanTestDeclarations({
        path: "a.test.ts",
        content: VITEST_MODIFIERS,
    }).map(({ skipped, focused, skipMarker, focusMarker }) => ({
        skipped,
        focused,
        skipMarker,
        focusMarker,
    }));

    // Assert
    assert.deepEqual(markers, [
        {
            skipped: true,
            focused: false,
            skipMarker: "it.skip",
            focusMarker: undefined,
        },
        {
            skipped: false,
            focused: true,
            skipMarker: undefined,
            focusMarker: "it.only",
        },
        {
            skipped: false,
            focused: false,
            skipMarker: undefined,
            focusMarker: undefined,
        },
    ]);
});

test("scanTestDeclarations captures the delimited body at its brace line", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    expect(1).toBe(1);\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "{\n    expect(1).toBe(1);\n}");
    assert.equal(declaration?.bodyLine, 2);
});

test("scanTestDeclarations masks the body's strings", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    expect(value).toBe("it.only");\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.maskedBody?.includes("it.only"), false);
});

test("scanTestDeclarations captures an expression-bodied arrow", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "expect(1).toBe(1)");
});

test("scanTestDeclarations leaves the body null when a semicolon precedes the brace", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", setup);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, null);
    assert.equal(declaration?.bodyLine, 2);
});

test("scanTestDeclarations marks a fast-check property law", () => {
    // Arrange
    const content = `import { test } from "node:test";
test("law", () => {
    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, true);
});

test("scanTestDeclarations marks an async fast-check property law", () => {
    // Arrange
    const content = `import { test } from "node:test";
test("law", () => {
    fc.assert(fc.asyncProperty(sourceArbitrary, async (value) => value === value), { seed: PROPERTY_SEED });
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, true);
});

test("scanTestDeclarations leaves an example test unmarked", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    expect(1).toBe(1);\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, undefined);
});

test("scanTestDeclarations does not mark a bare fc.assert", () => {
    // Arrange
    const content = `import { test } from "node:test";
test("asserts a prepared property", () => {
    fc.assert(property, { seed: PROPERTY_SEED });
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, undefined);
});

test("scanTestDeclarations ignores a quoted fast-check property", () => {
    // Arrange
    const content = `import { test } from "node:test";
test("quotes its shape", () => {
    const quoted = "fc.assert(fc.property(sourceArbitrary, () => true));";
    expect(quoted).toBeTruthy();
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, undefined);
});

test("scanTestDeclarations skips declarations with no title", () => {
    // Arrange
    const heads = [
        "it(async () => {});",
        "it(() => {});",
        "it(function () {});",
        "it(...cases);",
        "it(42, () => {});",
    ];

    // Act
    const counts = heads.map(
        (head) =>
            scanTestDeclarations({
                path: "a.test.ts",
                content: NODE_IMPORT + head,
            }).length,
    );

    // Assert
    assert.deepEqual(
        counts,
        heads.map(() => 0),
    );
});

test("scanTestDeclarations ignores test-like text outside code", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        [
            'regex.test("x");',
            'const text = "it.only(\\"works\\", () => {})";',
            '// it.skip("commented", () => {});',
            '/* test.only("block", () => {}); */',
        ].join("\n");

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations detects the file's test framework", () => {
    // Arrange
    const contents = [
        'import { it } from "vitest";\nit("x", () => {});',
        'import { it } from "@jest/globals";\nit("x", () => {});',
        NODE_IMPORT + 'it("x", () => {});',
    ];

    // Act
    const frameworks = contents.map(
        (content) =>
            scanTestDeclarations({ path: "a.test.ts", content })[0]?.framework,
    );

    // Assert
    assert.deepEqual(frameworks, ["vitest", "jest", "node-test"]);
});

test("scanTestDeclarations yields nothing when no framework marker is present", () => {
    // Arrange
    const content = 'it("x", () => {});';

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations reads the three declaration aliases", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        'it("a", () => {});\ntest("b", () => {});\nspecify("c", () => {});';

    // Act
    const names = scanTestDeclarations({
        path: "a.test.ts",
        content,
    }).map((declaration) => declaration.name);

    // Assert
    assert.deepEqual(names, ["a", "b", "c"]);
});

test("scanTestDeclarations reads a computed .each table with nested parentheses", () => {
    // Arrange — the table's filter call holds a `)` before the head does.
    const content =
        NODE_IMPORT +
        [
            "test.each(interests.filter((i) => i.href !== undefined))(",
            '    "Interests ($id) renders a link when href is set",',
            "    async ({ href, testId }) => {",
            "        expect(getHref(testId)).toBe(href);",
            "    },",
            ");",
        ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert — the filter predicate is the table, not the title or the body.
    assert.equal(
        declaration?.name,
        "Interests ($id) renders a link when href is set",
    );
    assert.ok(
        declaration?.body?.includes("expect(getHref(testId)).toBe(href);"),
    );
});

test("scanTestDeclarations keeps the body after a nested template literal", () => {
    // Arrange — the interpolation holds a template literal of its own.
    const content =
        NODE_IMPORT +
        [
            'it("writes the campaign", () => {',
            "    write(",
            '        join(dir, "campaign.json"),',
            "        `${JSON.stringify({",
            '            subjects: ["before", "after"].map((arm) => ({',
            "                path: `arms/${arm}/AGENTS.md`,",
            "            })),",
            "        })}\\n`,",
            "    );",
            "    assert.equal(result.ok, true);",
            "});",
        ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert — the assertion after the write is inside the declaration body.
    assert.ok(declaration?.body?.includes("assert.equal(result.ok, true);"));
});

test("scanTestDeclarations reads array and tag-table .each forms", () => {
    // Arrange — the bracket-matched table must keep every supported table form.
    const contents = [
        NODE_IMPORT +
            'test.each([1, 2])("row %i", (value) => {\n    expect(value).toBeGreaterThan(0);\n});',
        NODE_IMPORT +
            'test.each`\n  a | b\n  ${1} | ${2}\n`("row", ({ a }) => {\n    expect(a).toBe(1);\n});',
    ];

    // Act
    const names = contents.map(
        (content) =>
            scanTestDeclarations({ path: "a.test.ts", content })[0]?.name,
    );

    // Assert
    assert.deepEqual(names, ["row %i", "row"]);
});

test("scanTestDeclarations flags an empty array table as a missing data source", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        'it.each([])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
    assert.equal(declaration?.dataRowCount, 0);
});

test("scanTestDeclarations reads a block-commented empty table as empty", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        'it.each([ /* no rows yet */ ])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("scanTestDeclarations reads a line-commented empty table as empty", () => {
    // Arrange — the comment sits on its own line, so the closing bracket survives.
    const content =
        NODE_IMPORT +
        'it.each([\n    // no rows recorded yet\n])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("scanTestDeclarations leaves an argless row's data source present", () => {
    // Arrange — one row holding no arguments is still one case.
    const content =
        NODE_IMPORT +
        'it.each([[]])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, undefined);
});

test("scanTestDeclarations leaves a one-row table's data source present", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        'it.each([1])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, undefined);
});

test("scanTestDeclarations flags an expression-bodied empty MemberData table", () => {
    // Arrange
    const content = xunitTheoryWithDataMember({
        member: "    public static TheoryData<MutationCase> Mutations() => [];",
    });

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MutationTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("scanTestDeclarations flags a block-bodied empty MemberData table", () => {
    // Arrange
    const content = xunitTheoryWithDataMember({
        member: [
            "    public static TheoryData<MutationCase> Mutations()",
            "    {",
            "        return [];",
            "    }",
        ].join("\n"),
    });

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MutationTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("scanTestDeclarations flags an empty TheoryData constructor", () => {
    // Arrange
    const content = xunitTheoryWithDataMember({
        member: "    public static TheoryData<MutationCase> Mutations() => new TheoryData<MutationCase>();",
    });

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MutationTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("scanTestDeclarations leaves a one-row MemberData table's data source present", () => {
    // Arrange
    const content = xunitTheoryWithDataMember({
        member: [
            "    public static TheoryData<MutationCase> Mutations() =>",
            "    [",
            '        new MutationCase("control", Expected: true, () => IsTrue())',
            "    ];",
        ].join("\n"),
    });

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MutationTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, false);
});

test("scanTestDeclarations leaves a cross-class MemberData table unread", () => {
    // Arrange — the rows live in another type, so the file cannot see them.
    const content = xunitTheoryWithDataMember({
        attribute:
            "[MemberData(nameof(Mutations), MemberType = typeof(MutationSets))]",
        member: "",
    });

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MutationTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, false);
});

test("scanTestDeclarations keeps a quoted title's punctuation", () => {
    // Arrange
    const content = `${NODE_IMPORT}it('a, "b" (c)', () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, 'a, "b" (c)');
});

test("scanTestDeclarations counts a static it.each table", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2, 3, 4])("checks %i", (value) => {\n    assert.ok(value);\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
    assert.equal(declaration?.dataRowLine, undefined);
});

test("scanTestDeclarations does not count a trailing comma as a row", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2, 3,])("checks %i", (value) => {\n    assert.ok(value);\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 3);
});

test("scanTestDeclarations leaves a named it.each table unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each(cases)("checks %s", (value) => {\n    assert.ok(value);\n});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations counts a literal loop table at its loop line", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of [1, 2, 3, 4]) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
    assert.equal(declaration?.dataRowLine, 2);
});

test("scanTestDeclarations leaves a computed loop table unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of cases) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations counts a same-file named const table iterated by a loop", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = [1, 2, 3, 4];\nfor (const raw of INVALID) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
    assert.equal(declaration?.dataRowLine, 2);
});

test("scanTestDeclarations leaves a named computed loop table unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = makeCases();\nfor (const raw of INVALID) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations leaves a named array transformed after the bracket unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = [1, 2, 3, 4].reverse();\nfor (const raw of INVALID) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations leaves an unbraced named loop table unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = [1, 2, 3, 4];\nfor (const raw of INVALID)\n    it("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations leaves a named loop with junk after the name unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = [1, 2, 3, 4];\nfor (const raw of INVALID junk) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations does not lend a named loop table to a later declaration", () => {
    // Arrange
    const content = `${NODE_IMPORT}const INVALID = [1, 2, 3, 4];\nfor (const raw of INVALID) {\n    it("inside", () => {});\n}\nit("outside", () => {});`;

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declarations.length, 2);
    assert.equal("dataRowCount" in (declarations[1] ?? {}), false);
});

test("scanTestDeclarations counts a named as-const loop table", () => {
    // Arrange
    const content = `${NODE_IMPORT}const ROWS = [1, 2, 3, 4] as const;\nfor (const raw of ROWS) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
    assert.equal(declaration?.dataRowLine, 2);
});

test("scanTestDeclarations leaves duplicate named tables unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}const ROWS = [1, 2];\nconst ROWS = [1, 2, 3, 4];\nfor (const raw of ROWS) {\n    it("checks", () => {});\n}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations counts C# InlineData rows", () => {
    // Arrange
    const content = [
        "public sealed class MathTests",
        "{",
        "    [Theory]",
        "    [InlineData(1)]",
        "    [InlineData(2)]",
        "    [InlineData(3)]",
        "    [InlineData(4)]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
});

test("scanTestDeclarations counts C# DataRow rows", () => {
    // Arrange
    const content = [
        "public sealed class MathTests",
        "{",
        "    [Theory]",
        "    [DataRow(1)]",
        "    [DataRow(2)]",
        "    [DataRow(3)]",
        "    [DataRow(4)]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 4);
});

test("scanTestDeclarations leaves a dynamic C# data source unread", () => {
    // Arrange
    const sources = [
        "[MemberData(nameof(Rows))]",
        "[ClassData(typeof(Rows))]",
        "[DynamicData(nameof(Rows))]",
    ];
    const contents = sources.map((source) =>
        [
            "public sealed class MathTests",
            "{",
            "    [Theory]",
            `    ${source}`,
            "    public void Checks(int value)",
            "    {",
            "    }",
            "}",
        ].join("\n"),
    );

    // Act
    const found = contents.map(
        (content) =>
            scanTestDeclarations({ path: "MathTests.cs", content })[0]
                ?.dataRowCount,
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => undefined),
    );
});

test("scanTestDeclarations reads a title continued by +", () => {
    // Arrange — a concatenated title is computed, not a literal.
    const content = `${NODE_IMPORT}it("works " + suffix, () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, '"works " + suffix');
});

test("scanTestDeclarations reads a ternary title as computed", () => {
    // Arrange — an identifier-led title continued by `?` is computed.
    const content = `${NODE_IMPORT}it(flag ? "on" : "off", () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, 'flag ? "on" : "off"');
});

test("scanTestDeclarations reads an identifier title followed by a comma", () => {
    // Arrange
    const content = `${NODE_IMPORT}it(titleVariable, () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "titleVariable");
});

test("scanTestDeclarations skips an async callback declaration with no title", () => {
    // Arrange — the first argument is the body callback, not a title.
    const content = `${NODE_IMPORT}it(async () => { expect(1).toBe(1); });`;

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations reads an Ignore attribute's reason", () => {
    // Arrange
    const content = [
        "public sealed class SlowTests",
        "{",
        "    [Fact]",
        '    [Ignore("needs the staging database")]',
        "    public void Runs()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "SlowTests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.skipped, true);
    assert.equal(declaration?.skipReason, "needs the staging database");
});

test("scanTestDeclarations reads a bare Ignore attribute as no reason", () => {
    // Arrange
    const content = [
        "public sealed class SlowTests",
        "{",
        "    [Fact]",
        "    [Ignore]",
        "    public void Runs()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "SlowTests.cs",
        content,
    });

    // Assert — the skip is recorded; an empty reason is not.
    assert.equal(declaration?.skipped, true);
    assert.equal(declaration?.skipReason, undefined);
});

test("scanTestDeclarations keeps a title's escaped quote", () => {
    // Arrange — the closing quote is the one that is not escaped.
    const content = `${NODE_IMPORT}it("says \\"yes\\" twice", () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, 'says \\"yes\\" twice');
});

test("scanTestDeclarations reads a tagged-template title as computed", () => {
    // Arrange — the template is data, so the title is read from the raw line.
    const content = `${NODE_IMPORT}it(prefix\` later\`, () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "prefix` later`");
});

test("scanTestDeclarations leaves a cast it.each table unread", () => {
    // Arrange — only a bare literal array or `as const` is a readable table.
    const content = `${NODE_IMPORT}it.each([1, 2] as number[])("case %i", () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations skips an indexed expression as a title", () => {
    // Arrange — an identifier followed by `[` is not a title.
    const content = `${NODE_IMPORT}it(names[0], () => expect(1).toBe(1));`;

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations reads a call expression as a computed title", () => {
    // Arrange — an identifier followed by `(` is an expression, not a name.
    const content = `${NODE_IMPORT}it(buildTitle(), () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "buildTitle()");
});

test("scanTestDeclarations skips an unterminated title literal", () => {
    // Arrange — the mask swallows the rest of the line, so no head is read.
    const content = `${NODE_IMPORT}it("unterminated, () => expect(1).toBe(1));`;

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations reads a dotted identifier title", () => {
    // Arrange
    const content = `${NODE_IMPORT}const titles = { name: "works" };
test(titles.name, () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "titles.name");
});

test("scanTestDeclarations reads an identifier title containing $", () => {
    // Arrange
    const content = `${NODE_IMPORT}const view = { $title: "works" };
test(view.$title, () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "view.$title");
});

test("scanTestDeclarations reads an await title as computed", () => {
    // Arrange
    const content = `${NODE_IMPORT}test(await title(), () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "await title()");
});

test("scanTestDeclarations leaves an arrow expression with no delimiter without a body", () => {
    // Arrange — the arrow sits in a later expression with no closer to end it.
    const content = `${NODE_IMPORT}test("checks"); const fn = () => value`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, null);
});

test("scanTestDeclarations reads a single-argument computed title", () => {
    // Arrange
    const content = `${NODE_IMPORT}it(buildTitle());`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "buildTitle()");
});

test("scanTestDeclarations reads a computed title with no terminating delimiter", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1])("a" +`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, '"a" +');
});

test("scanTestDeclarations reads a computed title with nested commas", () => {
    // Arrange
    const content = `${NODE_IMPORT}it(buildTitle(a, b), () => expect(1).toBe(1));`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "buildTitle(a, b)");
});

test("scanTestDeclarations skips a tagged table with no argument list", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each\`table\`;`;

    // Act
    const declarations = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("scanTestDeclarations leaves an empty arrow expression without a body", () => {
    // Arrange — the arrow's expression is empty, so there is no body span.
    const content = `${NODE_IMPORT}test("works", () => , 500);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, null);
});

test("scanTestDeclarations flags a spaced empty array table", () => {
    // Arrange
    const content = `import { it } from "vitest";
it.each( [ ] )("checks %s", (value) => {
    value;
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
    assert.equal(declaration?.dataRowCount, 0);
});

test("scanTestDeclarations leaves a computed loop iterable with a bracket unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of cases[0]) {
    it("checks", () => {
        assert.ok(value);
    });
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.notEqual(declaration, undefined);
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations leaves a loop with an unbraced body unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of [1, 2]) if (enabled) {
    it("checks", () => {
        assert.ok(value);
    });
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.notEqual(declaration, undefined);
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations does not mark a property from a bare fc.property", () => {
    // Arrange — a property expression outside an fc.assert call is not a law.
    const content = `${NODE_IMPORT}test("works", () => {
    fc.assert(true);
    prepare(fc.property());
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, undefined);
});

test("scanTestDeclarations reads a table separated by tabs", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each(\t[1, 2]\t)("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations stops an arrow body at a trailing argument", () => {
    // Arrange
    const content = `${NODE_IMPORT}test("works", () => value, 500);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "value");
});

test("scanTestDeclarations reads a table with a trailing as const", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2] as const)("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations leaves a table with a junk tail unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2] junk)("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations counts nested rows as top-level rows", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([[1, 2], [3, 4]])("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations ignores a trailing comma before spaces", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2, ])("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations reads a loop written without a space after for", () => {
    // Arrange
    const content = `${NODE_IMPORT}for(const value of [1, 2]) {
    it("checks", () => {});
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations reads a loop with extra whitespace after of", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of  [1, 2]) {
    it("checks", () => {});
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
    assert.equal(declaration?.dataRowLine, 2);
});

test("scanTestDeclarations reads a loop over an as-const array", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of [1, 2] as const) {
    it("checks", () => {});
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations leaves a loop with a junk header tail unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}for (const value of [1, 2] junk) {
    it("checks", () => {});
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("an each table does not claim the enclosing loop line", () => {
    // Arrange — the table supplies rows, so the loop line is not the row line.
    const content = `${NODE_IMPORT}for (const value of [1, 2]) {
    it.each([1, 2, 3])("checks", () => {});
}`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 3);
    assert.equal("dataRowLine" in (declaration ?? {}), false);
});

test("a declaration without rows carries no data row field", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal("dataRowCount" in (declaration ?? {}), false);
});

test("scanTestDeclarations ignores test-like text in comments and strings", () => {
    // Arrange
    const contents = [
        `${NODE_IMPORT}// it("fake", () => {});
it("real", () => {});`,
        `${NODE_IMPORT}const source = 'it("fake", () => {})';
it("real", () => {});`,
    ];

    // Act
    const names = contents.map((content) =>
        scanTestDeclarations({ path: "a.test.ts", content }).map(
            (declaration) => declaration.name,
        ),
    );

    // Assert
    assert.deepEqual(names, [["real"], ["real"]]);
});

test("scanTestDeclarations reads a spaced fc.property call", () => {
    // Arrange
    const content = `${NODE_IMPORT}test("law", () => {
    fc.assert(fc.property (value => value === value));
});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.property, true);
});

test("an arrow body beyond the scan window falls back to a brace body", () => {
    // Arrange — a long comment sits between the head and the arrow.
    const padding = `/* ${"a".repeat(520)} */`;
    const content = `${NODE_IMPORT}it("checks", ${padding} () => 42);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, null);
});

test("an arrow body is read when the declaration starts late in the file", () => {
    // Arrange — a long prefix pushes the declaration past the window midpoint.
    const prefix = `// ${"a".repeat(600)}\n`;
    const content = `${NODE_IMPORT}${prefix}it("checks", () => 42);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "42");
});

test("scanTestDeclarations counts object rows by top-level commas", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([{ a: 1 }, { b: 2 }])("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, 2);
});

test("scanTestDeclarations leaves a table with text after as const unread", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each([1, 2] as const junk)("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("scanTestDeclarations captures a brace body with its closing brace", () => {
    // Arrange
    const content = `${NODE_IMPORT}test("checks", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "{}");
});

test("scanTestDeclarations collapses a computed title to one line", () => {
    // Arrange
    const content = `${NODE_IMPORT}test("a" +
   "b", () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, '"a" + "b"');
});

test("scanTestDeclarations reads a backtick title", () => {
    // Arrange
    const content = `${NODE_IMPORT}test(\`quoted\`, () => {});`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "quoted");
});

test("an arrow body keeps a nested call's commas", () => {
    // Arrange
    const content = `${NODE_IMPORT}test("checks", () => fn(a, b), 500);`;

    // Act
    const [declaration] = scanTestDeclarations({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(declaration?.body, "fn(a, b)");
});

test("lineAt maps an offset in multiline content to its 1-based line", () => {
    // Arrange
    const content = "one\ntwo\nthree";

    // Act & Assert
    assert.equal(lineAt({ content, index: 6 }), 2);
});
