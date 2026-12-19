// Tests for the C# branch of core/test-review/declarations.mts.
// Run: node --test runtime/core/test-review/dotnet.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    isEmptyTheoryData,
    memberDataBody,
    precedingAttributes,
    scanTestDeclarations,
} from "./declarations.mts";

/** Read the declarations of one C# source. */
function scan(content: string) {
    return scanTestDeclarations({ path: "MathTests.cs", content });
}

test("reads an xUnit fact with its name, line and body", () => {
    // Arrange
    const content = [
        "using Xunit;",
        "",
        "public class MathTests",
        "{",
        "    [Fact]",
        "    public void AddsTwoNumbers()",
        "    {",
        "        Assert.Equal(3, Add(1, 2));",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.deepEqual(
        declaration === undefined
            ? null
            : {
                  name: declaration.name,
                  framework: declaration.framework,
                  line: declaration.line,
                  bodyLine: declaration.bodyLine,
                  skipped: declaration.skipped,
              },
        {
            name: "AddsTwoNumbers",
            framework: "xunit",
            line: 6,
            bodyLine: 7,
            skipped: false,
        },
    );
    assert.match(declaration?.maskedBody ?? "", /Assert\.Equal/u);
});

test("reads the framework from the attribute", () => {
    // Arrange
    const attributes = [
        { attribute: "[TestMethod]", framework: "mstest" },
        { attribute: "[Test]", framework: "nunit" },
        { attribute: "[TestCase(1, 2)]", framework: "nunit" },
    ];

    // Act
    const found = attributes.map(({ attribute }) =>
        scan(`${attribute}\npublic void Adds()\n{\n    Assert.Equal(1, 1);\n}`),
    );

    // Assert
    assert.deepEqual(
        found.map(([declaration]) => declaration?.framework),
        attributes.map((row) => row.framework),
    );
});

test("reads a theory with and without a data source", () => {
    // Arrange
    const contents = [
        "    [Theory]\n    [InlineData(1, 2)]\n    public void Adds(int a, int b)\n    {\n        Assert.Equal(a + b, Add(a, b));\n    }",
        "    [Theory]\n    public void Adds(int a, int b)\n    {\n        Assert.Equal(a + b, Add(a, b));\n    }",
    ].map((method) => `public class MathTests\n{\n${method}\n}`);

    // Act
    const found = contents.map((content) => scan(content));

    // Assert
    assert.deepEqual(
        found.map(([declaration]) => ({
            framework: declaration?.framework,
            dataSourceMissing: declaration?.dataSourceMissing,
        })),
        [
            { framework: "xunit", dataSourceMissing: false },
            { framework: "xunit", dataSourceMissing: true },
        ],
    );
});

test("reads a skip with its annotation reason", () => {
    // Arrange
    const content =
        '[Fact(Skip = "flaky until #12")]\n' +
        "public void Adds()\n{\n    Assert.Equal(1, 1);\n}";

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.skipped, true);
    assert.equal(declaration?.skipReason, "flaky until #12");
});

test("reads an ignore marker without a reason", () => {
    // Arrange
    const content =
        "[Test]\n[Ignore]\npublic void Adds()\n{\n    Assert.Equal(1, 1);\n}";

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.skipped, true);
    assert.equal(declaration?.skipReason, undefined);
});

test("leaves a method with no test attribute out", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        "    private int Add(int a, int b)\n    {\n        return a + b;\n    }\n}";

    // Act
    const declarations = scan(content);

    // Assert
    assert.deepEqual(declarations, []);
});

test("does not read a method declaration inside a block comment", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        "    /*\n    [Fact]\n    public void Fake()\n    {\n    }\n    */\n" +
        "    [Fact]\n    public void Real()\n    {\n        Assert.Equal(1, 1);\n    }\n}";

    // Act
    const declarations = scan(content);

    // Assert
    assert.deepEqual(
        declarations.map((declaration) => declaration.name),
        ["Real"],
    );
});

test("reads a method whose attributes span several lines", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        '    [Fact]\n    [Trait("area", "maths")]\n' +
        "    public void Adds()\n    {\n        Assert.Equal(1, 1);\n    }\n}";

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Adds");
    assert.equal(declaration?.skipped, false);
});

test("leaves an expression-bodied method without a body", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        "    [Fact]\n    public void Adds() => Assert.Equal(1, 1);\n" +
        "    [Fact]\n    public void Subtracts()\n    {\n        Assert.Equal(1, 1);\n    }\n}";

    // Act
    const declarations = scan(content);

    // Assert
    assert.equal(declarations.length, 2);
    assert.equal(declarations[0]?.body, null);
    assert.match(declarations[1]?.body ?? "", /Assert\.Equal/u);
});

test("does not read a commented-out attribute", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        "    // [Fact]\n    public void Helper()\n    {\n    }\n}";

    // Act
    const declarations = scan(content);

    // Assert
    assert.deepEqual(declarations, []);
});

test("does not treat a trait value as a skip", () => {
    // Arrange
    const content =
        "public class MathTests\n{\n" +
        '    [Fact]\n    [Trait("category", "Ignore")]\n' +
        "    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }\n}";

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.skipped, false);
});

test("reads an inline ignore reason", () => {
    // Arrange
    const content =
        '[Test]\n[Ignore("flaky until CI grid fixed")]\n' +
        "public void Adds()\n{\n    Assert.Equal(1, value);\n}";

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.skipped, true);
    assert.equal(declaration?.skipReason, "flaky until CI grid fixed");
});

test("reads an FsCheck property as an xunit declaration", () => {
    // Arrange
    const content = [
        "using FsCheck.Xunit;",
        "",
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Assert",
        "        original.ShouldNotBeNull();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.deepEqual(
        declaration === undefined
            ? null
            : {
                  name: declaration.name,
                  framework: declaration.framework,
                  line: declaration.line,
                  bodyLine: declaration.bodyLine,
                  property: declaration.property,
                  returnType: declaration.returnType,
              },
        {
            name: "RenderThenParse_ForAnyValidCustomer_RestoresOriginal",
            framework: "xunit",
            line: 6,
            bodyLine: 7,
            property: true,
            returnType: "void",
        },
    );
    assert.match(declaration?.maskedBody ?? "", /ShouldNotBeNull/u);
});

test("reads an FsCheck property whose attribute wraps across lines", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(",
        "        Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law(Customer customer)",
        "    {",
        "        customer.ShouldNotBeNull();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Law");
    assert.equal(declaration?.property, true);
    assert.equal(declaration?.line, 5);
});

test("does not read wrapped NUnit property metadata as an FsCheck property", () => {
    // Arrange
    const content = [
        "public class MathTests",
        "{",
        "    [Test]",
        "    [Property(",
        '        "Category",',
        '        "Slow")]',
        "    public void LabelledByMetadata()",
        "    {",
        "        Assert.Equal(1, 1);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.property, false);
    assert.equal(declaration?.framework, "nunit");
});

test("records a wrapped class attribute block", () => {
    // Arrange
    const content = [
        "[Properties(",
        "    Arbitrary = [typeof(CustomerArbitraries)])]",
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property]",
        "    public void Law(Customer customer)",
        "    {",
        "        customer.ShouldNotBeNull();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.container?.name, "CustomerXmlPropertyTests");
    assert.match(
        declaration?.container?.attributes ?? "",
        /Properties\(\s*Arbitrary/u,
    );
});

test("does not absorb a collection expression above a property", () => {
    // Arrange
    const content = [
        "public sealed class MathPropertyTests",
        "{",
        "    private static readonly int[] Values = [",
        "        1,",
        "        2,",
        "    ];",
        "    [Property]",
        "    public void Law(int value)",
        "    {",
        "        value.ShouldBe(value);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Law");
    assert.equal(declaration?.attributes, "[Property]");
    assert.equal(declaration?.line, 8);
});

test("does not absorb a collection expression whose bracket sits alone", () => {
    // Arrange
    const content = [
        "public sealed class MathPropertyTests",
        "{",
        "    private static readonly object[] Cases =",
        "    [",
        '        new { Skip = "flaky on CI" },',
        "    ];",
        "    [Property]",
        "    public void Law(int value)",
        "    {",
        "        value.ShouldBe(value);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Law");
    assert.equal(declaration?.attributes, "[Property]");
    assert.equal(declaration?.skipped, false);
});

test("does not read a plain method after a collection expression as a test", () => {
    // Arrange
    const content = [
        "public sealed class ScannerTests",
        "{",
        "    private static readonly string[] TestAttributes =",
        "    [",
        '        "[Fact]",',
        '        "[Theory]",',
        "    ];",
        "",
        "    public void ReadsFactAsTest() { }",
        "}",
    ].join("\n");

    // Act
    const declarations = scan(content);

    // Assert
    assert.deepEqual(declarations, []);
});

test("records the enclosing class and its attribute block", () => {
    // Arrange
    const content = [
        "[Properties(Arbitrary = [typeof(CustomerArbitraries)])]",
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property]",
        "    public void Law(Customer customer)",
        "    {",
        "        customer.ShouldNotBeNull();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.deepEqual(declaration?.container, {
        name: "CustomerXmlPropertyTests",
        attributes: "[Properties(Arbitrary = [typeof(CustomerArbitraries)])]",
    });
});

test("reads the innermost class as the container of a nested property", () => {
    // Arrange
    const content = [
        "public sealed class Outer",
        "{",
        "    public sealed class InnerPropertyTests",
        "    {",
        "        [Property]",
        "        public void Law(int value)",
        "        {",
        "            value.ShouldBe(value);",
        "        }",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.container?.name, "InnerPropertyTests");
});

test("does not read NUnit property metadata as an FsCheck property", () => {
    // Arrange
    const contents = [
        [
            "[Test]",
            '[Property("Category", "Slow")]',
            "public void Adds()",
            "{",
            "    Assert.Equal(1, 1);",
            "}",
        ].join("\n"),
        [
            '[Property("Category", "Slow")]',
            "public void Helper()",
            "{",
            "    Assert.Equal(1, 1);",
            "}",
        ].join("\n"),
    ];

    // Act
    const found = contents.map((content) => scan(content));

    // Assert
    assert.deepEqual(
        found.map(([declaration]) => ({
            framework: declaration?.framework,
            property: declaration?.property,
        })),
        [
            { framework: "nunit", property: false },
            { framework: undefined, property: undefined },
        ],
    );
});

test("leaves a class-level Properties attribute out of the declarations", () => {
    // Arrange
    const content = [
        "[Properties(Arbitrary = [typeof(CustomerArbitraries)])]",
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    public void Helper()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const declarations = scan(content);

    // Assert
    assert.deepEqual(declarations, []);
});

test("leaves an expression-bodied property without a body", () => {
    // Arrange
    const content = [
        "public sealed class MathPropertyTests",
        "{",
        "    [Property]",
        "    public bool Law(int value) => value == value;",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Law");
    assert.equal(declaration?.body, null);
});

test("leaves the container absent when the class braces never close", () => {
    // Arrange
    const content = [
        "public sealed class Broken",
        "{",
        "    [Property]",
        "    public void Law(int value)",
        "    {",
        "        value.ShouldBe(value);",
        "    }",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.name, "Law");
    assert.equal(declaration?.container, undefined);
});

test("a C# declaration is never focused", () => {
    // Arrange
    const content = [
        "public sealed class MathTests",
        "{",
        "    [Fact]",
        "    public void AddsTwoNumbers()",
        "    {",
        "        Assert.Equal(3, 1 + 2);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.focused, false);
});

test("recognises empty theory data across whitespace and generic variants", () => {
    // Arrange
    const empty = [
        "[]",
        "[ ]",
        "new TheoryData<int>()",
        "new  TheoryData<int> { }",
        "new TheoryData<int>  ( )",
        "new TheoryData()",
        "new TheoryData<int> {  }",
        "Array.Empty<int[]>()",
        "Array . Empty<int>()",
        "Array.Empty<int>( )",
        "Array.Empty<int> ( )",
        "Enumerable . Empty<string>()",
    ];

    // Act
    const empties = empty.map((expression) => isEmptyTheoryData(expression));

    // Assert
    assert.deepEqual(
        empties,
        empty.map(() => true),
    );
});

test("leaves populated theory data alone", () => {
    // Arrange
    const populated = ["[[]]", "[1]", "new TheoryData<int>([1])", "rows"];

    // Act
    const results = populated.map((expression) =>
        isEmptyTheoryData(expression),
    );

    // Assert
    assert.deepEqual(
        results,
        populated.map(() => false),
    );
});

test("reads a class head with repeated whitespace between modifiers", () => {
    // Arrange
    const content = [
        "public  static class  SpacedTests",
        "{",
        "    [Fact]",
        "    public void AddsTwoNumbers()",
        "    {",
        "        Assert.Equal(3, 1 + 2);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scan(content);

    // Assert
    assert.equal(declaration?.container?.name, "SpacedTests");
});

test("memberDataBody returns null for an expression with an unmatched closer", () => {
    // Act
    const body = memberDataBody({
        masked: "Data() => );",
        annotations: "[MemberData(nameof(Data))]",
    });

    // Assert
    assert.equal(body, null);
});

test("memberDataBody returns null for an expression with no semicolon", () => {
    // Act
    const body = memberDataBody({
        masked: "Data() => value",
        annotations: "[MemberData(nameof(Data))]",
    });

    // Assert
    assert.equal(body, null);
});

test("memberDataBody returns null for a member block with no return", () => {
    // Act
    const body = memberDataBody({
        masked: "Data() { var x = 1; }",
        annotations: "[MemberData(nameof(Data))]",
    });

    // Assert
    assert.equal(body, null);
});

test("memberDataBody returns null for a member call with no closing bracket", () => {
    // Act
    const body = memberDataBody({
        masked: "Data(",
        annotations: "[MemberData(nameof(Data))]",
    });

    // Assert
    assert.equal(body, null);
});

test("precedingAttributes reads a spaced target attribute", () => {
    // Arrange
    const content = [
        "[  return : MaybeNull ]",
        "public void Checks_ForAnyRow_Holds()",
        "{",
        "}",
    ].join("\n");

    // Act
    const block = precedingAttributes({
        content,
        masked: content,
        declarationLine: 2,
    });

    // Assert
    assert.equal(block.text, "[  return : MaybeNull ]");
    assert.equal(block.startLine, 1);
});

test("precedingAttributes returns no block when the declaration line is past the source", () => {
    // Arrange
    const content = "[Fact]\npublic void Checks()";

    // Act
    const block = precedingAttributes({
        content,
        masked: content,
        declarationLine: 5,
    });

    // Assert
    assert.deepEqual(block, { text: "", startLine: 5 });
});

test("precedingAttributes returns no block for an unclosed wrapped attribute", () => {
    // Arrange
    const content = ["    InlineData(1)]", "public void Checks()"].join("\n");

    // Act
    const block = precedingAttributes({
        content,
        masked: content,
        declarationLine: 2,
    });

    // Assert
    assert.equal(block.text, "");
});

test("precedingAttributes ignores a code line containing a bracket expression", () => {
    // Arrange
    const content = ["const x = [Fact];", "public void Helper() {}", "{"].join(
        "\n",
    );

    // Act
    const block = precedingAttributes({
        content,
        masked: content,
        declarationLine: 2,
    });

    // Assert
    assert.equal(block.text, "");
});

test("keeps attributes when comments and blank lines sit above the method", () => {
    // Arrange — both separators are legal between an attribute and its method.
    const contents = [
        [
            "public class Tests",
            "{",
            "    [Fact]",
            "    // the reason this is a test",
            "    public void Comments()",
            "    {",
            "    }",
            "}",
        ],
        [
            "public class Tests",
            "{",
            "    [Fact]",
            "",
            "    public void Blanks()",
            "    {",
            "    }",
            "}",
        ],
    ];

    // Act
    const attributes = contents.map(
        (lines) =>
            scanTestDeclarations({
                path: "Tests.cs",
                content: lines.join("\n"),
            })[0]?.attributes,
    );

    // Assert
    assert.deepEqual(attributes, ["[Fact]", "[Fact]"]);
});

test("caps an attribute block at sixteen lines", () => {
    // Arrange — seventeen attribute lines above one method.
    const attributes = Array.from(
        { length: 17 },
        (_value, index) => `    [InlineData(${index})]`,
    );
    const content = [
        "public class Tests",
        "{",
        "    [Theory]",
        ...attributes,
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    const lines = declaration?.attributes?.split("\n") ?? [];
    assert.equal(lines.length, 16);
    assert.equal(lines[0], "[InlineData(1)]");
});

test("a commented-out class head is not the container", () => {
    // Arrange
    const content = [
        "// public class Decoy",
        "public class RealTests",
        "{",
        "    [Fact]",
        "    public void AddsTwoNumbers()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.container?.name, "RealTests");
});

test("flags an empty field-initialised MemberData table", () => {
    // Arrange
    const content = [
        "public sealed class Tests",
        "{",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "",
        "    public static TheoryData<int> Mutations = [];",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("reads a wrapped attribute across comment and blank lines", () => {
    // Arrange — both separators sit inside one wrapped attribute block.
    const contents = [
        [
            "public class Tests",
            "{",
            "    [Theory,",
            "    // explains the row",
            "    InlineData(1)]",
            "    public void Checks(int value)",
            "    {",
            "    }",
            "}",
        ],
        [
            "public class Tests",
            "{",
            "    [Theory,",
            "",
            "    InlineData(1)]",
            "    public void Checks(int value)",
            "    {",
            "    }",
            "}",
        ],
    ];

    // Act
    const attributes = contents.map(
        (lines) =>
            scanTestDeclarations({
                path: "Tests.cs",
                content: lines.join("\n"),
            })[0]?.attributes,
    );

    // Assert
    assert.deepEqual(attributes, [
        "[Theory,\nInlineData(1)]",
        "[Theory,\nInlineData(1)]",
    ]);
});

test("reads method heads with spaced modifiers, generic returns and spaced names", () => {
    // Arrange
    const methods = [
        ["    public  static void Adds()", "    {", "    }"],
        [
            "    public async Task<int> Checks()",
            "    {",
            "        return 1;",
            "    }",
        ],
        ["    public void Adds  ()", "    {", "    }"],
        ["    public void Adds   (  )", "    {", "    }"],
    ];
    const contents = methods.map((method) =>
        ["public class T", "{", "    [Fact]", ...method, "}"].join("\n"),
    );

    // Act
    const names = contents.map(
        (content) => scanTestDeclarations({ path: "T.cs", content })[0]?.name,
    );

    // Assert
    assert.deepEqual(names, ["Adds", "Checks", "Adds", "Adds"]);
});

test("a commented-out method head does not become a declaration", () => {
    // Arrange
    const content = [
        "public class T",
        "{",
        "    [Fact]",
        "    // public void Decoy()",
        "    public void Real()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const names = scanTestDeclarations({
        path: "T.cs",
        content,
    }).map((declaration) => declaration.name);

    // Assert
    assert.deepEqual(names, ["Real"]);
});

test("NUnit metadata Property forms are not FsCheck laws", () => {
    // Arrange — spaced and verbatim-string forms of NUnit's metadata attribute.
    const forms = [
        '[ Property("Category", "Slow")]',
        '[Property ("Category", "Slow")]',
        '[Property(@"Category", "Slow")]',
    ];
    const contents = forms.map((form) =>
        [
            "public class T",
            "{",
            `    ${form}`,
            "    public void Checks()",
            "    {",
            "    }",
            "}",
        ].join("\n"),
    );

    // Act
    const properties = contents.map(
        (content) =>
            scanTestDeclarations({ path: "T.cs", content })[0]?.property,
    );

    // Assert
    assert.deepEqual(properties, [undefined, undefined, undefined]);
});

test("reads a test attribute with a space after the bracket", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [ Fact]",
        "    public void Checks()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.name, "Checks");
    assert.equal(declaration?.attributes, "[ Fact]");
});

test("reads a bare FsCheck Property with a space after the bracket", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [ Property]",
        "    public bool Law(int value) => value == value;",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.property, true);
});

test("a code line with an inline comment stops the attribute block", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [Fact]",
        "    const int value = 1; // inline comment",
        "    public void Checks()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const declarations = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.deepEqual(declarations, []);
});

test("reads an MSTest DataTestMethod", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [DataTestMethod]",
        "    [DataRow(1)]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.framework, "mstest");
});

test("reads a Skip reason with no space around the equals sign", () => {
    // Arrange
    const contents = ['    [Test, Skip="why"]', '    [Test, Skip= "why"]'].map(
        (attribute) =>
            [
                "public class Tests",
                "{",
                attribute,
                "    public void Checks()",
                "    {",
                "    }",
                "}",
            ].join("\n"),
    );

    // Act
    const reasons = contents.map(
        (content) =>
            scanTestDeclarations({ path: "Tests.cs", content })[0]?.skipReason,
    );

    // Assert
    assert.deepEqual(reasons, ["why", "why"]);
});

test("reads spaced NUnit Ignore forms", () => {
    // Arrange
    const contents = ['    [Ignore ("why")]', '    [Ignore( "why")]'].map(
        (attribute) =>
            [
                "public class Tests",
                "{",
                "    [Test]",
                attribute,
                "    public void Checks()",
                "    {",
                "    }",
                "}",
            ].join("\n"),
    );

    // Act
    const reasons = contents.map(
        (content) =>
            scanTestDeclarations({ path: "Tests.cs", content })[0]?.skipReason,
    );

    // Assert
    assert.deepEqual(reasons, ["why", "why"]);
});

test("reads a spaced MemberData nameof", () => {
    // Arrange
    const content = [
        "public sealed class Tests",
        "{",
        "    [Theory]",
        "    [MemberData( nameof(Mutations))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "",
        "    public static TheoryData<int> Mutations() => [];",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});

test("a bare Ignore marks the test skipped without a reason field", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [Test]",
        "    [Ignore]",
        "    public void Checks()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.skipped, true);
    assert.equal("skipReason" in (declaration ?? {}), false);
});

test("a fact without data attributes carries no data row count", () => {
    // Arrange
    const content = [
        "public class Tests",
        "{",
        "    [Fact]",
        "    public void Checks()",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("a dynamic data attribute wins over static rows", () => {
    // Arrange — both attribute kinds on one theory.
    const content = [
        "public sealed class Tests",
        "{",
        "    [Theory]",
        "    [InlineData(1)]",
        "    [MemberData(nameof(Mutations))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "",
        "    public static TheoryData<int> Mutations() => [];",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataRowCount, undefined);
});

test("a MemberType data source is not read from the same file", () => {
    // Arrange — no space after MemberType's equals sign.
    const content = [
        "public sealed class Tests",
        "{",
        "    [Theory]",
        "    [MemberData(nameof(Mutations), MemberType=typeof(Other))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "",
        "    public static TheoryData<int> Mutations() => [];",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, false);
});

test("reads a MemberData nameof with a space before the closing paren", () => {
    // Arrange
    const content = [
        "public sealed class Tests",
        "{",
        "    [Theory]",
        "    [MemberData(nameof(Mutations ))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "",
        "    public static TheoryData<int> Mutations() => [];",
        "}",
    ].join("\n");

    // Act
    const [declaration] = scanTestDeclarations({
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(declaration?.dataSourceMissing, true);
});
