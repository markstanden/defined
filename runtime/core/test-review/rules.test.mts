// Tests for core/test-review/rules.mts: the test-hygiene rule engine.
// Run: node --test runtime/core/test-review/rules.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { reviewTestSources as reviewAll } from "./rules.mts";

const NODE_IMPORT = 'import { it } from "node:test";\n';

/**
 * Findings for a rule-focused fixture, without the structure pair: those two
 * rules have their own tests, and a fixture built to exercise one rule should
 * not also need phase labels. The structure tests call `reviewAll` instead.
 */
function reviewTestSources(
    sources: Parameters<typeof reviewAll>[0],
): ReturnType<typeof reviewAll> {
    return reviewAll(sources).filter(
        (finding) =>
            finding.rule !== "missing-structure" &&
            finding.rule !== "multi-statement-act",
    );
}

/** One C# test method wrapped in a class; a `[Fact]` method sits at line 4. */
function xunitMethod(method: string): string {
    return `public class MathTests\n{\n${method}\n}`;
}

test("reports a focused test declaration with its marker", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: 'it.only("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.rule, "focused-test");
    assert.equal(findings[0]?.file, "a.test.ts");
    assert.equal(findings[0]?.line, 1);
    assert.match(findings[0]?.message ?? "", /it\.only/u);
});

test("stays silent when the declaration is not focused", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: 'test("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports every focused-suite marker", () => {
    // Arrange
    const markers = [
        'describe.only("suite", () => {});',
        'suite.only("suite", () => {});',
        'fdescribe("suite", () => {});',
        'fsuite("suite", () => {});',
    ];

    // Act
    const found = markers.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map(([finding]) =>
            finding === undefined
                ? null
                : {
                      rule: finding.rule,
                      file: finding.file,
                      line: finding.line,
                  },
        ),
        markers.map(() => ({
            rule: "focused-suite",
            file: "a.test.ts",
            line: 1,
        })),
    );
    assert.ok(
        found.every(([finding]) =>
            /every other suite/u.test(finding?.message ?? ""),
        ),
    );
});

test("does not report non-declaration focus-like occurrences", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content:
            'const text = "describe.only(";\n' +
            '// it.only("works")\n' +
            '/* describe.only("suite") */\n' +
            "builder.only(1);\n",
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings.length, 0);
});

test("reports the line the focused declaration sits on", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: '\n\ntest.only("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings[0]?.line, 3);
});

test("keeps scanning after an escaped quote inside a literal", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content:
            'const text = "a \\" it.only";\n' + 'test.only("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 2);
});

test("masks a multi-line template literal", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content:
            "const text = `describe.only(\n" +
            "still text`;\n" +
            'test.only("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 3);
});

test("masks a trailing escape to the end of the source", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: 'const text = "abc\\',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.equal(findings.length, 0);
});

test("orders findings by file, then line, then rule", () => {
    // Arrange
    const sources = [
        {
            path: "b.test.ts",
            content:
                'fdescribe("suite", () => {});\ntest.only("works", () => {});',
        },
        {
            path: "a.test.ts",
            content:
                'test.only("works", () => {}); fdescribe("suite", () => {});',
        },
    ];

    // Act
    const found = reviewTestSources(sources);

    // Assert
    assert.deepEqual(
        found.map(
            (finding) => `${finding.file}:${finding.line}:${finding.rule}`,
        ),
        [
            "a.test.ts:1:focused-suite",
            "a.test.ts:1:focused-test",
            "b.test.ts:1:focused-suite",
            "b.test.ts:2:focused-test",
        ],
    );
});

test("does not read a focus marker split across lines (documented ceiling)", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content:
            'it\n  .only("works", () => {});\n\ntest.only("next", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [4],
    );
});

test("reports a focused specify declaration at its line", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: '\nspecify.only("works", () => {});',
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "focused-test", line: 2 }],
    );
});

test("reports every unparked skip marker", () => {
    // Arrange
    const markers = ["it.skip", "test.todo", "specify.skip"];

    // Act
    const found = markers.map((marker) =>
        reviewTestSources([
            {
                path: "a.test.ts",
                content: `${NODE_IMPORT}${marker}("works", () => {});`,
            },
        ]),
    );

    // Assert
    assert.deepEqual(
        found.map(([finding]) => ({
            rule: finding?.rule,
            line: finding?.line,
        })),
        markers.map(() => ({ rule: "skipped-test", line: 2 })),
    );
    assert.match(found[0]?.[0]?.message ?? "", /it\.skip/u);
});

test("stays silent for each ticket shape beside a skip", () => {
    // Arrange
    const contents = [
        `// parked: #123\nit.skip("works", () => {});`,
        '// blocked on PROJ-42\nit.skip("works", () => {});',
        'it.skip("works #42", () => {});',
        `// see https://example.test/issues/7\nit.skip("works", () => {});`,
        '/* parked: #123 */\nit.skip("works", () => {});',
    ].map((body) => NODE_IMPORT + body);

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports a skip whose ticket sits beyond a blank line", () => {
    // Arrange
    const content = `${NODE_IMPORT}// parked: #123\n\nit.skip("works", () => {});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["skipped-test"],
    );
});

test("reports a literal compared with itself", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    expect(3).toBe(3);\n});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.rule, "literal-tautology");
    assert.equal(findings[0]?.line, 3);
    assert.match(findings[0]?.message ?? "", /same literal/u);
});

test("reports an expression compared with itself", () => {
    // Arrange
    const contents = [
        "expect(result).toBe(result);",
        "expect(result).toEqual(result);",
        "expect(response.body).toBe(response.body);",
    ].map((call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`);

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["literal-tautology"]),
    );
    assert.match(found[0]?.[0]?.message ?? "", /same expression/u);
});

test("reports one finding for a boolean literal compared with itself", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    expect(true).toBe(true);\n});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["literal-tautology"],
    );
});

test("leaves different operands alone", () => {
    // Arrange
    const contents = [
        "expect(actual).toBe(expected);",
        "expect(3).toBe(4);",
    ].map((call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`);

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports a tautology on the assertion's own line", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    const expected = 3;\n" +
        "    expect(3).toBe(3);\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [4],
    );
});

test("stays silent for a declaration with no delimited body", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", setup);`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports an assertion left in a line comment", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    // expect(result).toBe(1);\n" +
        "    expect(result).toBe(2);\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "commented-out-assertion", line: 3 }],
    );
    assert.match(findings[0]?.message ?? "", /expect\(result\)\.toBe\(1\)/u);
});

test("reports an assertion left in a block comment", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    /* expect(value).toBe(1); */\n" +
        "    expect(value).toBe(2);\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["commented-out-assertion"],
    );
});

test("does not report a comment-led line with no assertion call", () => {
    // Arrange
    const comments = [
        "// Act & Assert",
        "// expects the value to be normalised",
    ].map(
        (comment) =>
            `${NODE_IMPORT}it("works", () => {\n    ${comment}\n    expect(value).toBe(2);\n});`,
    );

    // Act
    const found = comments.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        comments.map(() => []),
    );
});

test("does not read an AAA label as a commented-out assertion", () => {
    // Arrange — "Assert (logging)" names the phase; the space before the
    // bracket makes it a label, not a dead call.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public void Sends()",
            "    {",
            "        // Arrange",
            "        Queue(new Message());",
            "        // Assert (logging)",
            "        _mock.Verify(l => l.Log(It.IsAny<string>()), Times.Once);",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "SenderTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("still reports a commented-out assertion with a member call", () => {
    // Arrange — the label exclusion must not hide a real dead assertion.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public void Adds()",
            "    {",
            "        // Assert.Equal(1, value);",
            "        Sut.Add(value);",
            "        Assert.Equal(2, Sut.Total);",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["commented-out-assertion"],
    );
});

test("does not read rule-like text inside a same-line fixture string", () => {
    // Arrange
    const contents = [
        '    const text = "expect(1).toBe(1);";',
        '    const fixture = "// expect(x).toBe(1);";',
    ].map(
        (line) =>
            `${NODE_IMPORT}it("works", () => {\n${line}\n    expect(value).toBe(1);\n});`,
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports a test whose body holds no assertion call", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => {\n    setup();\n});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "no-assertions", line: 2 }],
    );
    assert.match(findings[0]?.message ?? "", /works/u);
});

/** One xUnit theory whose body's only assertion-shaped call is the given one. */
function replayBody(call: string): string {
    return xunitMethod(
        [
            "    [Theory]",
            "    [MemberData(nameof(Seeds.All), MemberType = typeof(Seeds))]",
            "    public void Replays(SeedCase seed)",
            "    {",
            "        Property law = Prop.ForAll(Gen.Constant(1), value => value == value);",
            `        ${call}`,
            "    }",
        ].join("\n"),
    );
}

test("counts a throwing FsCheck check as an assertion", () => {
    // Arrange — only the ThrowOnFailure shapes throw, so only they assert.
    const contents = [
        "Check.One(Config.QuickThrowOnFailure, law);",
        "Check.QuickThrowOnFailure(law);",
    ].map(replayBody);

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "CustomerTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("does not count a non-throwing FsCheck check as an assertion", () => {
    // Arrange — Config.Quick prints a summary, so the test passes a failing law.
    const contents = [
        "Check.One(Config.Quick, law);",
        "Check.One(Config.Verbose, law);",
        "Check.Quick(law);",
    ].map(replayBody);

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "CustomerTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["no-assertions"]),
    );
});

test("counts a generic TestAssert helper as an assertion", () => {
    // Arrange — team helper types ending in Assert are assertion calls too.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public async Task Transforms()",
            "    {",
            "        var result = await Sut.Transform(input);",
            "        await TestAssert.CustomerXml(result);",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "CustomerTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("counts each assertion shape as an assertion", () => {
    // Arrange
    const calls = [
        "expect(value).toBe(1);",
        "assert.equal(value, 1);",
        "assertOk(value);",
        "shouldMatch(value);",
    ].map((call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`);

    // Act
    const found = calls.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        calls.map(() => []),
    );
});

test("does not count a lookalike call as an assertion", () => {
    // Arrange
    const calls = [
        "expected(value);",
        "assertion(value);",
        "shoulder(value);",
    ].map((call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`);

    // Act
    const found = calls.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        calls.map(() => ["no-assertions"]),
    );
});

test("does not report no-assertions for a computed table or a nested template", () => {
    // Arrange — both shapes were scanner false positives against the corpus.
    const contents = [
        `${NODE_IMPORT}test.each(items.filter((i) => i.href !== undefined))(
    "Interests render a link when href is set",
    async ({ href, testId }) => {
        expect(getHref(testId)).toBe(href);
    },
);`,
        `${NODE_IMPORT}it("writes the campaign", () => {
    write(join(dir, "campaign.json"), \`\${JSON.stringify({ path: \`arms/\${arm}/AGENTS.md\` })}\\n\`);
    assert.equal(result.ok, true);
});`,
    ];

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("leaves a skipped declaration to the skip defect", () => {
    // Arrange
    const contents = [
        `${NODE_IMPORT}it.skip("works", () => {});`,
        `${NODE_IMPORT}// parked: #123\nit.skip("works", () => {});`,
    ];

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        [["skipped-test"], []],
    );
});

test("does not report a declaration with no delimited body", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", setup);`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("counts an assertion nested inside a block", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    {\n" +
        "        expect(value).toBe(1);\n" +
        "    }\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports an unawaited rejects assertion at its statement line", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", async () => {\n` +
        "    const sut = build();\n" +
        "    expect(sut.run()).rejects.toThrow();\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "unawaited-async-assertion", line: 4 }],
    );
    assert.match(
        findings[0]?.message ?? "",
        /rejects\.toThrow|neither awaited nor returned/u,
    );
});

test("stays silent when the assertions await or return the call", () => {
    // Arrange
    const statements = [
        "await expect(sut.run()).rejects.toThrow();",
        "return expect(sut.run()).rejects.toThrow();",
    ].map(
        (statement) =>
            `${NODE_IMPORT}it("works", async () => {\n    ${statement}\n});`,
    );

    // Act
    const found = statements.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        statements.map(() => []),
    );
});

test("stays silent for an expression-arrow body", () => {
    // Arrange
    const content = `${NODE_IMPORT}it("works", () => expect(sut.run()).rejects.toThrow());`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("does not read a rejects assertion in a comment or string", () => {
    // Arrange
    const cases = [
        {
            line: "// expect(sut.run()).rejects.toThrow();",
            rules: ["commented-out-assertion"],
        },
        {
            line: 'const text = "expect(sut.run()).rejects.toThrow();";',
            rules: [],
        },
    ];

    // Act
    const found = cases.map((row) =>
        reviewTestSources([
            {
                path: "a.test.ts",
                content: `${NODE_IMPORT}it("works", () => {\n    ${row.line}\n    expect(value).toBe(1);\n});`,
            },
        ]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        cases.map((row) => row.rules),
    );
});

test("does not inherit an await from an earlier statement", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", async () => {\n` +
        "    await sut.ready();\n" +
        "    expect(sut.run()).rejects.toThrow();\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["unawaited-async-assertion"],
    );
});

test("reports an empty catch in a test body", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    expect(sut.ready).toBe(true);\n" +
        "    try {\n" +
        "        sut.run();\n" +
        "    } catch (error) {\n" +
        "    }\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "swallowed-exception", line: 6 }],
    );
    assert.match(findings[0]?.message ?? "", /catch \(error\)/u);
});

test("stays silent when the catch asserts or rethrows", () => {
    // Arrange
    const bodies = [
        "    } catch (error) {\n        expect(error).toBeDefined();\n    }",
        "    } catch (error) {\n        throw error;\n    }",
        "    } catch {\n        throw;\n    }",
    ].map(
        (body) =>
            `${NODE_IMPORT}it("works", () => {\n` +
            "    expect(sut.ready).toBe(true);\n" +
            "    try {\n" +
            "        sut.run();\n" +
            `${body}\n` +
            "});",
    );

    // Act
    const found = bodies.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => []),
    );
});

test("stays silent for a flag set in the catch and asserted afterwards", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    let threw = false;\n" +
        "    try {\n" +
        "        sut.run();\n" +
        "    } catch (error) {\n" +
        "        threw = true;\n" +
        "    }\n" +
        "    expect(threw).toBe(true);\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a flag whose name ends with a $", () => {
    // Arrange — `$` is a legal identifier character, and `\b` treats it as a
    // non-word character on both sides, so the flag scan and the name test
    // both need an identifier boundary rather than a word boundary.
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    let done$ = false;\n" +
        "    try {\n" +
        "        sut.run();\n" +
        "    } catch (error) {\n" +
        "        done$ = true;\n" +
        "    }\n" +
        "    expect(done$).toBe(true);\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a catch that only logs", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    expect(sut.ready).toBe(true);\n" +
        "    try {\n" +
        "        sut.run();\n" +
        "    } catch (error) {\n" +
        "        console.error(error);\n" +
        "    }\n" +
        "});";

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["swallowed-exception"],
    );
});

test("quotes a catch header without its opening brace", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    expect(sut.ready).toBe(true);\n" +
        "    try {\n" +
        "        sut.run();\n" +
        "    } catch (error) {\n" +
        "    }\n" +
        "});";

    // Act
    const [finding] = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.match(finding?.message ?? "", /"catch \(error\)"/u);
});

test("does not treat a promise catch callback as a catch block", () => {
    // Arrange
    const contents = [
        "    return sut.run().catch(() => {});",
        "    return sut.run().catch(function (error) { console.error(error); });",
    ].map(
        (line) =>
            `${NODE_IMPORT}it("works", () => {\n` +
            "    expect(sut.ready).toBe(true);\n" +
            `${line}\n` +
            "});",
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("does not read a catch block in a comment or string", () => {
    // Arrange
    const lines = [
        "// } catch (error) { }",
        'const text = "} catch (error) { }";',
    ].map(
        (line) =>
            `${NODE_IMPORT}it("works", () => {\n    ${line}\n    expect(value).toBe(1);\n});`,
    );

    // Act
    const found = lines.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        lines.map(() => []),
    );
});

test("keeps the lexical await read (documented ceilings)", () => {
    // Arrange
    const bodies = [
        "    const promise = expect(sut.run()).rejects.toThrow();\n    await promise;",
        "    const check = () => expect(sut.run()).rejects.toThrow();\n    await check();",
    ].map((body) => `${NODE_IMPORT}it("works", async () => {\n${body}\n});`);

    // Act
    const found = bodies.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        bodies.map(() => ["unawaited-async-assertion"]),
    );
});

test("reports a C# test whose body holds no assertion", () => {
    // Arrange
    const content = xunitMethod(
        "    [Fact]\n    public void Adds()\n    {\n        Setup();\n    }",
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "no-assertions", line: 4 }],
    );
});

test("counts each C# assertion shape as an assertion", () => {
    // Arrange
    const bodies = [
        "        Assert.Equal(1, value);",
        "        result.Should().Be(2);",
        "        Should.Throw<Exception>(() => Run());",
        "        mock.Verify(value);",
        "        AssertInvariants(engine);",
        "        Expect(Page).ToHaveTitleAsync(expectedTitle);",
        "        value.ShouldThrow<ArgumentException>();",
        "        result.ShouldBeOfType<UnauthorizedResult>();",
    ].map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = bodies.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => []),
    );
});

test("reports a theory with no data source", () => {
    // Arrange
    const content = xunitMethod(
        "    [Theory]\n    public void Adds(int a, int b)\n    {\n        Assert.Equal(a + b, Add(a, b));\n    }",
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => ({
            rule: finding.rule,
            line: finding.line,
        })),
        [{ rule: "theory-without-data", line: 4 }],
    );
    assert.match(findings[0]?.message ?? "", /zero cases/u);
});

test("reports an empty each table as a theory with no data", () => {
    // Arrange
    const content =
        NODE_IMPORT +
        'it.each([])("checks %s", (value) => {\n    assert.ok(value);\n});';

    // Act
    const findings = findingsOf(content, "theory-without-data");

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [2],
    );
    assert.match(findings[0]?.message ?? "", /zero cases/u);
});

test("reports an empty MemberData table as a theory with no data", () => {
    // Arrange
    const content = xunitMethod(
        [
            "    [Theory]",
            "    [MemberData(nameof(Mutations))]",
            "    public void Checks_ForAnyRow_Holds(MutationCase mutation)",
            "    {",
            "        Assert.True(mutation.Judge());",
            "    }",
            "",
            "    public static TheoryData<MutationCase> Mutations() => [];",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([
        { path: "MathTests.cs", content },
    ]).filter((finding) => finding.rule === "theory-without-data");

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [5],
    );
    assert.match(findings[0]?.message ?? "", /zero cases/u);
});

test("stays silent for a theory with inline data", () => {
    // Arrange
    const content = xunitMethod(
        "    [Theory]\n    [InlineData(1, 2)]\n    public void Adds(int a, int b)\n    {\n        Assert.Equal(a + b, Add(a, b));\n    }",
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a fact", () => {
    // Arrange
    const content = xunitMethod(
        "    [Fact]\n    public void Adds()\n    {\n        Assert.Equal(3, Add(1, 2));\n    }",
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("parks a C# skip with an annotation reason", () => {
    // Arrange
    const content = xunitMethod(
        '    [Fact(Skip = "flaky until #12")]\n    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }',
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a C# skip with no annotation reason", () => {
    // Arrange
    const contents = [
        xunitMethod(
            '    [Fact(Skip = "")]\n    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }',
        ),
        xunitMethod(
            "    [Test]\n    [Ignore]\n    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }",
        ),
        xunitMethod(
            '    // parked: #123\n    [Fact(Skip = "")]\n    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }',
        ),
        xunitMethod(
            '    [Test]\n    [Ignore("flaky until CI grid fixed")]\n    public void Adds()\n    {\n        Assert.Equal(1, value);\n    }',
        ),
    ];

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        [["skipped-test"], ["skipped-test"], [], []],
    );
});

test("reports a C# assertion of a literal against itself", () => {
    // Arrange
    const bodies = [
        "        Assert.Equal(3, 3);",
        "        Assert.True(true);",
    ].map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = bodies.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        bodies.map(() => ["literal-tautology"]),
    );
});

test("leaves different C# operands alone", () => {
    // Arrange
    const content = xunitMethod(
        "    [Fact]\n    public void Adds()\n    {\n        Assert.Equal(actual, expected);\n    }",
    );

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports an unawaited C# async assertion", () => {
    // Arrange
    const methods = [
        "        Assert.ThrowsAsync<ArgumentException>(() => Run());",
        "        await Assert.ThrowsAsync<ArgumentException>(() => Run());",
    ].map((line) =>
        xunitMethod(
            `    [Fact]\n    public async Task Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = methods.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        [["unawaited-async-assertion"], []],
    );
});

test("keeps the body after a regex bracket in view of the rules", () => {
    // Arrange — `\]` inside a pattern is a bracket in data, so it must not
    // close the delimited body before the live assertion.
    const content = [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        "",
        'test("pages beyond one page", async () => {',
        "    const { calls, client } = routeFetch([",
        "        [",
        "            /currentPage\\]=1/,",
        "            { items: [] },",
        "        ],",
        '        [/currentPage\\]=2/, { items: [{ sku: "tail-sku" }] }],',
        "    ]);",
        "    assert.deepEqual(calls, []);",
        "});",
        "",
    ].join("\n");

    // Act
    const findings = reviewTestSources([
        { path: "seed-runs.test.mts", content },
    ]);

    // Assert
    assert.deepEqual(findings, []);
});

test("quotes the raw source in an unawaited assertion message", () => {
    // Arrange — the message must read the original body, not its mask.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public async Task Throws()",
            "    {",
            '        Assert.ThrowsAsync<Exception>(async () => await Sut.Run("boom"));',
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "SendTests.cs", content }]);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /Sut\.Run\("boom"\)/u);
});

test("leaves a Moq ThrowsAsync setup alone", () => {
    // Arrange — Moq configuration, not an assertion: ThrowsAsync on a Setup
    // chain arranges mock behaviour and needs no await.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public async Task Sends()",
            "    {",
            '        _mock.Setup(s => s.SendAsync(It.IsAny<string>())).ThrowsAsync(new Exception("boom"));',
            "        await Assert.ThrowsAsync<Exception>(() => Sut.Run());",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "SenderTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

test("leaves a generic Moq Setup ThrowsAsync alone", () => {
    // Arrange — the generic and protected shapes carry the mock type between
    // Setup and its argument list, and are still mock configuration.
    const content = xunitMethod(
        [
            "    [Fact]",
            "    public async Task Sends()",
            "    {",
            "        _handler",
            "            .Protected()",
            "            .Setup<Task<HttpResponseMessage>>(",
            '                "SendAsync",',
            "                ItExpr.IsAny<HttpRequestMessage>(),",
            "                ItExpr.IsAny<CancellationToken>()",
            "            )",
            '            .ThrowsAsync(new HttpRequestException("down"));',
            "        await Assert.ThrowsAsync<Exception>(() => Sut.Run());",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([{ path: "HandlerTests.cs", content }]);

    // Assert
    assert.deepEqual(findings, []);
});

/** One node:test declaration whose body holds the given statement. */
function nodeTestBody(statement: string): string {
    return `import { test } from "node:test";\ntest("case", () => {\n    ${statement}\n});`;
}

/** One node:test declaration whose block body holds the given lines. */
function declaredBody(body: string): string {
    return `import { test } from "node:test";\ntest("case", () => {\n${body}\n});`;
}

/** Determinism rule ids, so a review list reads without structure noise. */
const DETERMINISM_IDS = new Set([
    "ambient-clock",
    "sleep",
    "randomness",
    "ambient-environment",
    "ambient-locale",
    "real-network",
    "real-filesystem",
    "process-spawn",
    "debug-output",
]);

/** The determinism rule ids a finding list holds, in report order. */
function reviewRulesOf(
    findings: ReturnType<typeof reviewTestSources>,
): string[] {
    return findings
        .map((finding) => finding.rule)
        .filter((rule) => DETERMINISM_IDS.has(rule));
}

test("reports every determinism rule on every surface", () => {
    // Arrange
    const cases = [
        ["ambient-clock", "const now = Date.now();"],
        ["sleep", "await sleep(5);"],
        ["randomness", "const value = Math.random();"],
        ["ambient-environment", "const shell = process.env.SHELL;"],
        ["ambient-locale", "const culture = CultureInfo.CurrentCulture;"],
        ["real-network", "await fetch(url);"],
        ["real-filesystem", "const text = fs.readFileSync(file);"],
        ["process-spawn", "spawn(command);"],
        ["debug-output", "console.log(value);"],
    ] as const;
    const sources = cases.map(([, statement]) => ({
        path: "a.test.ts",
        content: nodeTestBody(statement),
    }));

    // Act
    const found = sources.map((source) =>
        reviewRulesOf(reviewTestSources([source])),
    );

    // Assert
    assert.deepEqual(
        found,
        cases.map(([rule]) => [rule]),
    );
});

// Why use property here: each row is a distinct language spelling (a different
// API name or whitespace class), not a swept numeric range; a generator would
// have to invent third-party API names.
test("reports determinism spellings across whitespace variants", () => {
    // Arrange
    const cases = [
        ["ambient-clock", "const now = new Date ();"],
        ["sleep", "Thread.Sleep (5);"],
        ["sleep", "Thread.Sleep(5);"],
        ["sleep", "time.sleep(1);"],
        ["sleep", "sleep (1);"],
        ["randomness", "Guid.NewGuid();"],
        ["randomness", "UUID.randomUUID ();"],
        ["real-network", "await fetch (url);"],
        ["real-network", "http.Get(url);"],
        ["real-network", "axios.get(url);"],
        ["real-filesystem", "fs.readFile (file);"],
        ["real-filesystem", "fs.readFileSync(file);"],
        ["real-filesystem", "Path.GetTempPath();"],
        ["real-filesystem", "File.ReadAllText(file);"],
        ["process-spawn", "spawn (command);"],
        ["process-spawn", "execFile (command);"],
        ["process-spawn", "subprocess.run(command);"],
        ["debug-output", "console.log (value);"],
        ["debug-output", 'Debug.WriteLine("x");'],
        ["debug-output", 'Console.Write("x");'],
    ] as const;

    // Act
    const found = cases.map(([, statement]) =>
        reviewRulesOf(
            reviewTestSources([
                { path: "a.test.ts", content: declaredBody(statement) },
            ]),
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        cases.map(([rule]) => [rule]),
    );
});

test("reports the line and evidence of a determinism lead", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: nodeTestBody("const now = Date.now();"),
    };

    // Act
    const [finding] = reviewTestSources([source]).filter(
        (candidate) => candidate.rule === "ambient-clock",
    );

    // Assert
    assert.equal(finding?.line, 3);
    assert.match(finding?.message ?? "", /Date\.now\(/u);
    assert.match(finding?.message ?? "", /when the test ran/u);
});

test("does not report a determinism name quoted inside a string", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: nodeTestBody('const label = "Date.now()";'),
    };

    // Act
    const findings = reviewAll([source]);

    // Assert
    assert.deepEqual(reviewRulesOf(findings), []);
});

test("does not report a deterministically built date as ambient clock", () => {
    // Arrange — every shape pins the instant it carries, so the result cannot
    // depend on when the test ran:
    const expressions = [
        'new Date("2026-12-08T16:45:12.000Z")',
        "new Date(`2026-12-08T16:45:12.000Z`)",
        'Date.parse("2026-12-08T16:45:12.000Z")',
        "new Date(FIXED_INSTANT)",
    ];

    // Act
    const found = expressions.map((expression) =>
        reviewRulesOf(
            reviewTestSources([
                {
                    path: "a.test.ts",
                    content: nodeTestBody(`const value = ${expression};`),
                },
            ]),
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        expressions.map(() => []),
    );
});

test("reports an empty-argument Date as an ambient clock read", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: nodeTestBody("const now = new Date();"),
    };

    // Act
    const found = reviewRulesOf(reviewTestSources([source]));

    // Assert
    assert.deepEqual(found, ["ambient-clock"]);
});

test("reports performance.now as an ambient clock read", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: nodeTestBody("const elapsed = performance.now();"),
    };

    // Act
    const found = reviewRulesOf(reviewTestSources([source]));

    // Assert
    assert.deepEqual(found, ["ambient-clock"]);
});

/** The structure rule ids a finding list holds. */
function structureRulesOf(
    findings: ReturnType<typeof reviewTestSources>,
): string[] {
    return findings
        .map((finding) => finding.rule)
        .filter(
            (rule) =>
                rule === "missing-structure" || rule === "multi-statement-act",
        );
}

test("accepts a complete Arrange / Act / Assert set", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Arrange",
                "    const x = 1;",
                "    // Act",
                "    const y = x;",
                "    // Assert",
                "    assert.equal(y, 1);",
            ].join("\n"),
        ),
    };

    // Act
    const findings = reviewAll([source]);

    // Assert
    assert.deepEqual(structureRulesOf(findings), []);
});

test("accepts Act and Assert combined under every joiner", () => {
    // Arrange
    const joiners = ["&", "/", ",", " and ", "+"];
    const sources = joiners.map((joiner) => ({
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Arrange",
                "    const x = 1;",
                `    // Act${joiner}Assert`,
                "    assert.equal(x, 1);",
            ].join("\n"),
        ),
    }));

    // Act
    const found = sources.map((source) =>
        structureRulesOf(reviewAll([source])),
    );

    // Assert
    assert.deepEqual(
        found,
        joiners.map(() => []),
    );
});

test("reports a statement before the first label with arrange and callback remedies", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    const total = add(1, 2);",
                "    // Act",
                "    total;",
                "    // Assert",
                "    assert.equal(total, 3);",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(
        finding?.message ?? "",
        /found: act, assert; a statement precedes the first label/u,
    );
    assert.match(finding?.message ?? "", /add "\/\/ Arrange" for the setup/u);
    assert.match(
        finding?.message ?? "",
        /labels sit inside a helper callback, inline the body or label the helper call/u,
    );
    assert.doesNotMatch(finding?.message ?? "", /Act & Assert/u);
});

test("reports labels nested inside a helper callback", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    const run = () => {",
                "        // Act",
                "        const total = add(1, 2);",
                "        // Assert",
                "        assert.equal(total, 3);",
                "    };",
                "    run();",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(
        finding?.message ?? "",
        /labels sit inside a helper callback/u,
    );
});

test("accepts an Arrange label when a statement precedes it", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    const total = add(1, 2);",
                "    // Arrange",
                "    const expected = 3;",
                "    // Act",
                "    total;",
                "    // Assert",
                "    assert.equal(total, expected);",
            ].join("\n"),
        ),
    };

    // Act
    const found = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("a line with no statement before the first label needs no Arrange", () => {
    // Arrange
    const sources = ["", "    "].map((blank) => ({
        path: "a.test.ts",
        content: declaredBody(
            [
                blank,
                "    // Act",
                "    const total = add(1, 2);",
                "",
                "    // Assert",
                "    assert.equal(total, 3);",
            ].join("\n"),
        ),
    }));

    // Act
    const found = sources.map((source) =>
        structureRulesOf(reviewAll([source])),
    );

    // Assert
    assert.deepEqual(
        found,
        sources.map(() => []),
    );
});

test("an assert-only body is offered the combined Act & Assert label", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            ["    // Assert", "    assert.equal(add(1, 2), 3);"].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(
        finding?.message ?? "",
        /an assert-only body may label it "\/\/ Act & Assert"/u,
    );
});

test("a body with other phases is not offered the Act & Assert label", () => {
    // Arrange — an arrange-only body has no act or assert to combine.
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            ["    // Arrange", "    const total = add(1, 2);"].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert — the body is still reported, without the combined-label advice.
    assert.match(finding?.message ?? "", /found: arrange/u);
    assert.doesNotMatch(finding?.message ?? "", /Act & Assert/u);
});

test("does not accept Given / When / Then as a substitute", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Given",
                "    setup();",
                "    // When",
                "    act();",
                "    // Then",
                "    assert.ok(done);",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(finding?.message ?? "", /found: none/u);
});

test("does not count phase labels quoted inside a fixture string", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    const fixture = `",
                "    // Arrange",
                "    // Act",
                "    // Assert",
                "    `;",
                "    assert.ok(fixture);",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(finding?.message ?? "", /found: none/u);
});

test("reads phase labels past apostrophes in line and block comments", () => {
    // Arrange
    const prefixes = ["    // don't skip", "    /* don't skip */"];
    const sources = prefixes.map((prefix) => ({
        path: "a.test.ts",
        content: declaredBody(
            [
                prefix,
                "    // Arrange",
                "    const x = 1;",
                "    // Act",
                "    const y = x + 1;",
                "    // Assert",
                "    assert.equal(y, 2);",
            ].join("\n"),
        ),
    }));

    // Act
    const found = sources.map((source) =>
        structureRulesOf(reviewAll([source])),
    );

    // Assert
    assert.deepEqual(
        found,
        prefixes.map(() => []),
    );
});

test("reports the phase labels it found when the set is incomplete", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: `import { test } from "node:test";\ntest("adds numbers", () => {\n    // Arrange\n    const x = 1;\n    assert.equal(x, 1);\n});`,
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /"adds numbers"/u);
    assert.match(finding?.message ?? "", /found: arrange/u);
});

test("does not count an assertion call or a commented assertion as a label", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            ["    // Assert.Equal(1, 1)", "    Assert.Equal(1, 1);"].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "missing-structure",
    );

    // Assert
    assert.match(finding?.message ?? "", /found: none/u);
});

test("stays silent for a declaration with no delimited body", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: 'import { test } from "node:test";\ntest("no body", done);',
    };

    // Act
    const findings = reviewAll([source]);

    // Assert
    assert.deepEqual(structureRulesOf(findings), []);
});

test("reports a discrete act region with two statements", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Act",
                "    sut.Start();",
                "    sut.Stop();",
                "    // Assert",
                "    assert.ok(started);",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "multi-statement-act",
    );

    // Assert
    assert.equal(finding?.line, 3);
    assert.match(finding?.message ?? "", /region: Act; statements: 2/u);
});

test("reports a combined region with two statements", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Act & Assert",
                "    capture();",
                "    assert.equal(captured, 1);",
            ].join("\n"),
        ),
    };

    // Act
    const [finding] = reviewAll([source]).filter(
        (candidate) => candidate.rule === "multi-statement-act",
    );

    // Assert
    assert.equal(
        finding?.message,
        'test "case" act region (region: Act & Assert; statements: 2) holds more than one depth-0 statement: one statement is the expected shape — for a mutable call under "// Act & Assert", label the call "// Act" and its assertions "// Assert"; read-only assertions under "// Act & Assert" split into one test per behaviour',
    );
});

test("counts a multi-line act call as one statement", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: declaredBody(
            [
                "    // Act",
                "    const result = sut.Do(",
                "        arg,",
                "    );",
                "    // Assert",
                "    assert.equal(result, 1);",
            ].join("\n"),
        ),
    };

    // Act
    const findings = reviewAll([source]);

    // Assert
    assert.deepEqual(structureRulesOf(findings), []);
});

test("ignores statements nested in a lambda or loop body", () => {
    // Arrange
    const bodies = [
        [
            "    // Act & Assert",
            "    expect(() => {",
            "        a();",
            "        b();",
            "    }).not.toThrow();",
        ],
        [
            "    // Act",
            "    for (;;) {",
            "        a();",
            "        b();",
            "    }",
            "    // Assert",
            "    assert.ok(done);",
        ],
    ].map((lines) => declaredBody(lines.join("\n")));
    const sources = bodies.map((content) => ({
        path: "a.test.ts",
        content,
    }));

    // Act
    const found = sources.map((source) =>
        structureRulesOf(reviewAll([source])),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => []),
    );
});

test("stays silent for semicolonless bodies and assert-only regions", () => {
    // Arrange
    const bodies = [
        declaredBody(
            [
                "    # Act & Assert",
                "    result = sut.do()",
                "    assert result == 1",
            ].join("\n"),
        ),
        declaredBody(
            [
                "    // Act",
                "    sut.Do();",
                "    // Assert",
                "    assert.equal(a, 1);",
                "    assert.equal(b, 2);",
            ].join("\n"),
        ),
    ];
    const sources = bodies.map((content) => ({
        path: "a.test.ts",
        content,
    }));

    // Act
    const found = sources.map((source) =>
        reviewAll([source]).map((finding) => finding.rule),
    );

    // Assert
    assert.deepEqual(
        found.map((rules) =>
            rules.filter((rule) => rule === "multi-statement-act"),
        ),
        bodies.map(() => []),
    );
});

test("skips a single-expression arrow body entirely", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content:
            'import { test } from "node:test";\ntest("case", () => expect(add(1, 2)).toBe(3));',
    };

    // Act
    const findings = reviewAll([source]);

    // Assert
    assert.deepEqual(structureRulesOf(findings), []);
});

/** The findings one rule reports for a single declaration body. */
function findingsOf(
    content: string,
    rule: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === rule,
    );
}

test("reports an assertion inside a conditional block", () => {
    // Arrange
    const content = declaredBody(
        ["    if (result > 0) {", "        assert.ok(result);", "    }"].join(
            "\n",
        ),
    );

    // Act
    const [finding] = findingsOf(content, "conditional-assertion");

    // Assert
    assert.equal(finding?.line, 3);
    assert.match(finding?.message ?? "", /if \(result > 0\)/u);
    assert.match(finding?.message ?? "", /may never run/u);
});

test("stays silent when a conditional block holds no assertion", () => {
    // Arrange
    const content = declaredBody(
        ["    if (result > 0) {", "        count++;", "    }"].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "conditional-assertion");

    // Assert
    assert.deepEqual(findings, []);
});

test("reports an assertion inside a loop block", () => {
    // Arrange
    const content = declaredBody(
        [
            "    foreach (var item in items) {",
            "        Assert.Equal(1, item.Count);",
            "    }",
        ].join("\n"),
    );

    // Act
    const [finding] = findingsOf(content, "assertion-in-loop");

    // Assert
    assert.match(finding?.message ?? "", /foreach \(var item in items\)/u);
    assert.match(finding?.message ?? "", /only the first failure/u);
    assert.match(
        finding?.message ?? "",
        /split independent cases into separate tests/u,
    );
});

test("reports an assertion inside a forEach callback", () => {
    // Arrange
    const content = declaredBody(
        [
            "    items.forEach((item) => {",
            "        assert.ok(item);",
            "    });",
        ].join("\n"),
    );

    // Act
    const [finding] = findingsOf(content, "assertion-in-loop");

    // Assert
    assert.match(finding?.message ?? "", /"items\.forEach\(/u);
});

test("stays silent when a loop holds no assertion", () => {
    // Arrange
    const content = declaredBody(
        [
            "    foreach (var item in items) {",
            "        total += item.Count;",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "assertion-in-loop");

    // Assert
    assert.deepEqual(findings, []);
});

test("reports every braceless conditional assertion shape", () => {
    // Arrange
    const bodies = [
        "    if (isReady) Assert.True(ok);",
        "    if (isReady)\n        Assert.True(ok);",
        "    if ready: assert result == 1",
    ].map((body) => declaredBody(body));

    // Act
    const found = bodies.map((content) =>
        findingsOf(content, "conditional-assertion").map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => ["conditional-assertion"]),
    );
});

test("stays silent when a braceless conditional holds no assertion", () => {
    // Arrange
    const content = declaredBody("    if (isReady) cleanup();");

    // Act
    const findings = findingsOf(content, "conditional-assertion");

    // Assert
    assert.deepEqual(findings, []);
});

test("reports both branches asserting", () => {
    // Arrange
    const content = declaredBody(
        [
            "    if (isPremium) {",
            "        Assert.Equal(Tier.Premium, result);",
            "    } else {",
            "        Assert.Equal(Tier.Standard, result);",
            "    }",
        ].join("\n"),
    );

    // Act
    const [finding] = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.equal(finding?.line, 5);
    assert.match(finding?.message ?? "", /both branches assert/u);
    assert.match(finding?.message ?? "", /parameterised or split/u);
});

test("reports an asserting else under a non-asserting branch", () => {
    // Arrange
    const content = declaredBody(
        [
            "    if (verbose) {",
            "        Log(result);",
            "    } else {",
            "        Assert.Equal(1, result);",
            "    }",
        ].join("\n"),
    );

    // Act
    const [finding] = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.match(finding?.message ?? "", /else branch asserts/u);
});

test("stays silent when the else branch holds no assertion", () => {
    // Arrange
    const content = declaredBody(
        [
            "    if (ready) {",
            "        Assert.True(ok);",
            "    } else {",
            "        cleanup();",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.deepEqual(findings, []);
});

test("reports every braceless else assertion shape", () => {
    // Arrange
    const bodies = [
        ["    if (ok) Do();", "    else Assert.True(b);"],
        ["    if (ok) Assert.True(a);", "    else Assert.True(b);"],
    ].map((lines) => declaredBody(lines.join("\n")));

    // Act
    const found = bodies.map((content) =>
        findingsOf(content, "else-branch-assertion").map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => ["else-branch-assertion"]),
    );
});

test("reports the final else of an else-if chain once", () => {
    // Arrange
    const content = declaredBody(
        [
            "    if (a) {",
            "        Assert.Equal(1, x);",
            "    } else if (b) {",
            "        Assert.Equal(2, x);",
            "    } else {",
            "        Assert.Equal(3, x);",
            "    }",
        ].join("\n"),
    );

    // Act
    const found = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.deepEqual(
        found.map((finding) => finding.rule),
        ["else-branch-assertion"],
    );
});

test("reports two conditions joined in one boolean assertion", () => {
    // Arrange
    const content = declaredBody("    Assert.True(first == 1 && second == 2);");

    // Act
    const [finding] = findingsOf(content, "compound-assertion");

    // Assert
    assert.match(finding?.message ?? "", /first == 1/u);
    assert.match(finding?.message ?? "", /which condition broke/u);
});

test("reports every boolean assertion family", () => {
    // Arrange
    const bodies = [
        "Assert.That(first == 1 && second == 2, Is.True);",
        "Assert.False(ready || queued);",
        "Assert.IsTrue(a && b);",
        "Assert.IsFalse(a || b);",
        "assert(a && b);",
        "assert.ok(a || b);",
        "assertTrue(a && b);",
        "assertFalse(a || b);",
    ].map((body) => declaredBody(`    ${body}`));

    // Act
    const found = bodies.map((content) =>
        findingsOf(content, "compound-assertion").map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => ["compound-assertion"]),
    );
});

test("stays silent for a single boolean", () => {
    // Arrange
    const content = declaredBody("    Assert.True(ready);");

    // Act
    const findings = findingsOf(content, "compound-assertion");

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a property runner and a receiver-qualified assert", () => {
    // Arrange
    const bodies = [
        [
            "    fc.assert(",
            "        fc.property(fc.boolean(), fc.boolean(), (a, b) => {",
            "            return (a && b) === (a && b);",
            "        }),",
            "    );",
        ],
        ["    suite.assert(a && b);"],
        ["    t.assert(a && b);"],
    ].map((lines) => declaredBody(lines.join("\n")));

    // Act
    const found = bodies.map((content) =>
        findingsOf(content, "compound-assertion").map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        bodies.map(() => []),
    );
});

/** One node:test declaration with a note on the line above it. */
function notedTest(note: string, body: string): string {
    return `import { test } from "node:test";\n${note}\ntest("waits", () => {\n${body}\n});`;
}

/** A labelled body whose act is the given statement. */
function labelledBody(act: string): string {
    return [
        "    // Arrange",
        "    const started = 1;",
        "    // Act",
        `    ${act}`,
        "    // Assert",
        "    assert.ok(started);",
    ].join("\n");
}

test("a why-note suppresses its rule and is not itself a finding", () => {
    // Arrange
    const content = notedTest(
        "// Why use sleep here: the delay proves the polling loop gives up",
        labelledBody("await sleep(5);"),
    );

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        [],
    );
});

test("a defect is reported and its suppression attempt is a fault", () => {
    // Arrange
    const content = notedTest(
        "// Why use focused-test here: the focused run is intentional",
        "    // Act & Assert\n    assert.ok(true);",
    ).replace('test("waits"', 'test.only("waits"');

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert — the defect has no escape, and the note at its own line reports.
    assert.deepEqual(
        findings.map((finding) => [finding.rule, finding.line]),
        [
            ["suppression-note", 2],
            ["focused-test", 3],
        ],
    );
    assert.match(findings[0]?.message ?? "", /tries to suppress a defect/u);
});

test("a misspelt or wrong-case id suppresses nothing and reports", () => {
    // Arrange
    const notes = [
        "// Why use sleep-here: the delay proves the polling loop gives up",
        "// Why use Sleep here: the delay proves the polling loop gives up",
    ];
    const contents = notes.map((note) =>
        notedTest(note, labelledBody("await sleep(5);")),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]).map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        notes.map(() => ["suppression-note", "sleep"]),
    );
});

test("a vacuous reason reports and suppresses nothing", () => {
    // Arrange
    const content = notedTest(
        "// Why use sleep here: intentional",
        labelledBody("await sleep(5);"),
    );

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["suppression-note", "sleep"],
    );
});

test("notes naming an intent lead and the alias are accepted and inert", () => {
    // Arrange
    const notes = [
        "// Why use computed-title here: the title names the generated case",
        "// Why not use property here: rows are fixed boundary cases, not a law",
    ];
    const contents = notes.map((note) =>
        notedTest(note, labelledBody("assert.ok(started);")),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]).map(
            (finding) => finding.rule,
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        notes.map(() => []),
    );
});

test("a note separated by a blank line suppresses nothing", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use sleep here: the delay proves the polling loop gives up",
        "",
        'test("waits", () => {',
        labelledBody("await sleep(5);"),
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["sleep"],
    );
});

test("a note above one declaration does not suppress another", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use sleep here: the delay proves the polling loop gives up",
        'test("clean", () => {',
        labelledBody("assert.ok(started);"),
        "});",
        'test("waits", () => {',
        labelledBody("await sleep(5);"),
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["sleep"],
    );
});

/** One fc.assert over an integer domain, with the given options argument. */
function integerProperty(options: string): string {
    return declaredBody(
        `    fc.assert(fc.property(fc.integer(), (value) => value === value)${options});`,
    );
}

/** One C# FsCheck property attribute carrying the given Replay expression. */
function replayAttribute(expression: string): string {
    return [
        "public class MathTests",
        "{",
        `    [Property(Replay = ${expression})]`,
        "    public bool Roundtrips(int value) => value == value;",
        "}",
    ].join("\n");
}

/** One C# property attribute whose constructor assigns the given Replay. */
function replayConstructor(expression: string): string {
    return [
        "public sealed class ProjectPropertyAttribute : PropertyAttribute",
        "{",
        "    public ProjectPropertyAttribute()",
        "    {",
        `        Replay = ${expression};`,
        "    }",
        "}",
    ].join("\n");
}

/** A replay constructor with a why-note in the contiguous block above it. */
function replayConstructorWithNote(expression: string): string {
    return replayConstructor(expression).replace(
        "    {\n        Replay =",
        "    {\n        // Why use unrouted-property-seed here: the replay pins the reported counterexample\n        Replay =",
    );
}

/** The property-seed findings one source reports. */
function propertySeedFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "unrouted-property-seed",
    );
}

test("reports a numeric literal seed on an fc.assert options argument", () => {
    // Arrange
    const contents = [
        declaredBody(
            [
                "    fc.assert(",
                "        fc.property(fc.integer(), (value) => value === value),",
                "        { seed: 20261129 },",
                "    );",
            ].join("\n"),
        ),
        integerProperty(", { seed: 20_261_126 }"),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({ path: "a.test.ts", content }).map(
            (finding) => [finding.rule, finding.line],
        ),
    );

    // Assert
    assert.deepEqual(found, [
        [["unrouted-property-seed", 5]],
        [["unrouted-property-seed", 3]],
    ]);
});

test("stays silent when the property seed is not a literal", () => {
    // Arrange
    const contents = [
        integerProperty(", { seed: runnerSeed }"),
        integerProperty(", { seed: resolveSeed() }"),
        integerProperty(", { seed: PROPERTY_SEED }"),
        integerProperty(", options"),
        integerProperty(", { numRuns: 20, ...options }"),
        integerProperty(', { "seed": 20261129 }'),
        integerProperty(", { [key]: 20 }"),
        declaredBody("    fc.sample(fc.integer(), { seed: 42 });"),
        declaredBody("    const options = { seed: 42 };"),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({ path: "a.test.ts", content }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports an fc.assert with no seed option", () => {
    // Arrange
    const contents = [
        integerProperty(""),
        integerProperty(", { numRuns: 20 }"),
        integerProperty(", {}"),
        declaredBody(
            [
                "    fc.assert(",
                "        fc.property(fc.integer(), (value) => value === value),",
                "    );",
            ].join("\n"),
        ),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({ path: "a.test.ts", content }).map(
            (finding) => [finding.rule, finding.line],
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => [["unrouted-property-seed", 3]]),
    );
});

test("the missing-seed finding names the test and the route", () => {
    // Act
    const [finding] = propertySeedFindingsOf({
        path: "a.test.ts",
        content: integerProperty(""),
    });

    // Assert
    assert.match(finding?.message ?? "", /test "case"/u);
    assert.match(finding?.message ?? "", /seed: PROPERTY_SEED/u);
});

test("stays silent for a bare fc.assert outside a property declaration", () => {
    // Arrange — no fc.property in the body, so the declaration is not a law.
    const content = declaredBody("    fc.assert(property);");

    // Act
    const findings = propertySeedFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** One fast-check law over the given generator expression. */
function fastCheckLaw({
    factory = "fc.property",
    generator = "fc.integer()",
}: {
    factory?: string;
    generator?: string;
} = {}): string {
    return declaredBody(
        `    fc.assert(${factory}(${generator}, (value) => value === value), { seed: PROPERTY_SEED });`,
    );
}

/** The unnamed-generator findings one source reports. */
function unnamedGeneratorFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "unnamed-property-generator",
    );
}

test("reports an inline fast-check generator in a property law", () => {
    // Arrange
    const contents = [
        fastCheckLaw(),
        fastCheckLaw({ factory: "fc.asyncProperty", generator: "fc.string()" }),
        fastCheckLaw({
            generator: 'fc.oneof(sourceArbitrary, fc.constant(""))',
        }),
    ];

    // Act
    const found = contents.map((content) =>
        unnamedGeneratorFindingsOf({ path: "a.test.ts", content }).map(
            (finding) => [finding.rule, finding.line],
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => [["unnamed-property-generator", 3]]),
    );
});

test("stays silent for a named fast-check generator", () => {
    // Arrange
    const contents = [
        fastCheckLaw({ generator: "sourceArbitrary" }),
        fastCheckLaw({ generator: "sourceArbitrary()" }),
        fastCheckLaw({ generator: "resolveArbitrary(fc.integer())" }),
        declaredBody("    fc.sample(fc.integer(), { seed: PROPERTY_SEED });"),
    ];

    // Act
    const found = contents.map((content) =>
        unnamedGeneratorFindingsOf({ path: "a.test.ts", content }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("stays silent for a fast-check property built outside an assertion", () => {
    // Arrange
    const content =
        `${NODE_IMPORT}it("works", () => {\n` +
        "    const law = fc.property(fc.integer(), (value) => value === value);\n" +
        "    expect(law).toBeDefined();\n" +
        "});";

    // Act
    const findings = unnamedGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("the inline-generator finding names the generator", () => {
    // Act
    const [finding] = unnamedGeneratorFindingsOf({
        path: "a.test.ts",
        content: fastCheckLaw({ generator: "fc.integer()" }),
    });

    // Assert
    assert.match(finding?.message ?? "", /fc\.integer/u);
});

test("a why-note above the property call suppresses the unnamed-generator lead", () => {
    // Arrange
    const content = declaredBody(
        [
            "    // Why use unnamed-property-generator here: the one-primitive domain is the contract",
            "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        ].join("\n"),
    );

    // Act
    const findings = unnamedGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** The filtered-generator findings one source reports. */
function filteredGeneratorFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "filtered-property-generator",
    );
}

test("reports a fast-check generator filter at the filter line", () => {
    // Arrange
    const content = declaredBody(
        "    const positive = fc.integer({ max: 100 }).filter((n) => n > 0);",
    );

    // Act
    const [finding] = filteredGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(finding?.rule, "filtered-property-generator");
    assert.equal(finding?.line, 3);
    assert.match(finding?.message ?? "", /filters its domain/u);
});

test("reports a chained or multiline generator filter whose root is fc", () => {
    // Arrange
    const contents = [
        declaredBody(
            "    const even = fc.integer({ max: 100 }).map((n) => n * 2).filter((n) => n > 0);",
        ),
        declaredBody(
            [
                "    const positive = fc.integer({ max: 100 })",
                "        .filter((n) => n > 0);",
            ].join("\n"),
        ),
    ];

    // Act
    const found = contents.map((content) =>
        filteredGeneratorFindingsOf({ path: "a.test.ts", content }).map(
            (finding) => [finding.rule, finding.line],
        ),
    );

    // Assert
    assert.deepEqual(found, [
        [["filtered-property-generator", 3]],
        [["filtered-property-generator", 4]],
    ]);
});

test("stays silent for an array filter", () => {
    // Arrange
    const contents = [
        declaredBody("    const positives = items.filter((n) => n > 0);"),
        declaredBody(
            "    const expected = MUTATIONS.filter(({ expected }) => expected);",
        ),
        declaredBody("    const named = values.filter(Boolean);"),
    ];

    // Act
    const found = contents.map((content) =>
        filteredGeneratorFindingsOf({ path: "a.test.ts", content }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("stays silent for an fc.pre precondition in a law", () => {
    // Arrange
    const content = declaredBody(
        [
            "    fc.assert(",
            "        fc.property(fc.integer(), (n) => {",
            "            fc.pre(n > 0);",
            "            return n === n;",
            "        }),",
            "        { seed: PROPERTY_SEED },",
            "    );",
        ].join("\n"),
    );

    // Act
    const findings = filteredGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a filter inside a comment or a string", () => {
    // Arrange
    const content = declaredBody(
        [
            "    // fc.integer({ max: 100 }).filter((n) => n > 0)",
            '    const label = "fc.integer({ max: 100 }).filter((n) => n > 0)";',
            '    assert.ok(label !== "");',
        ].join("\n"),
    );

    // Act
    const findings = filteredGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the filter call suppresses the finding", () => {
    // Arrange
    const content = declaredBody(
        [
            "    // Why use filtered-property-generator here: the domain cannot be expressed by construction",
            "    const positive = fc.integer({ max: 100 }).filter((n) => n > 0);",
        ].join("\n"),
    );

    // Act
    const findings = filteredGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** `count` fast-check laws inside one node:test declaration. */
function oneLawBody(count: number): string {
    const law =
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });";
    return declaredBody(Array.from({ length: count }, () => law).join("\n"));
}

/** The one-law findings one source reports. */
function oneLawFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "property-one-law",
    );
}

test("reports two fast-check laws in one test declaration", () => {
    // Act
    const [finding] = oneLawFindingsOf({
        path: "a.test.ts",
        content: oneLawBody(2),
    });

    // Assert
    assert.equal(finding?.rule, "property-one-law");
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /2 fast-check laws/u);
});

test("reports one finding for three fast-check laws, not one per extra law", () => {
    // Act
    const findings = oneLawFindingsOf({
        path: "a.test.ts",
        content: oneLawBody(3),
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("stays silent at the one-law boundary", () => {
    // Act
    const findings = oneLawFindingsOf({
        path: "a.test.ts",
        content: oneLawBody(1),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when separate tests each state one law", () => {
    // Arrange
    const law =
        "    fc.assert(fc.property(fc.integer(), (value) => value >= 0), { seed: PROPERTY_SEED });";
    const content = [
        'import { test } from "node:test";',
        'test("first", () => {',
        law,
        "});",
        'test("second", () => {',
        law,
        "});",
    ].join("\n");

    // Act
    const findings = oneLawFindingsOf({ path: "a.test.ts", content });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the declaration suppresses the one-law finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use property-one-law here: the precondition and the law are one contract",
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value >= 0), { seed: PROPERTY_SEED });",
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = oneLawFindingsOf({ path: "a.test.ts", content });

    // Assert
    assert.deepEqual(findings, []);
});

/** The docblock findings one source reports. */
function docblockFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "property-docblock",
    );
}

test("reports a TypeScript law with no docblock summary", () => {
    // Act
    const [finding] = docblockFindingsOf({
        path: "a.property.test.ts",
        content: oneLawBody(1),
    });

    // Assert
    assert.equal(finding?.rule, "property-docblock");
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /no docblock summary/u);
});

test("stays silent for a contiguous JSDoc summary", () => {
    // Arrange
    const contents = [
        [
            'import { test } from "node:test";',
            "/** The documented law: every integer is preserved. */",
            'test("case", () => {',
            "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
            "});",
        ].join("\n"),
        [
            'import { test } from "node:test";',
            "/**",
            " * The documented law: every integer is preserved.",
            " */",
            'test("case", () => {',
            "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
            "});",
        ].join("\n"),
    ];

    // Act
    const found = contents.map((content) =>
        docblockFindingsOf({ path: "a.property.test.ts", content }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("does not accept a blank-separated docblock", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "/** The documented law: every integer is preserved. */",
        "",
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = docblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("does not accept a line comment as the docblock", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// The documented law: every integer is preserved.",
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = docblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note above the declaration suppresses the docblock finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use property-docblock here: the test name states the law and the domain",
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = docblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a non-property test", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'test("case", () => {',
        "    assert.equal(1, 1);",
        "});",
    ].join("\n");

    // Act
    const findings = docblockFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** The generator-docblock findings one source reports. */
function generatorDocblockFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) =>
            finding.rule === "property-docblock" &&
            finding.message.startsWith("generator "),
    );
}

test("reports a law's generator with no docblock at its declaration", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const [finding] = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /generator "sourceArbitrary"/u);
});

test("reports a generator whose name begins with a $", () => {
    // Arrange — `$sourceArbitrary` is a legal identifier, and `\b$` never
    // matches because both neighbours are non-word characters.
    const content = [
        'import { test } from "node:test";',
        "const $sourceArbitrary = fc.oneof(fc.integer());",
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    fc.assert(fc.property($sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const [finding] = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /generator "\$sourceArbitrary"/u);
});

test("stays silent for a generator with a contiguous JSDoc summary", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "/** The documented generator: one integer. */",
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("does not accept a line comment as the generator docblock", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// The documented generator: one integer.",
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note above the generator suppresses its docblock finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use property-docblock here: the generator's domain is one integer and the law states it",
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a generator once when two laws use it", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The first documented law: every integer is preserved. */",
        'test("first", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
        "/** The second documented law: every integer is preserved. */",
        'test("second", () => {',
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 2);
});

test("reports a generator used only by a sampling test", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "const sourceArbitrary = fc.oneof(fc.integer());",
        "/** The sampling test: one integer. */",
        'test("sample", () => {',
        "    fc.sample(sourceArbitrary, { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 2);
});

test("stays silent for a generator declared inside a test body", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "/** The documented law: every integer is preserved. */",
        'test("case", () => {',
        "    // Arrange",
        "    const localArbitrary = fc.oneof(fc.integer());",
        "    fc.assert(fc.property(localArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = generatorDocblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** The C# docblock findings one source reports. */
function csharpDocblockFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) =>
            finding.rule === "property-docblock" &&
            finding.message.includes("<summary>"),
    );
}

test("reports a C# law with no docblock summary above the attribute", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    [Property]",
        "    public void Law(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [finding] = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(finding?.line, 4);
    assert.match(finding?.message ?? "", /property "Law"/u);
    assert.match(finding?.message ?? "", /<summary>/u);
});

test("stays silent for a C# summary directly above the attribute", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <summary>",
        "    /// Every value is preserved.",
        "    /// </summary>",
        "    [Property]",
        "    public void Law(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a C# summary above multiple attribute lines", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <summary>Every value is preserved.</summary>",
        "    [Property]",
        "    [SomeMarker]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("does not accept a blank-separated C# summary", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <summary>Every value is preserved.</summary>",
        "",
        "    [Property]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("does not accept a C# class summary as the law summary", () => {
    // Arrange
    const content = [
        "/// <summary>The subject.</summary>",
        "public class MathPropertyTests",
        "{",
        "    [Property]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note above the C# attribute suppresses the docblock finding", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    // Why use property-docblock here: the law name states the domain and the boundary",
        "    [Property]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above a wrapped C# attribute suppresses the docblock finding", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    // Why use property-docblock here: the law name states the domain and the boundary",
        "    [Property(",
        "        Arbitrary = [typeof(object)])]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note between a single-line C# attribute and the signature suppresses", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    [Property]",
        "    // Why use property-docblock here: the law name states the domain and the boundary",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for NUnit metadata Property", () => {
    // Arrange
    const content = [
        "public class MathTests",
        "{",
        '    [Property("Category", "Slow")]',
        "    public void LabelledByMetadata() { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a C# expression-bodied law with no docblock summary", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    [Property]",
        "    public bool Law(int value) => value == value;",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 4);
});

test("reports a C# remarks-only docblock, which is not a summary", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <remarks>Not a summary.</remarks>",
        "    [Property]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /<summary>/u);
});

test("reports a C# law whose wrapped attribute has no summary", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    [Property(",
        "        Arbitrary = [typeof(object)])]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 5);
});

test("stays silent for a C# summary above a wrapped attribute", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <summary>Every value is preserved.</summary>",
        "    [Property(",
        "        Arbitrary = [typeof(object)])]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** The sampling findings one source reports. */
function samplingFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "property-sampling-missing",
    );
}

test("reports a property file with a law and no sampling test", () => {
    // Act
    const [finding] = samplingFindingsOf({
        path: "a.property.test.ts",
        content: oneLawBody(1),
    });

    // Assert
    assert.equal(finding?.rule, "property-sampling-missing");
    assert.equal(finding?.line, 2);
    assert.match(finding?.message ?? "", /no sampling test/u);
    assert.match(finding?.message ?? "", /boundary values are reachable/u);
});

test("the first property finding in a file names the expected property shape", () => {
    // Act
    const findings = reviewTestSources([
        { path: "a.property.test.ts", content: oneLawBody(1) },
    ]);

    // Assert
    const shape = findings.filter((finding) =>
        [
            "property-docblock",
            "property-sampling-missing",
            "property-one-law",
        ].includes(finding.rule),
    );
    assert.deepEqual(
        shape.map((finding) => finding.rule),
        ["property-docblock", "property-sampling-missing"],
    );
    assert.match(
        shape[0]?.message ?? "",
        / — expected property shape: a documented law \(docblock\), a named generator, a sampling test and a same-file canary$/u,
    );
    assert.doesNotMatch(shape[1]?.message ?? "", /expected property shape/u);
});

test("stays silent when the property file samples the generator", () => {
    // Arrange
    const content = declaredBody(
        [
            "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
            "    const samples = fc.sample(fc.integer(), { seed: PROPERTY_SEED, numRuns: 200 });",
            "    assert.equal(samples.length, 200);",
        ].join("\n"),
    );

    // Act
    const findings = samplingFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a law outside a property file", () => {
    // Act
    const findings = samplingFindingsOf({
        path: "a.test.ts",
        content: oneLawBody(1),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the first law suppresses the sampling finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use property-sampling-missing here: the primitive has no documented edge to sample",
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
    ].join("\n");

    // Act
    const findings = samplingFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("does not count fc.sample inside a comment or string", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'test("case", () => {',
        "    // fc.sample(fc.integer()) is the shape we mean",
        '    const note = "fc.sample(fc.integer())";',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "    assert.equal(note.length > 0, true);",
        "});",
    ].join("\n");

    // Act
    const findings = samplingFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("a JavaScript property gets the TypeScript canary rule, not the C# arbitrary rule", () => {
    // Act
    const findings = reviewTestSources([
        {
            path: "a.property.test.ts",
            content: fastCheckLaw({ generator: "sourceArbitrary" }),
        },
    ]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        [
            "property-canary-missing",
            "property-docblock",
            "property-sampling-missing",
        ],
    );
    assert.match(findings[0]?.message ?? "", /in this file/u);
});

/** One node:test source with the given parts, in order. */
function nodeSource(...parts: string[]): string {
    return `import { test } from "node:test";\nimport fc from "fast-check";\n\n${parts.join("\n\n")}`;
}

/** One node:test source without the fast-check import. */
function plainSource(...parts: string[]): string {
    return `import { test } from "node:test";\n\n${parts.join("\n\n")}`;
}

/** One named fast-check law over a named generator. */
function fastCheckLawNamed(name: string): string {
    return `test("${name}", () => {\n    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });\n});`;
}

/** One canary with a matrix (or none) and a body. */
function fastCheckCanary({
    name = "subject_WhenTheImplementationIsMutated_IsFalsified",
    matrix = [
        "const MUTATIONS = [",
        '    { because: "control", expected: true, judge: () => true },',
        '    { because: "mutant", expected: false, judge: () => false },',
        "];",
    ].join("\n"),
    body = "    const failed = MUTATIONS.filter(({ expected, judge }) => judge() !== expected).map(({ because }) => because);",
}: {
    name?: string;
    matrix?: string;
    body?: string;
} = {}): string {
    return `${matrix}\n\ntest("${name}", () => {\n${body}\n    assert.deepEqual(failed, []);\n});`;
}

/** The missing-canary findings in one source. */
function missingCanaryFindings(
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "property-canary-missing",
    );
}

/** The canary-shape findings in one source. */
function canaryShapeFindingsOf(
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "property-canary-shape",
    );
}

/** The control-row findings in one source. */
function controlRowFindingsOf(
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "property-canary-control-row",
    );
}

test("reports a TypeScript property law with no canary", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.deepEqual(
        findings.map((finding) => [finding.rule, finding.line]),
        [["property-canary-missing", 4]],
    );
    assert.match(findings[0]?.message ?? "", /first token/u);
});

test("a TypeScript canary covers its law family", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary(),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a canary for another family does not cover the law", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            name: "other_WhenTheImplementationIsMutated_IsFalsified",
        }),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("one canary covers every law in its family", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_A_Holds"),
        fastCheckLawNamed("subject_B_Holds"),
        fastCheckCanary(),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a missing canary reports once per family", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_A_Holds"),
        fastCheckLawNamed("subject_B_Holds"),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("the canary family ends at whitespace as well as an underscore", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject does work"),
        fastCheckCanary(),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note suppresses the missing canary", () => {
    // Arrange
    const content = nodeSource(
        [
            "// Why not use property-canary-missing here: the generator domain property asserts no SUT law",
            fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        ].join("\n"),
    );

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("an expected key tolerates space before the colon", () => {
    // Arrange — no const matrix, so only the inline scanner can read it.
    const rows = ["expected:true", "expected :true"];
    const contents = rows.map((row) =>
        nodeSource(
            fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
            fastCheckCanary({
                matrix: "",
                body: `    judge([{ because: "control", ${row}, verdict: true }]);`,
            }),
        ),
    );

    // Act
    const found = contents.map((content) => canaryShapeFindingsOf(content));

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a module-scope matrix tolerates spacing variants", () => {
    // Arrange
    const matrices = [
        [
            "const MUTATIONS: readonly MutationCase[] = [",
            '    { because: "control", expected: true, judge: () => true },',
            "];",
        ],
        [
            "const  MUTATIONS=[",
            '    { because: "control", expected: true, judge: () => true },',
            "];",
        ],
    ].map((matrix) => matrix.join("\n"));
    const contents = matrices.map((matrix) =>
        nodeSource(
            fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
            fastCheckCanary({ matrix }),
        ),
    );

    // Act
    const found = contents.map((content) => canaryShapeFindingsOf(content));

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports nothing for a compliant C# property class", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    private static bool ComposesToIdentity(Customer original)",
        "    {",
        "        Customer reparsed = CustomerXml.Parse(CustomerXml.Render(original));",
        "        return reparsed.Name == original.Name;",
        "    }",
        "",
        "    [Theory]",
        '    [InlineData("control", true)]',
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified(string because, bool expected)",
        "    {",
        "        // Act",
        "        bool restored = ComposesToIdentity(Original);",
        "",
        "        // Assert",
        "        restored.ShouldBe(expected);",
        "    }",
        "",
        "    /// <summary>Round-tripping any rendered customer restores its name.</summary>",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = ComposesToIdentity(original);",
        "",
        "        // Assert",
        "        restored.ShouldBeTrue();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = reviewTestSources([
        { path: "CustomerXmlPropertyTests.cs", content },
    ]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports nothing for a fully compliant property file", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'import fc from "fast-check";',
        "",
        "const MUTATIONS = [",
        '    { because: "control", expected: true, judge: () => true },',
        '    { because: "mutant", expected: false, judge: () => false },',
        "];",
        "",
        "/** The law: round-tripping any source value holds. */",
        'test("subject_ForAnyValue_HoldsTheLaw", () => {',
        "    // Act & Assert",
        "    fc.assert(fc.property(sourceArbitrary, (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
        "",
        "/** The canary: the law fails against a broken implementation. */",
        'test("subject_WhenTheImplementationIsMutated_IsFalsified", () => {',
        "    // Act",
        "    const failed = MUTATIONS.filter(",
        "        ({ expected, judge }) => judge() !== expected,",
        "    ).map(({ because }) => because);",
        "",
        "    // Assert",
        "    assert.deepEqual(failed, []);",
        "});",
        "",
        "/** Sampling: the generator reaches its documented edges. */",
        'test("subject_WhenSampled_ReachesTheDomainEdges", () => {',
        "    // Act",
        "    const samples = fc.sample(sourceArbitrary, { seed: PROPERTY_SEED, numRuns: 10 });",
        "",
        "    // Assert",
        "    assert.ok(samples.length > 0);",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([
        { path: "subject.property.test.mts", content },
    ]);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a TypeScript canary with no mutation matrix", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({ matrix: "", body: "    const failed = [];" }),
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /mutation matrix/u);
});

test("a module-scope matrix shapes the canary", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary(),
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("an inline matrix shapes the canary", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: "",
            body: '    const failed = [{ because: "control", expected: true, judge: () => true }].filter(({ expected, judge }) => judge() !== expected).map(({ because }) => because);',
        }),
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a TypeScript canary matrix with no control row", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: [
                "const MUTATIONS = [",
                '    { because: "mutant", expected: false, judge: () => false },',
                "];",
            ].join("\n"),
        }),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /control row/u);
    assert.match(findings[0]?.message ?? "", /matrix "MUTATIONS"/u);
});

test("a matrix constant whose name begins with a $ is read", () => {
    // Arrange — `$ROWS` is a legal TS identifier, and `\b$ROWS\b` never
    // matches: `$` is not a word character, so escaping alone is not enough.
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: [
                "const $ROWS = [",
                '    { because: "mutant", expected: false, judge: () => false },',
                "];",
            ].join("\n"),
            body: "    const failed = $ROWS.filter(({ expected, judge }) => judge() !== expected).map(({ because }) => because);",
        }),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /matrix "\$ROWS"/u);
});

test("an inline canary matrix with no control row is named inline", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: "",
            body: '    judge([{ because: "mutant", expected: false, verdict: false }]);',
        }),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /matrix "inline"/u);
});

test("a TypeScript canary matrix with a control row is silent", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary(),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a computed control verdict is not a literal control row", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: [
                "const MUTATIONS = [",
                '    { because: "control", expected: verdict, judge: () => true },',
                "];",
            ].join("\n"),
        }),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("a canary naming a computed const does not borrow a later matrix", () => {
    // Arrange — `failed` is computed; the later `OTHER` array is not its matrix.
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        fastCheckCanary({
            matrix: "",
            body: "    const failed = buildMutations();",
        }),
        'const OTHER = [{ because: "control", expected: true, judge: () => true }];',
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note suppresses the TypeScript canary shape", () => {
    // Arrange
    const canary = fastCheckCanary({
        matrix: "",
        body: "    const failed = [];",
    });
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        `// Why not use property-canary-shape here: the canary is a single-case probe\n${canary.trimStart()}`,
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note suppresses the TypeScript control-row lead", () => {
    // Arrange
    const canary = fastCheckCanary({
        matrix: [
            "const MUTATIONS = [",
            '    { because: "mutant", expected: false, judge: () => false },',
            "];",
        ].join("\n"),
    });
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        canary.replace(
            '\ntest("subject_When',
            '\n// Why not use property-canary-control-row here: the matrix deliberately has no control\ntest("subject_When',
        ),
    );

    // Act
    const findings = controlRowFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

/** One law whose property calls the given expression. */
function fastCheckLawCalling(
    call: string,
    name = "subject_ForAnyValue_HoldsTheLaw",
): string {
    return `test("${name}", () => {\n    fc.assert(fc.property(sourceArbitrary, (value) => ${call}), { seed: PROPERTY_SEED });\n});`;
}

/** The clause-name findings in one source. */
function clauseNameFindingsOf(
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "property-clause-name",
    );
}

/** The clause-coverage findings in one source. */
function clauseCoverageFindingsOf(
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "property-canary-clause-coverage",
    );
}

/** One module-scope boolean clause with the given name. */
function booleanClause(name: string): string {
    return [
        `function ${name}(value: number): boolean {`,
        "    return value === value;",
        "}",
    ].join("\n");
}

test("reports a TypeScript clause outside the vocabulary", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("roundTrips(value)"),
        booleanClause("roundTrips"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /roundTrips/u);
    assert.match(findings[0]?.message ?? "", /is\*/u);
});

test("judges a TypeScript clause whose name begins with a $", () => {
    // Arrange — `$roundTrips` is a legal identifier, and `\b$roundTrips\s*\(`
    // never matches, so the clause is invisible to the vocabulary rule.
    const content = nodeSource(
        fastCheckLawCalling("$roundTrips(value)"),
        booleanClause("$roundTrips"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /\$roundTrips/u);
});

test("accepts the camelCase clause vocabulary", () => {
    // Arrange
    const names = [
        "isGoodValue",
        "hasGoodValue",
        "composesToIdentityByParsing",
    ];
    const contents = names.map((name) =>
        nodeSource(fastCheckLawCalling(`${name}(value)`), booleanClause(name)),
    );

    // Act
    const found = contents.map((content) => clauseNameFindingsOf(content));

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a non-boolean fixture builder is not a clause", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("summaryOf(value)"),
        [
            "function summaryOf(value: number): number {",
            "    return value;",
            "}",
        ].join("\n"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a boolean helper no law calls is not a clause", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("value === value"),
        booleanClause("roundTrips"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a boolean function a law only references is not a clause", () => {
    // Arrange — the law uses the function as a value, not a call.
    const content = nodeSource(
        fastCheckLawCalling("roundTrips"),
        booleanClause("roundTrips"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the clause suppresses the clause-name rule", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("roundTrips(value)"),
        [
            "// Why not use property-clause-name here: the contract names the operation, not the property",
            booleanClause("roundTrips"),
        ].join("\n"),
    );

    // Act
    const findings = clauseNameFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a clause whose name begins with a $ that its canary never calls", () => {
    // Arrange — the law calls `$roundTrips`, but the canary matrix does not,
    // so the clause coverage rule must still find the call.
    const content = nodeSource(
        fastCheckLawCalling("$roundTrips(value)"),
        booleanClause("$roundTrips"),
        fastCheckCanary(),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("a clause called from a canary row is covered", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        booleanClause("hasGoodValue"),
        fastCheckCanary({
            matrix: [
                "const MUTATIONS = [",
                '    { because: "control", expected: true, judge: () => hasGoodValue(1) },',
                '    { because: "mutant", expected: false, judge: () => hasGoodValue(2) },',
                "];",
            ].join("\n"),
        }),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a clause the canary matrix never calls", () => {
    // Arrange — the runner body calls it; the matrix rows do not.
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        booleanClause("hasGoodValue"),
        fastCheckCanary({
            body: "    const used = hasGoodValue(1);\n    const failed = MUTATIONS.filter(({ expected, judge }) => judge() !== expected).map(({ because }) => because);",
        }),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /hasGoodValue/u);
});

test("reports every clause the canary matrix never calls, not only the first", () => {
    // Arrange — one law calls two clauses; the matrix rows call neither.
    const content = nodeSource(
        fastCheckLawCalling("isGoodValue(value) && hasGoodValue(value)"),
        booleanClause("isGoodValue"),
        booleanClause("hasGoodValue"),
        fastCheckCanary(),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(
        findings.map(
            (finding) => /clause "([^"]+)"/u.exec(finding.message)?.[1],
        ),
        ["isGoodValue", "hasGoodValue"],
    );
});

test("reports a clause once when two laws of a family call it", () => {
    // Arrange — both laws call the same clause; one report names it.
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        fastCheckLawCalling(
            "hasGoodValue(value)",
            "subject_ForAllInputs_HoldsTheLaw",
        ),
        booleanClause("hasGoodValue"),
        fastCheckCanary(),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [12],
        "the clause is reported at its own line, once",
    );
});

test("a missing canary leaves clause coverage to the missing rule", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        booleanClause("hasGoodValue"),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("an unreadable matrix leaves clause coverage to the shape rule", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        booleanClause("hasGoodValue"),
        fastCheckCanary({ matrix: "", body: "    const failed = [];" }),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the clause suppresses the coverage rule", () => {
    // Arrange
    const content = nodeSource(
        fastCheckLawCalling("hasGoodValue(value)"),
        [
            "// Why not use property-canary-clause-coverage here: the matrix deliberately leaves this clause alone",
            booleanClause("hasGoodValue"),
        ].join("\n"),
        fastCheckCanary(),
    );

    // Act
    const findings = clauseCoverageFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

/** One it.each table with the given row count. */
function itEachRows(rows: number, note = ""): string {
    const values = Array.from({ length: rows }, (_, index) => index + 1).join(
        ", ",
    );
    return `${note}it.each([${values}])("checks %i", (value) => {\n    assert.ok(value);\n});`;
}

/** One C# Theory with static rows and an optional [Property] law. */
function csharpTable({
    rows = 4,
    property = false,
}: {
    rows?: number;
    property?: boolean;
} = {}): string {
    return [
        property
            ? "public sealed class MathPropertyTests"
            : "public sealed class MathTests",
        "{",
        ...(property
            ? ["    [Property]", "    public void Law(int value) { }", ""]
            : []),
        "    [Theory]",
        ...Array.from(
            { length: rows },
            (_, index) => `    [InlineData(${index + 1})]`,
        ),
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");
}

/** The property-trigger findings for one source. */
function triggerFindingsFor(
    path: string,
    content: string,
): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "property-trigger-unmet",
    );
}

test("reports a four-row it.each table with no marker or note", () => {
    // Act
    const findings = triggerFindingsFor(
        "a.test.ts",
        plainSource(itEachRows(4)),
    );

    // Assert
    assert.deepEqual(
        findings.map((finding) => [finding.rule, finding.line]),
        [["property-trigger-unmet", 3]],
    );
    assert.equal(
        findings[0]?.message,
        "4 data rows: convert the sweep to a property, or put a why-note above the table (or loop) line saying why these rows are distinct cases",
    );
});

test("stays silent below four rows", () => {
    // Act
    const findings = triggerFindingsFor(
        "a.test.ts",
        plainSource(itEachRows(3)),
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("reports at five rows", () => {
    // Act
    const findings = triggerFindingsFor(
        "a.test.ts",
        plainSource(itEachRows(5)),
    );

    // Assert
    assert.equal(findings.length, 1);
});

test("stays silent when the file uses fc.assert elsewhere", () => {
    // Act
    const findings = triggerFindingsFor(
        "a.test.ts",
        plainSource(
            itEachRows(4),
            fastCheckLawNamed("law_ForAnyValue_HoldsTheLaw"),
        ),
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when the file imports fast-check", () => {
    // Arrange
    const content = `import { test } from "node:test";\nimport fc from "fast-check";\n\n${itEachRows(4)}`;

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a C# Theory with four InlineData rows", () => {
    // Act
    const findings = triggerFindingsFor("MathTests.cs", csharpTable());

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /4 data rows/u);
});

test("stays silent when a C# file holds a [Property] law", () => {
    // Act
    const findings = triggerFindingsFor(
        "MathTests.cs",
        csharpTable({ property: true }),
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a C# MemberData table", () => {
    // Arrange
    const content = [
        "public sealed class MathTests",
        "{",
        "    [Theory]",
        "    [MemberData(nameof(Rows))]",
        "    public void Checks(int value)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = triggerFindingsFor("MathTests.cs", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a computed it.each table", () => {
    // Arrange
    const content = `${NODE_IMPORT}it.each(cases)("checks %s", (value) => {\n    assert.ok(value);\n});`;

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a computed loop table", () => {
    // Arrange
    const content = plainSource(
        'for (const value of cases) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}',
    );

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a house why-note beside the table suppresses the trigger", () => {
    // Arrange
    const notes = [
        "Why not use property here: the rows are the documented status transitions",
        "Why not use property-trigger-unmet here: the rows are the documented status transitions",
    ];
    const contents = notes.map((note) =>
        plainSource(`${`// ${note}`}\n${itEachRows(4)}`),
    );

    // Act
    const found = contents.map((content) =>
        triggerFindingsFor("a.test.ts", content),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a loop table reports at the loop line", () => {
    // Arrange
    const content = plainSource(
        'for (const value of [1, 2, 3, 4]) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}',
    );

    // Act
    const [finding] = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.equal(finding?.line, 3);
    assert.equal(
        finding?.message,
        "4 data rows: convert the sweep to a property, or put a why-note above the table (or loop) line saying why these rows are distinct cases",
    );
});

test("a why-note above the loop table suppresses the trigger", () => {
    // Arrange
    const content = plainSource(
        '// Why not use property here: the rows are the documented loop cases\nfor (const value of [1, 2, 3, 4]) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}',
    );

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("a same-file named table loop reports at the table line", () => {
    // Arrange
    const content = plainSource(
        'const ROWS = [1, 2, 3, 4];\nfor (const value of ROWS) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}',
    );

    // Act
    const [finding] = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.equal(finding?.line, 3);
    assert.match(finding?.message ?? "", /4 data rows/u);
});

test("a why-note above a named table loop suppresses the trigger", () => {
    // Arrange
    const content = plainSource(
        '// Why not use property here: the named rows are the documented cases\nconst ROWS = [1, 2, 3, 4];\nfor (const value of ROWS) {\n    it("checks", () => {\n        assert.ok(value);\n    });\n}',
    );

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a frozen C# replay literal at its line", () => {
    // Arrange
    const path = "MathTests.cs";
    const content = replayAttribute('"20261126,99"');

    // Act
    const findings = propertySeedFindingsOf({ path, content });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.rule, "unrouted-property-seed");
    assert.equal(findings[0]?.line, 3);
    assert.match(findings[0]?.message ?? "", /frozen FsCheck replay/u);
    assert.match(findings[0]?.message ?? "", /20261126,99/u);
    assert.match(findings[0]?.message ?? "", /per-class ledger/u);
});

test("reads an escaped quote inside a replay literal", () => {
    // Arrange
    const path = "MathTests.cs";
    const content = replayAttribute(String.raw`"20261126,9\"9"`);

    // Act
    const findings = propertySeedFindingsOf({ path, content });

    // Assert
    assert.equal(findings.length, 1);
    assert.ok((findings[0]?.message ?? "").includes(String.raw`20261126,9\"9`));
});

test("stays silent for a replay literal that never closes on its line", () => {
    // Arrange — the value runs to a newline, so it is not a readable literal.
    const content = [
        "public class MathTests",
        "{",
        '    [Property(Replay = "20261126,1',
        '")]',
        "    public bool Roundtrips(int value) => value == value;",
        "}",
    ].join("\n");

    // Act
    const findings = propertySeedFindingsOf({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a replay literal that runs to end of file", () => {
    // Arrange — no newline and no closing quote, so the value cannot be read.
    const content = [
        "public class MathTests",
        "{",
        '    [Property(Replay = "20261126,1',
    ].join("\n");

    // Act
    const findings = propertySeedFindingsOf({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for an interpolated C# replay with an odd literal tail", () => {
    // Arrange
    const contents = [
        replayConstructor('$"{seed},1"'),
        replayConstructor('$"{seed},11400714819323198485"'),
        replayConstructor('$"{seed},{gamma}"'),
        replayConstructor("PropertySeed.Resolve()"),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({
            path: "ProjectPropertyAttribute.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports a C# replay whose gamma is even once, naming the gamma", () => {
    // Arrange
    const contents = [
        replayAttribute('"20261126,100"'),
        replayConstructor('$"{seed},100"'),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({
            path: "ProjectPropertyAttribute.cs",
            content,
        }).map(
            (finding) => [finding.rule, finding.line, finding.message] as const,
        ),
    );

    // Assert
    assert.deepEqual(
        found.map((rows) => rows.map(([rule, line]) => [rule, line])),
        [[["unrouted-property-seed", 3]], [["unrouted-property-seed", 5]]],
    );
    assert.ok(
        found.flat().every(([, , message]) => /even gamma/u.test(message)),
    );
    assert.ok(found.flat().every(([, , message]) => /100/u.test(message)));
});

test("reports the property-seed lead on every surface", () => {
    // Arrange
    const source = {
        path: "a.test.ts",
        content: integerProperty(", { seed: 20261129 }"),
    };

    // Act
    const findings = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        findings
            .map((finding) => finding.rule)
            .filter((rule) => rule === "unrouted-property-seed"),
        ["unrouted-property-seed"],
    );
});

test("a why-note suppresses the property-seed lead above its declaration", () => {
    // Arrange
    const sources = [
        {
            path: "a.test.ts",
            content: notedTest(
                "// Why use unrouted-property-seed here: the replay pins the reported counterexample",
                "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: 20261129 });",
            ),
        },
        {
            path: "a.test.ts",
            content: notedTest(
                "// Why use unrouted-property-seed here: the framework's own smoke property is not a law",
                "    fc.assert(fc.property(fc.integer(), (value) => value === value));",
            ),
        },
        {
            path: "ProjectPropertyAttribute.cs",
            content: replayConstructorWithNote('"20261126,100"'),
        },
    ];

    // Act
    const found = sources.map((source) => propertySeedFindingsOf(source));

    // Assert
    assert.deepEqual(
        found,
        sources.map(() => []),
    );
});

/** One Replay assignment through a same-file constant declaration. */
function replayFromConstant({
    declaration,
    assignment,
}: {
    declaration: string;
    assignment: string;
}): string {
    return [
        "public sealed class ProjectPropertyAttribute : PropertyAttribute",
        "{",
        `    ${declaration}`,
        "",
        "    public ProjectPropertyAttribute()",
        "    {",
        `        Replay = ${assignment};`,
        "    }",
        "}",
    ].join("\n");
}

test("reports an even gamma routed through a same-file constant", () => {
    // Arrange
    const declarations = [
        'private const string Pin = "20261126,100";',
        'private static readonly string Pin = "20261126,100";',
    ];
    const contents = declarations.map((declaration) =>
        replayFromConstant({ declaration, assignment: "Pin" }),
    );

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({
            path: "ProjectPropertyAttribute.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((rows) => rows.map((row) => [row.rule, row.line])),
        contents.map(() => [["unrouted-property-seed", 7]]),
    );
    const messages = found.flatMap((rows) => rows.map((row) => row.message));
    assert.ok(messages.every((message) => /even gamma/u.test(message)));
    assert.ok(messages.every((message) => /20261126,100/u.test(message)));
});

test("reports an odd-gamma constant replay as a frozen replay", () => {
    // Arrange
    const content = replayFromConstant({
        declaration: 'private const string Pin = "20261126,1";',
        assignment: "Pin",
    });

    // Act
    const [finding] = propertySeedFindingsOf({
        path: "ProjectPropertyAttribute.cs",
        content,
    });

    // Assert
    assert.equal(finding?.line, 7);
    assert.match(finding?.message ?? "", /frozen FsCheck replay/u);
    assert.match(finding?.message ?? "", /20261126,1/u);
});

test("resolves a same-file constant through its type name", () => {
    // Arrange
    const content = [
        "internal static class Seeds",
        "{",
        '    public const string Pin = "20261126,100";',
        "}",
        "",
        "public sealed class ProjectPropertyAttribute : PropertyAttribute",
        "{",
        "    public ProjectPropertyAttribute()",
        "    {",
        "        Replay = Seeds.Pin;",
        "    }",
        "}",
    ].join("\n");

    // Act
    const [finding] = propertySeedFindingsOf({
        path: "ProjectPropertyAttribute.cs",
        content,
    });

    // Assert
    assert.equal(finding?.line, 10);
    assert.match(finding?.message ?? "", /even gamma/u);
    assert.match(finding?.message ?? "", /20261126,100/u);
});

test("stays silent when the replay identifier cannot be resolved in the file", () => {
    // Arrange
    const contents = [
        replayFromConstant({
            declaration: "// no constant here",
            assignment: "ImportedPin",
        }),
        replayFromConstant({
            declaration: "private const int Pin = 20261126;",
            assignment: "Pin",
        }),
    ];

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({
            path: "ProjectPropertyAttribute.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

/** One C# method wrapped in a property-test class; the method sits at line 4. */
function xunitProperty(method: string): string {
    return `public sealed class MathPropertyTests\n{\n${method}\n}`;
}

test("reports a void property whose body makes no assertion", () => {
    // Arrange
    const content = xunitProperty(
        [
            "    [Property]",
            "    public void Doubles_ForAnyInteger_ProducesAnEvenValue(int value)",
            "    {",
            "        int doubled = value * 2;",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([
        { path: "MathPropertyTests.cs", content },
    ]).filter((finding) => finding.rule === "no-assertions");

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 4);
    assert.match(
        findings[0]?.message ?? "",
        /Doubles_ForAnyInteger_ProducesAnEvenValue/u,
    );
});

test("exempts a Property-returning body from no-assertions", () => {
    // Arrange
    const content = xunitProperty(
        [
            "    [Property(Arbitrary = [typeof(MathArbitraries)])]",
            "    public void Doubles_ForAnyInteger_ProducesAnEvenValue(int value)",
            "    {",
            "        int doubled = value * 2;",
            "    }",
            "",
            "    [Property(Arbitrary = [typeof(MathArbitraries)])]",
            "    public Property Doubles_WhenEvaluated_HoldsTheParityLaw(int value)",
            "    {",
            "        return (value * 2 % 2 == 0).ToProperty();",
            "    }",
            "",
            "    [Property(Arbitrary = [typeof(MathArbitraries)])]",
            "    public FsCheck.Property Doubles_WhenQualified_HoldsTheParityLaw(int value)",
            "    {",
            "        return (value * 2 % 2 == 0).ToProperty();",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = reviewTestSources([
        { path: "MathPropertyTests.cs", content },
    ]).filter((finding) => finding.rule === "no-assertions");

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.message.match(/"([^"]+)"/u)?.[1]),
        ["Doubles_ForAnyInteger_ProducesAnEvenValue"],
    );
});

/** A property whose body sleeps: a review-tier determinism lead. */
function sleepingPropertySource() {
    return {
        path: "MathPropertyTests.cs",
        content: xunitProperty(
            [
                "    [Property]",
                "    public void Waits_ForAnyInteger_ReturnsTheSameValue(int value)",
                "    {",
                "        Thread.Sleep(10);",
                "        value.ShouldBe(value);",
                "    }",
            ].join("\n"),
        ),
    };
}

test("reports a property body's determinism lead", () => {
    // Arrange
    const source = sleepingPropertySource();

    // Act
    const reviewed = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        reviewed
            .map((finding) => finding.rule)
            .filter((rule) => rule === "sleep"),
        ["sleep"],
    );
});

/** A property class holding one law, without a canary. */
const UNCANNED_LAW = [
    "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
    "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
    "    {",
    "        // Act",
    "        Customer reparsed = CustomerXml.Parse(CustomerXml.Render(original));",
    "",
    "        // Assert",
    "        reparsed.ShouldBe(original);",
    "    }",
].join("\n");

/** The canary findings one source reports in review mode. */
function canaryFindingsOf({
    path,
    content,
}: {
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === "property-canary-missing",
    );
}

test("reports a property class with no falsifiability canary", () => {
    // Arrange
    const content = `public sealed class CustomerXmlPropertyTests\n{\n${UNCANNED_LAW}\n}`;

    // Act
    const findings = canaryFindingsOf({
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 4);
    assert.match(findings[0]?.message ?? "", /CustomerXmlPropertyTests/u);
    assert.match(
        findings[0]?.message ?? "",
        /RenderThenParse_WhenTheImplementationIsMutated_IsFalsified/u,
    );
    assert.match(findings[0]?.message ?? "", /first token/u);
});

test("stays silent when the property class holds a canary", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        UNCANNED_LAW,
        "",
        "    [Fact]",
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified()",
        "    {",
        "        // Act",
        "        bool restored = RoundTrips(CustomerXml.Render, CustomerXml.Parse);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue("the control holds");',
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = canaryFindingsOf({
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("accepts one canary shared by the class's laws", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        UNCANNED_LAW,
        "",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyParsedCustomer_KeepsTheName(Customer original)",
        "    {",
        "        // Act",
        "        Customer reparsed = CustomerXml.Parse(CustomerXml.Render(original));",
        "",
        "        // Assert",
        "        reparsed.Name.ShouldBe(original.Name);",
        "    }",
        "",
        "    [Fact]",
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified()",
        "    {",
        "        // Act",
        "        bool restored = RoundTrips(CustomerXml.Render, CustomerXml.Parse);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue("the control holds");',
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = canaryFindingsOf({
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a property whose class holds its canary in another class", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        UNCANNED_LAW,
        "}",
        "",
        "public sealed class RoundTripPropertyTests",
        "{",
        "    [Fact]",
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified()",
        "    {",
        "        // Act",
        "        bool restored = RoundTrips(CustomerXml.Render, CustomerXml.Parse);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue("the control holds");',
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = canaryFindingsOf({
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [4],
    );
});

test("reports the missing canary on every surface", () => {
    // Arrange
    const source = {
        path: "CustomerXmlPropertyTests.cs",
        content: `public sealed class CustomerXmlPropertyTests\n{\n${UNCANNED_LAW}\n}`,
    };

    // Act
    const reviewed = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        reviewed
            .map((finding) => finding.rule)
            .filter((rule) => rule === "property-canary-missing"),
        ["property-canary-missing"],
    );
});

test("a why-note suppresses the missing-canary lead for one law", () => {
    // Arrange
    const content = [
        "public sealed class ExpiryWindowPropertyTests",
        "{",
        "    // Why not use property-canary-missing here: the generator domain property asserts no SUT law",
        "    [Property(Arbitrary = [typeof(ExpiryWindowArbitraries)])]",
        "    public void ExpiryWindow_WhenAnyDateIsGenerated_StaysInsideTheDomain(DateOnly today)",
        "    {",
        "        // Act",
        "        DateOnly windowStart = ExpiryDates.Window(today, 1).Start;",
        "",
        "        // Assert",
        "        windowStart.ShouldBeGreaterThanOrEqualTo(new DateOnly(2000, 1, 1));",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = canaryFindingsOf({
        path: "ExpiryWindowPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("characterisation: a Theory with the canary suffix satisfies the canary rule", () => {
    // Arrange — the matrix shape the standard teaches, not a Fact.
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = ComposesToIdentityByParsing(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    [Theory]",
        "    [MemberData(nameof(ComposesToIdentityMutations))]",
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation)",
        "    {",
        "        // Act",
        "        bool verdict = mutation.Judge();",
        "",
        "        // Assert",
        "        verdict.ShouldBe(mutation.Expected, mutation.Because);",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = canaryFindingsOf({
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** The findings one source reports for one rule in review mode. */
function propertyFindingsOf({
    rule,
    path,
    content,
}: {
    rule: string;
    path: string;
    content: string;
}): ReturnType<typeof reviewTestSources> {
    return reviewTestSources([{ path, content }]).filter(
        (finding) => finding.rule === rule,
    );
}

/** A valid law body: labelled, one act, one assertion. */
const PROPERTY_BODY = [
    "    {",
    "        // Act",
    "        Customer reparsed = CustomerXml.Parse(CustomerXml.Render(original));",
    "",
    "        // Assert",
    "        reparsed.ShouldBe(original);",
    "    }",
].join("\n");

test("reports a property in a class not named for laws", () => {
    // Arrange
    const content = [
        "public sealed class UnknownCustomerLookupTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Lookup_WhenCustomerIsUnknown_ReturnsNull(Customer original)",
        PROPERTY_BODY,
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "UnknownCustomerLookupTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 4);
    assert.match(findings[0]?.message ?? "", /UnknownCustomerLookupTests/u);
    assert.match(
        findings[0]?.message ?? "",
        /UnknownCustomerLookupPropertyTests/u,
    );
});

test("stays silent for a property in a class named for laws", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        PROPERTY_BODY,
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a TypeScript law outside a property test file", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'import fc from "fast-check";',
        'test("subject_ForAnyValue_IsTrue", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value));",
        "});",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "lib/subject.test.mts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 3);
    assert.match(findings[0]?.message ?? "", /property\.test\.mts/u);
});

test("stays silent for a TypeScript law in a .property.test.mts file", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'import fc from "fast-check";',
        'test("subject_ForAnyValue_IsTrue", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value));",
        "});",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "lib/subject.property.test.mts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a TypeScript law in a .property.test.ts file", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'import fc from "fast-check";',
        'test("subject_ForAnyValue_IsTrue", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value));",
        "});",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "lib/subject.property.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note suppresses the TypeScript misplaced-property finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'import fc from "fast-check";',
        "// Why not use misplaced-property here: this file is the subject's only test file",
        'test("subject_ForAnyValue_IsTrue", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value));",
        "});",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "lib/subject.test.mts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports the misplaced property on every surface", () => {
    // Arrange
    const source = {
        path: "UnknownCustomerLookupTests.cs",
        content: [
            "public sealed class UnknownCustomerLookupTests",
            "{",
            "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
            "    public void Lookup_WhenCustomerIsUnknown_ReturnsNull(Customer original)",
            PROPERTY_BODY,
            "}",
        ].join("\n"),
    };

    // Act
    const reviewed = reviewTestSources([source]);

    // Assert
    assert.deepEqual(
        reviewed
            .map((finding) => finding.rule)
            .filter((rule) => rule === "misplaced-property"),
        ["misplaced-property"],
    );
});

test("a why-note suppresses the misplaced-property lead", () => {
    // Arrange
    const content = [
        "public sealed class UnknownCustomerLookupTests",
        "{",
        "    // Why not use misplaced-property here: the lookup law is this service class's contract",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Lookup_WhenCustomerIsUnknown_ReturnsNull(Customer original)",
        PROPERTY_BODY,
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "UnknownCustomerLookupTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a property that registers no arbitrary", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        PROPERTY_BODY,
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 4);
    assert.match(findings[0]?.message ?? "", /Arbitrary/u);
    assert.doesNotMatch(findings[0]?.message ?? "", /Prop\.ForAll/u);
});

test("stays silent when the arbitrary is registered at the method or the class", () => {
    // Arrange
    const contents = [
        [
            "public sealed class CustomerXmlPropertyTests",
            "{",
            "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
            "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
            PROPERTY_BODY,
            "}",
        ].join("\n"),
        [
            "[Properties(Arbitrary = [typeof(CustomerArbitraries)])]",
            "public sealed class CustomerXmlPropertyTests",
            "{",
            "    [Property]",
            "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
            PROPERTY_BODY,
            "}",
        ].join("\n"),
    ];

    // Act
    const found = contents.map((content) =>
        propertyFindingsOf({
            rule: "unregistered-property-arbitrary",
            path: "CustomerXmlPropertyTests.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("reports a generator built inside the property body", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public Property RenderThenParse_ForAnyValidCustomer_RestoresOriginal()",
        "    {",
        "        // Act",
        "        Property law = Prop.ForAll(",
        "            CustomerArbitraries.ValidCustomer(),",
        "            (Customer original) => CustomerXml.Parse(CustomerXml.Render(original)) == original);",
        "",
        "        // Assert",
        "        return law;",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /Prop\.ForAll/u);
});

test("reports the classic shape once, as the unregistered arbitrary", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property]",
        "    public Property RenderThenParse_ForAnyValidCustomer_RestoresOriginal()",
        "    {",
        "        // Act",
        "        Property law = Prop.ForAll(",
        "            CustomerArbitraries.ValidCustomer(),",
        "            (Customer original) => CustomerXml.Parse(CustomerXml.Render(original)) == original);",
        "",
        "        // Assert",
        "        return law;",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /Arbitrary/u);
    assert.doesNotMatch(findings[0]?.message ?? "", /Prop\.ForAll/u);
});

test("reports an assembly-level property registration", () => {
    // Arrange
    const content =
        "[assembly: Properties(Arbitrary = [typeof(CustomerArbitraries)])]";

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "AssemblyInfo.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 1);
    assert.match(findings[0]?.message ?? "", /assembly-level/u);
});

test("a why-note suppresses the assembly-level registration", () => {
    // Arrange
    const content = [
        "// Why use unregistered-property-arbitrary here: the assembly default is the documented domain for every law",
        "[assembly: Properties(Arbitrary = [typeof(CustomerArbitraries)])]",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "AssemblyInfo.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when the class head cannot be read", () => {
    // Arrange: attributes on the class's own line, which the lexical class scan
    // does not read — a ceiling, so the law is not blamed for a missing class.
    const content = [
        "[Properties(Arbitrary = [typeof(CustomerArbitraries)])] public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        PROPERTY_BODY,
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a law clause named for the journey", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = RollsOver(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    private static bool RollsOver(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 13);
    assert.match(findings[0]?.message ?? "", /RollsOver/u);
    assert.match(findings[0]?.message ?? "", /ComposesToIdentity/u);
});

test("stays silent for a clause named with the house vocabulary", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    private static bool IsRecoveredByParsing(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a bool mutant referenced only from the canary", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    public static TheoryData<MutationCase> Mutations() =>",
        "    [",
        '        new MutationCase("expiring a day early must be caught", Expected: false,',
        "            () => ExpiresEarly(original))",
        "    ];",
        "",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        "    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation)",
        "    {",
        "        // Act",
        "        bool verdict = mutation.Judge();",
        "",
        "        // Assert",
        "        verdict.ShouldBe(mutation.Expected, mutation.Because);",
        "    }",
        "",
        "    private static bool IsRecoveredByParsing(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "",
        "    private static bool ExpiresEarly(Customer original) => original.Id == 1;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports the retired RoundTrips term", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = RoundTrips(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    private static bool RoundTrips(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /RoundTrips/u);
});

test("a why-note above the clause suppresses the clause-name rule", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = RollsOver(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    // Why not use property-clause-name here: the contract names the operation, not the property",
        "    private static bool RollsOver(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a clause called by a law outside a property class", () => {
    // Arrange — misplaced-property owns that shape; one root cause, one finding.
    const content = [
        "public sealed class CustomerXmlTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = RollsOver(CustomerXml.Render, CustomerXml.Parse, original);",
        "",
        "        // Assert",
        '        restored.ShouldBeTrue($"render then parse must restore {original}");',
        "    }",
        "",
        "    private static bool RollsOver(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

/** A property canary's name, as the standard pins it. */
const CANARY_NAME =
    "RenderThenParse_WhenTheImplementationIsMutated_IsFalsified";

/** A property class holding one canary declared with the given attributes. */
function canaryClass({
    attributes,
    note = "",
    name = CANARY_NAME,
    container = "CustomerXmlPropertyTests",
}: {
    attributes: string;
    note?: string;
    name?: string;
    container?: string;
}): string {
    return [
        `public sealed class ${container}`,
        "{",
        ...(note === "" ? [] : [`    // ${note}`]),
        `    ${attributes}`,
        `    public void ${name}()`,
        "    {",
        "        // Act",
        "        bool verdict = JudgeTheMatrix();",
        "",
        "        // Assert",
        "        verdict.ShouldBeTrue();",
        "    }",
        "}",
    ].join("\n");
}

test("reports a canary written as a fact", () => {
    // Arrange — the retired two-act shape, with the note that silences its structure rule.
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    // Why use multi-statement-act here: control and mutant are one act with two halves",
        "    [Fact]",
        `    public void ${CANARY_NAME}()`,
        "    {",
        "        // Act",
        "        bool control = ComposesToIdentityByParsing(CustomerXml.Render, CustomerXml.Parse, Original);",
        "        bool mutant = ComposesToIdentityByParsing(CustomerXml.Render, UppercasingParse, Original);",
        "",
        "        // Assert",
        "        control.ShouldBeTrue();",
        "        mutant.ShouldBeFalse();",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [5],
    );
    assert.match(findings[0]?.message ?? "", /mutation matrix/u);
});

test("stays silent for a canary theory over a matrix", () => {
    // Arrange
    const content = canaryClass({
        attributes:
            "[Theory]\n    [MemberData(nameof(ComposesToIdentityMutations))]",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a canary theory over inline rows", () => {
    // Arrange — the gate proves the theory has rows, not that they are a matrix.
    const content = canaryClass({
        attributes: "[Theory]\n    [InlineData(1)]",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the canary's fact suppresses the shape rule", () => {
    // Arrange
    const content = canaryClass({
        attributes: "[Fact]",
        note: "Why use property-canary-shape here: the mutant is a hand-written script, so one case is the whole matrix",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a fact that is not a canary", () => {
    // Arrange
    const content = canaryClass({
        attributes: "[Fact]",
        name: "Add_WithNumbers_ReturnsSum",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a canary-named fact outside a property class", () => {
    // Arrange — misplaced-property owns the class; the shape rule judged no fact
    // in an examples class before and does not start now.
    const content = canaryClass({
        attributes: "[Fact]",
        container: "CustomerXmlTests",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a canary-named JavaScript test with no matrix reports the TypeScript shape", () => {
    // Arrange — the TypeScript branch judges the canary shape now.
    const content = [
        'import { it } from "node:test";',
        'import assert from "node:assert/strict";',
        `it("${CANARY_NAME}", () => {`,
        "    // Act",
        "    const verdict = judgeTheMatrix();",
        "    // Assert",
        "    assert.equal(verdict, true);",
        "});",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-shape",
        path: "CustomerXmlPropertyTests.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
});

/** A property class whose matrix rows and clauses the coverage rule reads. */
function canaryCoverageClass({
    rows = [
        '        new MutationCase("control: the real operation restores the customer", Expected: true,',
        "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
    ],
    attributes = "[Theory]\n    [MemberData(nameof(Mutations))]",
    includeCanary = true,
    includeDataMember = true,
    clauseNote = "",
    extraClause = "",
    canaryNote = "",
    canaryBody = "bool verdict = mutation.Judge();",
    container = "CustomerXmlPropertyTests",
}: {
    rows?: string[];
    attributes?: string;
    includeCanary?: boolean;
    includeDataMember?: boolean;
    clauseNote?: string;
    extraClause?: string;
    canaryNote?: string;
    canaryBody?: string;
    container?: string;
} = {}): string {
    return [
        `public sealed class ${container}`,
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "        // Act",
        "        bool restored = IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, original)",
        "            && HasAName(original);",
        "",
        "        // Assert",
        "        restored.ShouldBeTrue();",
        "    }",
        "",
        ...(includeDataMember
            ? [
                  "    public static TheoryData<MutationCase> Mutations() =>",
                  "    [",
                  ...rows,
                  "    ];",
                  "",
              ]
            : []),
        ...(canaryNote === "" ? [] : [`    // ${canaryNote}`]),
        ...(includeCanary
            ? [
                  `    ${attributes}`,
                  `    public void ${CANARY_NAME}(MutationCase mutation)`,
                  "    {",
                  "        // Act",
                  `        ${canaryBody}`,
                  "",
                  "        // Assert",
                  "        verdict.ShouldBe(mutation.Expected, mutation.Because);",
                  "    }",
                  "",
              ]
            : []),
        ...(clauseNote === "" ? [] : [`    // ${clauseNote}`]),
        "    private static bool HasAName(Customer original) => original.Name.Length > 0;",
        ...(extraClause === "" ? [] : ["", extraClause]),
        "",
        "    private static bool IsRecoveredByParsing(",
        "        Func<Customer, string> render,",
        "        Func<string, Customer> parse,",
        "        Customer original) =>",
        "        parse(render(original)) == original;",
        "}",
    ].join("\n");
}

test("reports a law clause that no canary row calls", () => {
    // Arrange
    const content = canaryCoverageClass();

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [31],
    );
    assert.match(findings[0]?.message ?? "", /HasAName/u);
});

test("stays silent when a canary row calls every law clause", () => {
    // Arrange
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("control: the real operation restores the customer", Expected: true,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original)),",
            '        new MutationCase("control: the real customer has a name", Expected: true,',
            "            () => HasAName(Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when the class has no canary", () => {
    // Arrange — property-canary-missing owns that root cause.
    const content = canaryCoverageClass({
        includeCanary: false,
        includeDataMember: false,
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a data member in another type", () => {
    // Arrange
    const content = canaryCoverageClass({
        attributes:
            "[Theory]\n    [MemberData(nameof(Mutations), MemberType = typeof(MutationSets))]",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when the data member is not in the file", () => {
    // Arrange — a partial class can hold the rows in another file.
    const content = canaryCoverageClass({ includeDataMember: false });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for an empty canary matrix", () => {
    // Arrange — theory-without-data owns the zero-row table.
    const content = canaryCoverageClass({ rows: [] });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when the matrix rows are built indirectly", () => {
    // Arrange — a builder hides the clause calls, so the rows are not read.
    const content = canaryCoverageClass({
        rows: ["        IndirectedRows(Original)"],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a single-case canary", () => {
    // Arrange — property-canary-shape owns the retired fact shape.
    const content = canaryCoverageClass({ attributes: "[Fact]" });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a clause that no law calls", () => {
    // Arrange — the canary's own helpers are not law clauses.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("control: the real operation restores the customer", Expected: true,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original)),",
            '        new MutationCase("control: the real customer has a name", Expected: true,',
            "            () => HasAName(Original))",
        ],
        extraClause:
            "    private static bool IsUnused(Customer original) => original.Id > 0;",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the clause suppresses the coverage rule", () => {
    // Arrange
    const content = canaryCoverageClass({
        clauseNote:
            "Why not use property-canary-clause-coverage here: the examples file covers the name clause",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a clause called in the canary body but not in a matrix row", () => {
    // Arrange — coverage reads the rows, not the canary method's own body.
    const content = canaryCoverageClass({
        canaryBody: "bool verdict = HasAName(Original);",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [31],
    );
    assert.match(findings[0]?.message ?? "", /HasAName/u);
});

test("reports a readable mutation matrix with no control row", () => {
    // Arrange — every row is a mutant expected to be rejected.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("a mutant must be caught by the clause", Expected: false,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [22],
    );
    assert.match(findings[0]?.message ?? "", /control row/u);
});

test("stays silent when the matrix holds a control row", () => {
    // Arrange — the default matrix opens with an Expected: true row.
    const content = canaryCoverageClass();

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when a row's verdict is computed", () => {
    // Arrange — a non-literal verdict leaves the matrix unread.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("a mutant must be caught", Expected: Expects(Original),',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a matrix in another type", () => {
    // Arrange — the rule reads same-file rows only.
    const content = canaryCoverageClass({
        attributes:
            "[Theory]\n    [MemberData(nameof(Mutations), MemberType = typeof(MutationSets))]",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for an empty canary matrix", () => {
    // Arrange — theory-without-data owns the zero-row table.
    const content = canaryCoverageClass({ rows: [] });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a canary whose data is inline", () => {
    // Arrange — no same-file MutationCase rows to read.
    const content = canaryCoverageClass({
        attributes: "[Theory]\n    [InlineData(true)]",
        includeDataMember: false,
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a why-note above the canary suppresses the control-row rule", () => {
    // Arrange
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("a mutant must be caught by the clause", Expected: false,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
        canaryNote:
            "Why not use property-canary-control-row here: the matrix is generated by the mutation tool",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a missing control once when two canaries share the matrix", () => {
    // Arrange — the root cause is the matrix, not each canary method.
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    public static TheoryData<MutationCase> Mutations() =>",
        "    [",
        '        new MutationCase("a mutant must be caught", Expected: false, () => IsRecovered(Original))',
        "    ];",
        "",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        `    public void ${CANARY_NAME}(MutationCase mutation) { }`,
        "",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        "    public void Other_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation) { }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [10],
    );
});

test("reads a positional row verdict", () => {
    // Arrange — the second positional argument is the Expected verdict.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("a mutant must be caught", false,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [22],
    );
    assert.match(findings[0]?.message ?? "", /control row/u);
});

test("stays silent when the data member is not in the file", () => {
    // Arrange — a partial class can hold the rows in another file.
    const content = canaryCoverageClass({ includeDataMember: false });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a matrix outside a property class", () => {
    // Arrange — misplaced-property owns the class, so the row shape is not judged.
    const content = canaryCoverageClass({
        container: "CustomerXmlTests",
        rows: [
            '        new MutationCase("a mutant must be caught", Expected: false,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("tautology patterns tolerate spaces and multi-digit numbers", () => {
    // Arrange — whitespace around every frame token, and numbers longer than
    // one digit, so a narrowed \s* or \d mutation stops matching.
    const jsCalls = [
        "expect( 3 ).toBe( 3 );",
        "expect(300).toBe(300);",
        "expect(3.25).toBe(3.25);",
        "expect( response.body ).toBe( response.body );",
        "expect(value).toBe ( value );",
    ];
    const contents = jsCalls.map(
        (call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`,
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["literal-tautology"]),
    );
});

test("C# tautology patterns tolerate spaces and multi-digit numbers", () => {
    // Arrange
    const lines = [
        "        Assert.Equal( 3, 3 );",
        "        Assert.Equal(300, 300);",
        "        Assert.AreEqual( value, value );",
        "        Assert.True( true );",
        "        Assert.False( false );",
    ];
    const contents = lines.map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["literal-tautology"]),
    );
});

test("each JavaScript tautology pattern reports its own derivation", () => {
    // Arrange — one call per pattern, with the derivation its message names.
    const cases: Array<[string, RegExp]> = [
        ["expect( 3 ).toBe( 3 );", /same literal/u],
        ["expect( result ).toBe( result );", /same expression/u],
    ];

    // Act
    const found = cases.map(([call]) =>
        reviewTestSources([
            {
                path: "a.test.ts",
                content: `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`,
            },
        ]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings, index) =>
            cases[index]![1].test(findings[0]?.message ?? ""),
        ),
        cases.map(() => true),
    );
});

test("each C# tautology pattern reports its own derivation", () => {
    // Arrange — one call per pattern, with the derivation its message names.
    const cases: Array<[string, RegExp]> = [
        ["        Assert.Equal( 3, 3 );", /same literal/u],
        ["        Assert.AreEqual( value, value );", /same expression/u],
        ["        Assert.True( true );", /literal true/u],
        ["        Assert.False( false );", /literal false/u],
    ];

    // Act
    const found = cases.map(([line]) =>
        reviewTestSources([
            {
                path: "MathTests.cs",
                content: xunitMethod(
                    `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
                ),
            },
        ]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings, index) =>
            cases[index]![1].test(findings[0]?.message ?? ""),
        ),
        cases.map(() => true),
    );
});

test("a skipped test with a whitespace-only reason still reports", () => {
    // Arrange — the reason is present but trims to empty.
    const content = [
        "using Xunit;",
        "",
        "public class MathTests",
        "{",
        "    [Fact]",
        '    [Ignore("   ")]',
        "    public void Adds()",
        "    {",
        "        Assert.Equal(3, Add(1, 2));",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "MathTests.cs", content }]);

    // Assert
    assert.deepEqual(
        findings.map((finding) => finding.rule),
        ["skipped-test"],
    );
});

test("an Act-only body is missing the Assert phase", () => {
    // Arrange — the Act label is present, the Assert label is not.
    const content = `${NODE_IMPORT}it("works", () => {
    // Act
    const value = 1;
    expect(value).toBe(1);
});`;

    // Act
    const findings = reviewAll([{ path: "a.test.ts", content }]);

    // Assert
    assert.ok(
        findings.some((finding) => finding.rule === "missing-structure"),
        "an Act-only body must report its missing Assert phase",
    );
});

test("tautology patterns survive adversarial spacing", () => {
    // Arrange — a space at every frame boundary the patterns allow.
    const jsCalls = [
        "expect ( 3 ).toBe( 3 );",
        "expect( 3 ) .toBe( 3 );",
        "expect( 3 ).toBe ( 3 );",
    ];
    const csLines = [
        "        Assert.Equal ( 3, 3 );",
        "        Assert.AreEqual(  value, value );",
        "        Assert.True ( true );",
        "        Assert.False(  false);",
    ];
    const jsContents = jsCalls.map(
        (call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`,
    );
    const csContents = csLines.map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = [
        ...jsContents.map((content) =>
            reviewTestSources([{ path: "a.test.ts", content }]),
        ),
        ...csContents.map((content) =>
            reviewTestSources([{ path: "MathTests.cs", content }]),
        ),
    ];

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        [...jsContents, ...csContents].map(() => ["literal-tautology"]),
    );
});

test("tautology patterns do not widen past their operand grammar", () => {
    // Arrange — a literal-ish tail and a longer identifier are not tautologies.
    const jsContents = ["expect(3.!).toBe(3.!);"].map(
        (call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`,
    );
    const csContents = [
        "        Assert.AreEqual(value, valueX);",
        "        Assert.False( falseValue );",
        "        Assert.Equal( 3, 4 );",
    ].map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = [...jsContents, ...csContents].map((content) =>
        reviewTestSources([
            {
                path: content.includes("Assert") ? "MathTests.cs" : "a.test.ts",
                content,
            },
        ]).filter((finding) => finding.rule === "literal-tautology"),
    );

    // Assert
    assert.deepEqual(
        found,
        [...jsContents, ...csContents].map(() => []),
    );
});

test("every determinism alternative is recognised", () => {
    // Arrange — one statement per alternative in the rule table.
    const cases = [
        ["ambient-clock", "const a = DateTime.Now;"],
        ["ambient-clock", "const a = DateTimeOffset.UtcNow;"],
        ["ambient-clock", "const a = DateTime.Today;"],
        ["ambient-clock", "const a = Instant.now();"],
        ["ambient-clock", "const a = LocalDate.now();"],
        ["ambient-clock", "const a = LocalDateTime.now();"],
        ["ambient-clock", "const a = Date.now();"],
        ["ambient-clock", "const a = performance.now();"],
        ["ambient-clock", "const a = new Date();"],
        ["ambient-clock", "const a = time.Now();"],
        ["ambient-clock", "const a = time.time();"],
        ["ambient-clock", "const a = datetime.now();"],
        ["ambient-clock", "const a = datetime.utcnow();"],
        ["sleep", "Thread.Sleep(1);"],
        ["sleep", "await Task.Delay(1);"],
        ["sleep", "time.Sleep(1);"],
        ["sleep", "await sleep(1);"],
        ["randomness", "const a = Math.random();"],
        ["randomness", "const a = Random();"],
        ["randomness", "const a = rand.Int();"],
        ["randomness", "const a = mt_rand();"],
        ["randomness", "const a = rand();"],
        ["randomness", "const a = Guid.NewGuid;"],
        ["randomness", "const a = UUID.randomUUID();"],
        [
            "ambient-environment",
            'const a = Environment.GetEnvironmentVariable("X");',
        ],
        ["ambient-environment", "const a = Environment.CurrentDirectory;"],
        ["ambient-environment", "const a = Environment.MachineName;"],
        ["ambient-environment", "const a = process.env.SHELL;"],
        ["ambient-environment", 'const a = os.environ["SHELL"];'],
        ["ambient-environment", 'const a = os.Getenv("X");'],
        ["ambient-environment", 'const a = getenv("X");'],
        ["ambient-locale", "const a = CultureInfo.CurrentCulture;"],
        ["ambient-locale", "const a = CultureInfo.CurrentUICulture;"],
        ["ambient-locale", "const a = Locale.getDefault();"],
        ["real-network", "const a = new HttpClient();"],
        ["real-network", 'await axios.get("u");'],
        ["real-network", 'await requests.get("u");'],
        ["real-network", "const a = http.Get(u);"],
        ["real-network", 'const a = net.Dial("t");'],
        ["real-network", "await fetch(u);"],
        ["real-filesystem", "const a = File.ReadAllText(p);"],
        ["real-filesystem", "const a = Directory.Delete(p);"],
        ["real-filesystem", "const a = Path.GetTempPath();"],
        ["real-filesystem", "const a = Path.GetTempFileName();"],
        ["real-filesystem", "const a = fs.readFileSync(p);"],
        ["real-filesystem", "const a = tempfile.mkstemp();"],
        ["process-spawn", "const a = Process.Start(info);"],
        ["process-spawn", 'execFile("p");'],
        ["process-spawn", 'execSync("p");'],
        ["process-spawn", 'spawn("p");'],
        ["process-spawn", 'spawnSync("p");'],
        ["process-spawn", 'fork("p");'],
        ["process-spawn", "subprocess.run([]);"],
        ["debug-output", "Console.Write(value);"],
        ["debug-output", "Console.WriteLine(value);"],
        ["debug-output", "Console.Error(value);"],
        ["debug-output", "Debug.Write(value);"],
        ["debug-output", "Debug.WriteLine(value);"],
        ["debug-output", "console.log(value);"],
        ["debug-output", "console.debug(value);"],
        ["debug-output", "console.warn(value);"],
    ] as const;

    // Act
    const found = cases.map(([, statement]) =>
        reviewRulesOf(
            reviewTestSources([
                { path: "a.test.ts", content: nodeTestBody(statement) },
            ]),
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        cases.map(([rule]) => [rule]),
    );
});

test("an explicit date is not an ambient clock read", () => {
    // Arrange — new Date with an argument is deterministic.
    const content = nodeTestBody("const fixed = new Date(value);");

    // Act
    const rules = reviewRulesOf(
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(rules, []);
});

test("every .NET assertion call shape counts as an assertion", () => {
    // Arrange — one statement per assertion shape the scanner accepts.
    const statements = [
        "Assert.Equal(1, 2);",
        'StringAssert.Contains("a", "abc");',
        "CollectionAssert.AreEqual(a, b);",
        "MyAssert.IsTrue(value);",
        "VerifyThat(value);",
        "ExpectThat(value);",
        "value.Should(x => x);",
        "And.Some(value);",
        "value.ShouldBe(1);",
        "value.ShouldNotBe(2);",
        "value.ShouldHave(x);",
        "value.ShouldContain(x);",
        "value.ShouldMatch(x);",
        "value.ShouldStart(x);",
        "value.ShouldEnd(x);",
        "value.ShouldEqual(x);",
        "value.ShouldSatisfy(x);",
        "value.ShouldThrow(x);",
        "Should.Throw(() => fail());",
        "Should.NotThrow(() => ok());",
        "Should.CompleteIn(() => ok(), 1);",
        "Check.ThrowOnFailure(value);",
        "Check.One(Config.ThrowOnFailure, () => {});",
        "Check.Method<int>(Config.ThrowOnFailure, () => {});",
        "Check.All(Config.ThrowOnFailure, () => {});",
    ];
    const contents = statements.map((statement) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n        ${statement}\n    }`,
        ),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]).filter(
            (finding) => finding.rule === "no-assertions",
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a braceless asserting branch is named as both branches asserting", () => {
    // Arrange
    const content = declaredBody(
        ["    if (ok) Assert.True(a);", "    else Assert.True(b);"].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /both branches assert/u);
});

test("a braceless non-asserting branch is named as the else asserting", () => {
    // Arrange
    const content = declaredBody(
        ["    if (ok) Do();", "    else Assert.True(b);"].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /else branch asserts/u);
});

test("a multi-line braceless asserting branch counts as both", () => {
    // Arrange — whitespace and newlines sit between the guard and the else.
    const content = declaredBody(
        [
            "    if (ok)",
            "        Assert.True(a);",
            "    else",
            "        Assert.True(b);",
        ].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /both branches assert/u);
});

test("loop evidence drops the opening brace", () => {
    // Arrange
    const content = declaredBody(
        [
            "    for (const item of items) {",
            "        assert.ok(item);",
            "    }",
        ].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "assertion-in-loop");

    // Assert
    assert.match(findings[0]?.message ?? "", /"for \(const item of items\)"/u);
    assert.doesNotMatch(findings[0]?.message ?? "", /\{/u);
});

test("conditional evidence drops the opening brace", () => {
    // Arrange
    const content = declaredBody(
        ["    if (ready) {", "        assert.ok(ready);", "    }"].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "conditional-assertion");

    // Assert
    assert.match(findings[0]?.message ?? "", /"if \(ready\)"/u);
    assert.doesNotMatch(findings[0]?.message ?? "", /\{/u);
});

test("a fast-check require import suppresses the property trigger", () => {
    // Arrange — every require spacing and quote form.
    const imports = [
        'const fc = require("fast-check");',
        "const fc = require('fast-check');",
        'const fc = require( "fast-check" );',
        "const fc = require(  'fast-check'  );",
    ];
    const contents = imports.map(
        (line) =>
            `import { test } from "node:test";\n${line}\n\n${itEachRows(4)}`,
    );

    // Act
    const found = contents.map((content) =>
        triggerFindingsFor("a.test.ts", content),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a require of a similarly named package does not suppress the trigger", () => {
    // Arrange — the module name must be exactly fast-check.
    const content = `import { test } from "node:test";\nconst fc = require("fast-check-extra");\n\n${itEachRows(4)}`;

    // Act
    const findings = triggerFindingsFor("a.test.ts", content);

    // Assert
    assert.equal(findings.length, 1);
});

test("ambient clock patterns tolerate spacing before the call", () => {
    // Arrange — a space between the callee and its argument list.
    const calls = [
        "const a = Instant.now ();",
        "const a = LocalDate.now ();",
        "const a = LocalDateTime.now ();",
        "const a = Date.now ();",
        "const a = performance.now ();",
        "const a = time.Now ();",
        "const a = time.time ();",
        "const a = datetime.now ();",
        "const a = datetime.utcnow ();",
        "const a = new Date ();",
    ];
    const contents = calls.map((call) => nodeTestBody(call));

    // Act
    const found = contents.map((content) =>
        reviewRulesOf(reviewTestSources([{ path: "a.test.ts", content }])),
    );

    // Assert
    assert.deepEqual(
        found,
        calls.map(() => ["ambient-clock"]),
    );
});

test("each determinism family names its consequence", () => {
    // Arrange
    const cases: Array<[string, RegExp]> = [
        ["const a = Date.now();", /depends on when the test ran/u],
        ["await sleep(1);", /races the clock/u],
        ["const a = Math.random();", /not reproducible/u],
        ["const a = process.env.SHELL;", /depends on the host/u],
        ["const a = CultureInfo.CurrentCulture;", /locale/u],
        ["await fetch(u);", /reachable peer/u],
        ["const a = fs.readFileSync(p);", /writable host/u],
        ["spawn(p);", /host's binaries/u],
        ["console.log(value);", /console output/u],
    ];

    // Act
    const found = cases.map(([statement]) =>
        reviewTestSources([
            { path: "a.test.ts", content: nodeTestBody(statement) },
        ]).filter((finding) => DETERMINISM_IDS.has(finding.rule)),
    );

    // Assert
    assert.deepEqual(
        found.map((findings, index) =>
            cases[index]![1].test(findings[0]?.message ?? ""),
        ),
        cases.map(() => true),
    );
});

test("each determinism finding names its rule's why-note", () => {
    // Arrange
    const cases: Array<[string, string]> = [
        ["const a = Date.now();", "ambient-clock"],
        ["await sleep(1);", "sleep"],
        ["const a = Math.random();", "randomness"],
        ["const a = process.env.SHELL;", "ambient-environment"],
        ["const a = CultureInfo.CurrentCulture;", "ambient-locale"],
        ["await fetch(u);", "real-network"],
        ["const a = fs.readFileSync(p);", "real-filesystem"],
        ["spawn(p);", "process-spawn"],
        ["console.log(value);", "debug-output"],
    ];

    // Act
    const messages = cases.map(([statement]) =>
        reviewTestSources([
            { path: "a.test.ts", content: nodeTestBody(statement) },
        ])
            .filter((finding) => DETERMINISM_IDS.has(finding.rule))
            .map((finding) => finding.message),
    );

    // Assert — each row names the statement, so a failure reports which one.
    assert.deepEqual(
        messages.map((found, index) => {
            const hint = `(or record "Why use ${cases[index]![1]} here: <reason>" above the test)`;
            return `${cases[index]![0]} -> ${found.length === 1 && found[0]!.endsWith(hint)}`;
        }),
        cases.map(([statement]) => `${statement} -> true`),
    );
});

test("property seed patterns tolerate spacing and digit grouping", () => {
    // Arrange — every literal seed shape the pattern accepts.
    const seeds = [
        "{ seed: 42 }",
        "{ seed:42 }",
        "{ seed : 42 }",
        "{ seed: 20_261_126 }",
        "{ seed: 20261129 }",
    ];

    // Act
    const found = seeds.map((seed) =>
        findingsOf(integerProperty(`, ${seed}`), "unrouted-property-seed"),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        seeds.map(() => ["unrouted-property-seed"]),
    );
});

test("a whitespace-only body has no phases to report", () => {
    // Arrange — a block with no statement, only spaces.
    const content = declaredBody("    ");

    // Act
    const findings = reviewAll([{ path: "a.test.ts", content }]);

    // Assert
    assert.equal(
        findings.some((finding) => finding.rule === "missing-structure"),
        false,
    );
});

test("clause declarations tolerate spacing variants", () => {
    // Arrange — one spacing variant per boundary in the declaration regex.
    const declarations = [
        "export   function roundTrips(value: number): boolean {\n    return value === value;\n}",
        "function roundTrips   (value: number): boolean {\n    return value === value;\n}",
        "function roundTrips(value: number) : boolean {\n    return value === value;\n}",
        "function roundTrips(value: number):  boolean {\n    return value === value;\n}",
        "function   roundTrips(value: number): boolean {\n    return value === value;\n}",
    ];
    const contents = declarations.map((declaration) =>
        nodeSource(fastCheckLawCalling("roundTrips(value)"), declaration),
    );

    // Act
    const found = contents.map((content) => clauseNameFindingsOf(content));

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.length),
        declarations.map(() => 1),
    );
});

test("MutationCase row parsing tolerates spacing and generics", () => {
    // Arrange — one constructor variant per spacing/generic boundary.
    const variants = [
        "new  MutationCase",
        "new MutationCase<int>",
        "new MutationCase <int>",
        "new MutationCase<int >",
        "new MutationCase<int>  ",
    ];
    const contents = variants.map((variant) =>
        canaryCoverageClass({
            rows: [
                `        ${variant}("control: the real operation restores the customer", Expected: true,`,
                "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
            ],
        }),
    );

    // Act
    const found = contents.map((content) =>
        propertyFindingsOf({
            rule: "property-canary-clause-coverage",
            path: "CustomerXmlPropertyTests.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.length),
        contents.map(() => 1),
    );
    assert.match(found[0]?.[0]?.message ?? "", /HasAName/u);
});

test("a control row with spaced Expected still counts", () => {
    // Arrange — the control row spaces the label from its colon.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("control: the real operation restores the customer", Expected : true,',
            "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original)),",
            '        new MutationCase("a mutant must be caught by the clause", Expected: false,',
            "            () => HasAName(Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a control row with leading spaces before Expected still counts", () => {
    // Arrange — the argument text carries the source indentation.
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("control: the real customer has a name",   Expected: true,',
            "            () => HasAName(Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("C# clause declarations tolerate spacing variants", () => {
    // Arrange — one spacing variant per boundary in the private static bool head.
    const heads = [
        "    private  static  bool RollsOver(",
        "    private static   bool RollsOver(",
        "    private static bool RollsOver (",
    ];
    const contents = heads.map((head) =>
        [
            "public sealed class CustomerXmlPropertyTests",
            "{",
            "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
            "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)",
            "    {",
            "        // Act",
            "        bool restored = RollsOver(CustomerXml.Render, CustomerXml.Parse, original);",
            "",
            "        // Assert",
            "        restored.ShouldBeTrue();",
            "    }",
            "",
            head,
            "        Func<Customer, string> render,",
            "        Func<string, Customer> parse,",
            "        Customer original) =>",
            "        parse(render(original)) == original;",
            "}",
        ].join("\n"),
    );

    // Act
    const found = contents.map((content) =>
        propertyFindingsOf({
            rule: "property-clause-name",
            path: "CustomerXmlPropertyTests.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.length),
        contents.map(() => 1),
    );
});

test("replay constants tolerate spacing variants", () => {
    // Arrange — one declaration spacing per boundary in the constant regex.
    const declarations = [
        'private  const  string  Pin = "20261126,100";',
        'private   static   readonly   string   Pin = "20261126,100";',
        'private const string Pin="20261126,100";',
    ];
    const contents = declarations.map((declaration) =>
        replayFromConstant({ declaration, assignment: "Pin" }),
    );

    // Act
    const found = contents.map((content) =>
        propertySeedFindingsOf({
            path: "ProjectPropertyAttribute.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["unrouted-property-seed"]),
    );
});

test("literal tautologies with negative operands isolate the literal pattern", () => {
    // Arrange — the expression pattern cannot capture a signed number, so only
    // the literal pattern can report these.
    const jsCalls = [
        "expect( -3 ).toBe( -3 );",
        "expect( -300 ).toBe( -300 );",
        "expect( -3.25 ).toBe( -3.25 );",
        "expect ( -3 ).toBe( -3 );",
        "expect( -3 ) .toBe( -3 );",
        "expect( -3 ).toBe ( -3 );",
    ];
    const contents = jsCalls.map(
        (call) => `${NODE_IMPORT}it("works", () => {\n    ${call}\n});`,
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["literal-tautology"]),
    );
});

test("C# literal tautologies with signed and spaced operands still report", () => {
    // Arrange
    const lines = [
        "        Assert.Equal( -3, -3 );",
        "        Assert.Equal( -300, -300 );",
        "        Assert.Equal ( -3, -3 );",
        "        Assert.AreEqual(  -3, -3 );",
    ];
    const contents = lines.map((line) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n${line}\n    }`,
        ),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.map((finding) => finding.rule)),
        contents.map(() => ["literal-tautology"]),
    );
});

test("Check runner forms tolerate spacing, generics and name suffixes", () => {
    // Arrange
    const statements = [
        "Check.One (Config.ThrowOnFailure, () => {});",
        "Check.One( Config.ThrowOnFailure, () => {});",
        "Check.One< int >(Config.ThrowOnFailure, () => {});",
        "Check.OneAsync(Config.ThrowOnFailure, () => {});",
    ];
    const contents = statements.map((statement) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n        ${statement}\n    }`,
        ),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]).filter(
            (finding) => finding.rule === "no-assertions",
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a braceless if without an assertion before else names only the else", () => {
    // Arrange — the previous branch runs a call, not an assertion.
    const content = declaredBody(
        ["    if (ok) Do();", "    else Assert.True(b);"].join("\n"),
    );

    // Act
    const findings = findingsOf(content, "else-branch-assertion");

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /else branch asserts/u);
});

test("Check generic forms tolerate a space after the closing angle", () => {
    // Arrange
    const statements = [
        "Check.One<int> (Config.ThrowOnFailure, () => {});",
        "Check.Method<int> (Config.ThrowOnFailure, () => {});",
    ];
    const contents = statements.map((statement) =>
        xunitMethod(
            `    [Fact]\n    public void Adds()\n    {\n        ${statement}\n    }`,
        ),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "MathTests.cs", content }]).filter(
            (finding) => finding.rule === "no-assertions",
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("unawaited evidence stops at the assertion statement's semicolon", () => {
    // Arrange — a later statement must not leak into the quoted evidence.
    const content = `${NODE_IMPORT}it("works", async () => {
    expect(sut.run()).rejects.toThrow();
    const after = 1;
});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /rejects\.toThrow\(\);/u);
    assert.doesNotMatch(findings[0]?.message ?? "", /const after/u);
});

test("unawaited evidence quotes a final statement with no semicolon", () => {
    // Arrange — no semicolon after the assertion, so the slice runs to the end.
    const content = `${NODE_IMPORT}it("works", async () => {
    const sut = build();
    expect(sut.run()).rejects.toThrow()
});`;

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /rejects\.toThrow/u);
});

test("spaced Expected labels keep a row readable for clause coverage", () => {
    // Arrange — one uncovered clause makes a lost row visible as silence.
    const labels = ["Expected : true", "Expected\t: true", "Expected:  true"];
    const contents = labels.map((label) =>
        canaryCoverageClass({
            rows: [
                `        new MutationCase("control", ${label},`,
                "            () => IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
            ],
        }),
    );

    // Act
    const found = contents.map((content) =>
        propertyFindingsOf({
            rule: "property-canary-clause-coverage",
            path: "CustomerXmlPropertyTests.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.length),
        contents.map(() => 1),
    );
    assert.match(found[0]?.[0]?.message ?? "", /HasAName/u);
});

test("a missing-seed message names the test it belongs to", () => {
    // Arrange — the seed rule reports inside a declaration.
    const content = `import { test } from "node:test";
test("works", () => {
    fc.assert(fc.property(fc.integer(), (value) => value === value));
});`;

    // Act
    const [finding] = reviewTestSources([
        { path: "a.test.ts", content },
    ]).filter((entry) => entry.rule === "unrouted-property-seed");

    // Assert
    assert.match(finding?.message ?? "", /in test "works"/u);
});

test("a literal-seed message names the test it belongs to", () => {
    // Arrange — the seed branch, not the missing-seed branch.
    const content = declaredBody(
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: 20261129 });",
    );

    // Act
    const [finding] = findingsOf(content, "unrouted-property-seed");

    // Assert
    assert.match(finding?.message ?? "", /in test "case"/u);
});

test("a spaced Expected on mutant rows still reports the missing control", () => {
    // Arrange — no control row, and the false verdicts are spaced from the colon.
    const contents = [
        [
            '        new MutationCase("a mutant", Expected : false,',
            "            () => HasAName(Original))",
        ],
        [
            '        new MutationCase("a mutant", Expected\t: false,',
            "            () => HasAName(Original))",
        ],
    ].map((rows) => canaryCoverageClass({ rows }));

    // Act
    const found = contents.map((content) =>
        propertyFindingsOf({
            rule: "property-canary-control-row",
            path: "CustomerXmlPropertyTests.cs",
            content,
        }),
    );

    // Assert
    assert.deepEqual(
        found.map((findings) => findings.length),
        contents.map(() => 1),
    );
});

// --- after()-only temp cleanup ---------------------------------------------

const TEMP_IMPORT = [
    'import { it, after } from "node:test";',
    'import { mkdtemp, rm } from "node:fs/promises";',
    'import { tmpdir } from "node:os";',
    'import { join } from "node:path";',
    "",
].join("\n");

test("a temp dir created in a test and cleaned only in after() reports", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        'it("creates", async () => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        '    await writeFile(join(dir, "a"), "x");',
        "});",
        "",
        "after(async () => {",
        '    await rm(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 6);
    assert.match(findings[0]?.message ?? "", /after\(\)/u);
});

test("a temp dir cleaned in the test itself is silent", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        'it("cleans", async () => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    try {",
        "        await rm(dir, { recursive: true });",
        "    } finally {",
        "        await rm(dir, { recursive: true });",
        "    }",
        "});",
        "",
        "after(async () => {",
        '    await rm(join(tmpdir(), "other-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a t.after() registered inside the test is silent", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        'it("scopes", async (t) => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    t.after(async () => rm(dir, { recursive: true }));",
        "});",
        "",
        "after(async () => {",
        '    await rm(join(tmpdir(), "other-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("an afterEach() cleanup is prompt and silent", () => {
    // Arrange
    const content = [
        'import { it, afterEach } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "afterEach(async () => {",
        '    await rm(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a temp dir with no cleanup anywhere is out of the rule's scope", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        'it("leaks", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("mkdtempSync is read too", () => {
    // Arrange
    const content = [
        'import { it, after } from "node:test";',
        'import { mkdtempSync, rmSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", () => {',
        '    mkdtempSync(join(tmpdir(), "case-"));',
        "});",
        "",
        "after(() => {",
        '    rmSync(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note suppresses the temp-cleanup finding", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        "// Why use temp-cleanup-after here: the suite shares one fixture root",
        "// and removes it once the whole file has finished.",
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "after(async () => {",
        '    await rm(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

// --- temp cleanup missing entirely ------------------------------------------

test("a temp dir with no cleanup anywhere reports temp-cleanup-missing", () => {
    // Arrange — no after() hook at all: the leak is not the after-only shape.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("leaks", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 6);
    assert.equal(
        findings[0]?.message,
        'temp directory created in "leaks" has no prompt cleanup: a failing test leaks it until the process ends — remove it in the test (try/finally or t.after) or in an afterEach; an imported helper or a same-file helper beyond the one-hop trace is the ceiling, so record it with a why-note above the test',
    );
});

test("an after()-only cleanup stays temp-cleanup-after, not the missing rule", () => {
    // Arrange
    const content = [
        TEMP_IMPORT,
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "after(async () => {",
        '    await rm(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act — one fixture, both rules in scope.
    const rules = reviewTestSources([{ path: "a.test.ts", content }])
        .map((finding) => finding.rule)
        .filter((rule) => rule.startsWith("temp-cleanup"));

    // Assert
    assert.deepEqual(rules, ["temp-cleanup-after"]);
});

test("a try/finally cleanup with no after hook is silent", () => {
    // Arrange
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("cleans", async () => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    try {",
        '        await writeFile(join(dir, "a"), "x");',
        "    } finally {",
        "        await rm(dir, { recursive: true });",
        "    }",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a t.after() registered inside the test is prompt for the missing rule", () => {
    // Arrange — no file-level after hook to confuse the partition.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("scopes", async (t) => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    t.after(async () => rm(dir, { recursive: true }));",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("an afterEach that removes the root is prompt for the missing rule", () => {
    // Arrange
    const content = [
        'import { it, afterEach } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "afterEach(async () => {",
        '    await rm(join(tmpdir(), "case-"), { recursive: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("an afterEach that removes nothing does not excuse the leak", () => {
    // Arrange — a hook that only resets a flag is not a cleanup.
    const content = [
        'import { it, afterEach } from "node:test";',
        'import { mkdtemp } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "afterEach(() => {",
        "    completed = true;",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
});

test("a why-note suppresses temp-cleanup-missing", () => {
    // Arrange — the suite deliberately shares one root created per test.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        "// Why use temp-cleanup-missing here: the harness reaps the shared root",
        "// when the process exits.",
        'it("leaks on purpose", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a helper function creating a temp dir cleaned only in after() reports", () => {
    // Arrange
    const content = [
        'import { it, after } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        "const roots: string[] = [];",
        "async function makeRepo(): Promise<string> {",
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    roots.push(dir);",
        "    return dir;",
        "}",
        "",
        'it("creates", async () => {',
        "    await makeRepo();",
        "});",
        "",
        "after(async () => {",
        "    await rm(roots[0], { recursive: true, force: true });",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 13);
});

test("an arrow helper creating a temp dir cleaned only in after() reports", () => {
    // Arrange
    const content = [
        'import { it, after } from "node:test";',
        'import { mkdtempSync, rmSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        "const roots: string[] = [];",
        "const makeRepo = () => {",
        '    const dir = mkdtempSync(join(tmpdir(), "case-"));',
        "    roots.push(dir);",
        "    return dir;",
        "};",
        "",
        'it("creates", () => {',
        "    makeRepo();",
        "});",
        "",
        "after(() => {",
        "    rmSync(roots[0], { recursive: true, force: true });",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 13);
});

test("an expression-bodied arrow helper cleaned only in after() reports", () => {
    // Arrange
    const content = [
        'import { it, after } from "node:test";',
        'import { mkdtempSync, rmSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'const makeRepo = () => mkdtempSync(join(tmpdir(), "case-"));',
        "",
        'it("creates", () => {',
        "    makeRepo();",
        "});",
        "",
        "after(() => {",
        '    rmSync(join(tmpdir(), "case-"), { recursive: true, force: true });',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 8);
});

test("an expression-bodied arrow helper terminated by a newline reports", () => {
    // Arrange — semicolonless statement ending at the line break.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtempSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'const makeRepo = () => mkdtempSync(join(tmpdir(), "case-"))',
        "",
        'it("creates", () => {',
        "    makeRepo();",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 8);
});

test("an expression-bodied arrow helper at end of file reports", () => {
    // Arrange — no terminator after the helper declaration.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtempSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", () => {',
        "    makeRepo();",
        "});",
        "",
        'const makeRepo = () => mkdtempSync(join(tmpdir(), "case-"))',
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 6);
});

test("a helper declared inside a suite stays unread", () => {
    // Arrange — nested declaration, not module scope.
    const content = [
        'import { describe, it, after } from "node:test";',
        'import { mkdtempSync, rmSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'describe("suite", () => {',
        "    function makeRepo(): string {",
        '        return mkdtempSync(join(tmpdir(), "case-"));',
        "    }",
        "",
        '    it("creates", () => {',
        "        makeRepo();",
        "    });",
        "});",
        "",
        "after(() => {",
        '    rmSync(join(tmpdir(), "case-"), { recursive: true, force: true });',
        "});",
    ].join("\n");

    // Act
    const rules = reviewTestSources([{ path: "a.test.ts", content }])
        .map((finding) => finding.rule)
        .filter((rule) => rule.startsWith("temp-cleanup"));

    // Assert
    assert.deepEqual(rules, []);
});

test("a helper creating a temp dir with no cleanup reports temp-cleanup-missing", () => {
    // Arrange
    const content = [
        'import { it } from "node:test";',
        'import { mkdtempSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        "const roots: string[] = [];",
        "function makeRepo(): string {",
        '    const dir = mkdtempSync(join(tmpdir(), "case-"));',
        "    roots.push(dir);",
        "    return dir;",
        "}",
        "",
        'it("creates", () => {',
        "    makeRepo();",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 13);
});

test("a helper that handles cleanup itself stays silent", () => {
    // Arrange — one registers t.after, the other removes on an error path.
    const helpers = [
        [
            "function makeRepo(t: { after(fn: () => void): void }): string {",
            '    const dir = mkdtempSync(join(tmpdir(), "case-"));',
            "    t.after(() => rmSync(dir, { recursive: true, force: true }));",
            "    return dir;",
            "}",
        ].join("\n"),
        [
            "function makeRepo(): string {",
            '    const dir = mkdtempSync(join(tmpdir(), "case-"));',
            "    try {",
            "        return dir;",
            "    } catch (error) {",
            "        rmSync(dir, { recursive: true, force: true });",
            "        throw error;",
            "    }",
            "}",
        ].join("\n"),
    ];
    const contents = helpers.map((helper) =>
        [
            'import { it, after } from "node:test";',
            'import { mkdtempSync, rmSync } from "node:fs";',
            'import { tmpdir } from "node:os";',
            'import { join } from "node:path";',
            "",
            helper,
            "",
            'it("creates", (t) => {',
            "    makeRepo(t);",
            "});",
            "",
            "after(() => {",
            '    rmSync(join(tmpdir(), "case-"), { recursive: true, force: true });',
            "});",
        ].join("\n"),
    );

    // Act
    const found = contents.map((content) =>
        reviewTestSources([{ path: "a.test.ts", content }]).filter((finding) =>
            finding.rule.startsWith("temp-cleanup"),
        ),
    );

    // Assert
    assert.deepEqual(
        found,
        contents.map(() => []),
    );
});

test("a why-note suppresses a temp helper finding", () => {
    // Arrange
    const content = [
        'import { it, after } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        "const roots: string[] = [];",
        "async function makeRepo(): Promise<string> {",
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    roots.push(dir);",
        "    return dir;",
        "}",
        "",
        "// Why use temp-cleanup-after here: the suite shares one fixture root",
        "// and removes it once the whole file has finished.",
        'it("creates", async () => {',
        "    await makeRepo();",
        "});",
        "",
        "after(async () => {",
        "    await rm(roots[0], { recursive: true, force: true });",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-after",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a temp root created through a helper stays unread", () => {
    // Arrange — `createRoot` is opaque to the lexical read.
    const content = [
        'import { it } from "node:test";',
        "",
        'it("creates", async () => {',
        "    const root = await createRoot();",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("mkdtempSync with no cleanup reports temp-cleanup-missing", () => {
    // Arrange
    const content = [
        'import { it } from "node:test";',
        'import { mkdtempSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("creates", () => {',
        '    mkdtempSync(join(tmpdir(), "case-"));',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
});

test("only the leaking test in a mixed file reports", () => {
    // Arrange — one test removes its root, its sibling does not.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("cleans", async () => {',
        '    const dir = await mkdtemp(join(tmpdir(), "clean-"));',
        "    await rm(dir, { recursive: true });",
        "});",
        "",
        'it("leaks", async () => {',
        '    await mkdtemp(join(tmpdir(), "leak-"));',
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.line, 11);
});

test("an after() hook that removes nothing leaves the missing rule reporting", () => {
    // Arrange — the sibling rule needs a cleaning hook; this one does not clean.
    const content = [
        TEMP_IMPORT,
        'it("creates", async () => {',
        '    await mkdtemp(join(tmpdir(), "case-"));',
        "});",
        "",
        "after(() => {",
        "    completed = true;",
        "});",
    ].join("\n");

    // Act
    const rules = reviewTestSources([{ path: "a.test.ts", content }])
        .map((finding) => finding.rule)
        .filter((rule) => rule.startsWith("temp-cleanup"));

    // Assert
    assert.deepEqual(rules, ["temp-cleanup-missing"]);
});

test("an afterEach nested in a describe is read as prompt", () => {
    // Arrange — the scope ceiling: nesting does not hide a cleaning hook.
    const content = [
        'import { describe, it, afterEach } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'describe("suite", () => {',
        "    afterEach(async () => {",
        '        await rm(join(tmpdir(), "case-"), { recursive: true });',
        "    });",
        "",
        '    it("creates", async () => {',
        '        await mkdtemp(join(tmpdir(), "case-"));',
        "    });",
        "});",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a removal in the body without try/finally is read as prompt", () => {
    // Arrange — the read is any removal in the test body; try/finally is the
    // shape the message recommends, not the only accepted one.
    const content = [
        'import { it } from "node:test";',
        'import { mkdtemp, rm } from "node:fs/promises";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        "",
        'it("cleans", async () => {',
        '    const dir = await mkdtemp(join(tmpdir(), "case-"));',
        "    await rm(dir, { recursive: true });",
        "});",
    ].join("\n");

    // Act
    const rules = reviewTestSources([{ path: "a.test.ts", content }])
        .map((finding) => finding.rule)
        .filter((rule) => rule.startsWith("temp-cleanup"));

    // Assert
    assert.deepEqual(rules, []);
});

test("a literal seed outside any test omits the test name", () => {
    // Arrange
    const content =
        "fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: 1 });";

    // Act
    const [finding] = propertySeedFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.equal(finding?.rule, "unrouted-property-seed");
    assert.doesNotMatch(finding?.message ?? "", / in test /u);
});

test("reports a C# law whose name begins with an underscore using the full name as family", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void _ForAnyValidCustomer_RestoresOriginal(Customer original)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-missing",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(
        findings[0]?.message ?? "",
        /_ForAnyValidCustomer_RestoresOriginal_WhenTheImplementationIsMutated_IsFalsified/u,
    );
});

test("a canary method outside a class adds no class to the canary set", () => {
    // Arrange
    const content = [
        "[Fact]",
        "public void Thing_WhenTheImplementationIsMutated_IsFalsified()",
        "{",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-missing",
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a TypeScript law whose name begins with an underscore uses the full name as family", () => {
    // Arrange
    const content = nodeSource(fastCheckLawNamed("_checks"));

    // Act
    const findings = missingCanaryFindings(content);

    // Assert
    assert.equal(findings.length, 1);
    assert.match(
        findings[0]?.message ?? "",
        /_checks_WhenTheImplementationIsMutated_IsFalsified/u,
    );
});

test("a canary declaration without a body has no readable matrix", () => {
    // Arrange
    const content = nodeSource(
        'test("subject_WhenTheImplementationIsMutated_IsFalsified");',
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.equal(findings.length, 1);
});

test("a TypeScript canary whose matrix bracket is unclosed is read to the body end", () => {
    // Arrange — there is no closing square bracket anywhere after the table.
    const content = nodeSource(
        fastCheckLawNamed("subject_ForAnyValue_HoldsTheLaw"),
        [
            'test("subject_WhenTheImplementationIsMutated_IsFalsified", () => {',
            '    const failed = [{ because: "control", expected: true, judge: () => true };',
            "    assert.ok(true);",
            "}));",
        ].join("\n"),
    );

    // Act
    const findings = canaryShapeFindingsOf(content);

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a JavaScript law at the top of the file lacking a docblock", () => {
    // Arrange — the framework marker sits after the declaration.
    const content = [
        'test("case", () => {',
        "    fc.assert(fc.property(fc.integer(), (value) => value === value), { seed: PROPERTY_SEED });",
        "});",
        "// node:test",
    ].join("\n");

    // Act
    const findings = docblockFindingsOf({
        path: "a.property.test.ts",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /docblock summary/u);
});

test("reports the PropertyTests remedy for a property class lacking the Tests suffix", () => {
    // Arrange
    const content = [
        "public sealed class Math",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law(Customer original)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "Math.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /MathPropertyTests/u);
});

test("reports the SubjectPropertyTests remedy for a property class named Tests", () => {
    // Arrange
    const content = [
        "public sealed class Tests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law(Customer original)",
        "    {",
        "    }",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "misplaced-property",
        path: "Tests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /SubjectPropertyTests/u);
});

test("a bodiless property method is silent when its arbitrary is registered at the method", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal();",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "unregistered-property-arbitrary",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for an fc.property call lacking a generator argument", () => {
    // Arrange
    const content = declaredBody(
        "    fc.assert(fc.property(), { seed: PROPERTY_SEED });",
    );

    // Act
    const findings = unnamedGeneratorFindingsOf({
        path: "a.test.ts",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("skips a bracketed line above the C# attribute block when looking for a summary", () => {
    // Arrange
    const content = [
        "public class MathPropertyTests",
        "{",
        "    /// <summary>Every value is preserved.</summary>",
        "    [1]",
        "    [Property]",
        "    public void Law(int value) { }",
        "}",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a C# remarks docblock that starts at the top of the file", () => {
    // Arrange
    const content = [
        "/// <remarks>Not a summary.</remarks>",
        "[Property]",
        "public void Law(int value) { }",
    ].join("\n");

    // Act
    const findings = csharpDocblockFindingsOf({
        path: "MathPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /<summary>/u);
});

test("stays silent for a filter after an unmatched close paren", () => {
    // Act
    const findings = reviewTestSources([
        { path: "a.test.ts", content: ").filter((value) => value > 0);" },
    ]);

    // Assert
    assert.deepEqual(findings, []);
});

test("a bodiless C# law has no clause-name finding", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law();",
        "",
        "    private static bool HasName(Customer original) => original.Name.Length > 0;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-clause-name",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a bodiless C# law has no clause coverage", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law();",
        "",
        "    public static TheoryData<MutationCase> Mutations() =>",
        "    [",
        '        new MutationCase("control", Expected: true, () => true)',
        "    ];",
        "",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        "    public void Law_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation) { }",
        "",
        "    private static bool HasName(Customer original) => original.Name.Length > 0;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent when a canary row calls every C# law clause", () => {
    // Arrange
    const content = canaryCoverageClass({
        rows: [
            '        new MutationCase("control: the real operation restores the customer", Expected: true,',
            "            () => HasAName(Original) && IsRecoveredByParsing(CustomerXml.Render, CustomerXml.Parse, Original))",
        ],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("reports a C# clause once when two laws of a family call it", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law_A(Customer original)",
        "    {",
        "        bool restored = HasName(original);",
        "    }",
        "",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law_B(Customer original)",
        "    {",
        "        bool restored = HasName(original);",
        "    }",
        "",
        "    public static TheoryData<MutationCase> Mutations() =>",
        "    [",
        '        new MutationCase("control", Expected: true, () => true)',
        "    ];",
        "",
        "    [Theory]",
        "    [MemberData(nameof(Mutations))]",
        "    public void Law_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation) { }",
        "",
        "    private static bool HasName(Customer original) => original.Name.Length > 0;",
        "}",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /HasName/u);
});

test("stays silent for a canary matrix whose member body has no constructor rows", () => {
    // Arrange
    const content = canaryCoverageClass({
        rows: ["        new List<MutationCase>()"],
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("stays silent for a MemberData attribute that does not name a member", () => {
    // Arrange
    const content = canaryCoverageClass({
        attributes: "[Theory]\n    [MemberData]",
    });

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-control-row",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a canary outside a property class still filters by container", () => {
    // Arrange
    const content = [
        "public sealed class CustomerXmlPropertyTests",
        "{",
        "    [Property(Arbitrary = [typeof(CustomerArbitraries)])]",
        "    public void Law(Customer original)",
        "    {",
        "    }",
        "}",
        "",
        "[Theory]",
        "public void Law_WhenTheImplementationIsMutated_IsFalsified() { }",
    ].join("\n");

    // Act
    const findings = propertyFindingsOf({
        rule: "property-canary-clause-coverage",
        path: "CustomerXmlPropertyTests.cs",
        content,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a frozen C# replay literal without a comma is still reported", () => {
    // Arrange
    const content = replayAttribute('"20261126"');

    // Act
    const [finding] = propertySeedFindingsOf({
        path: "MathTests.cs",
        content,
    });

    // Assert
    assert.equal(finding?.rule, "unrouted-property-seed");
    assert.match(finding?.message ?? "", /frozen FsCheck replay/u);
});

test("names a nested block before else as both branches asserting", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'test("works", () => {',
        "    if (x) { if (y) { assert.ok(y); } } else { assert.ok(!x); }",
        "});",
    ].join("\n");

    // Act
    const findings = reviewAll([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "else-branch-assertion",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /both branches assert/u);
});

test("names a braceless if without a semicolon before else as else-only", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        'test("works", () => {',
        "    if (x) assert.ok(x) else { assert.ok(!x); }",
        "});",
    ].join("\n");

    // Act
    const findings = reviewAll([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "else-branch-assertion",
    );

    // Assert
    assert.equal(findings.length, 1);
    assert.match(findings[0]?.message ?? "", /else branch asserts/u);
});

test("a why-note suppresses the missing-structure finding", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "// Why use missing-structure here: the body is a one-line smoke check",
        'test("works", () => { assert.ok(true); });',
    ].join("\n");

    // Act
    const findings = reviewAll([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "missing-structure",
    );

    // Assert
    assert.deepEqual(findings, []);
});

test("a long catch header is truncated in the swallowed-exception evidence", () => {
    // Arrange
    const longName = `error${"x".repeat(110)}`;
    const content = [
        'import { test } from "node:test";',
        'test("works", () => {',
        `    try { work(); } catch (${longName}) { log(${longName}); }`,
        "});",
    ].join("\n");

    // Act
    const [finding] = reviewTestSources([
        { path: "a.test.ts", content },
    ]).filter((item) => item.rule === "swallowed-exception");

    // Assert
    assert.match(finding?.message ?? "", /\.\.\."/u);
});

test("an unclosed after hook is read to the end of the source", () => {
    // Arrange
    const content = [
        'import { test } from "node:test";',
        "after(",
        'test("leaks", () => { mkdtempSync("tmp"); });',
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "temp-cleanup-missing",
    );

    // Assert
    assert.equal(findings.length, 1);
});

test("findings sharing file, line and rule keep a zero comparator", () => {
    // Arrange
    const content =
        'import { test } from "node:test";\ntest.only("a", () => {}); test.only("b", () => {});';

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "focused-test",
    );

    // Assert
    assert.equal(findings.length, 2);
    assert.deepEqual(
        findings.map((finding) => finding.line),
        [2, 2],
    );
});

test("a compound assertion whose closing paren is absent is still read to the body end", () => {
    // Arrange — a function body has no arrow search, so the body ends at its brace.
    const content = [
        'import { test } from "node:test";',
        'test("works", function () {',
        "    assert.ok(a && b;",
        "}));",
    ].join("\n");

    // Act
    const findings = reviewTestSources([{ path: "a.test.ts", content }]).filter(
        (finding) => finding.rule === "compound-assertion",
    );

    // Assert
    assert.equal(findings.length, 1);
});
