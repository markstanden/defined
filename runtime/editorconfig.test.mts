// Tests for standards/.editorconfig: its sections scope the properties seeded
// into every consumer. EditorConfig assigns each key to the nearest preceding
// section header, so a path-scoped block placed mid-file silently steals the
// house .NET settings from production C# files.
// Run: node --test runtime/editorconfig.test.mts

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

interface Section {
    /** Section header glob. */
    selector: string;
    /** Properties in declaration order. */
    entries: Map<string, string>;
}

const TEST_RELAXATIONS = [
    "dotnet_diagnostic.CA1707.severity",
    "dotnet_diagnostic.CA1515.severity",
];

/** Parse an EditorConfig document into its ordered sections. */
function parseSections({ text }: { text: string }): Section[] {
    const sections: Section[] = [];
    let current: Section | undefined;
    for (const raw of text.split(/\r?\n/u)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#") || line.startsWith(";")) {
            continue;
        }
        const header = /^\[(.+)\]$/u.exec(line);
        if (header !== null) {
            current = { selector: header[1]!, entries: new Map() };
            sections.push(current);
            continue;
        }
        const separator = line.indexOf("=");
        if (current !== undefined && separator !== -1) {
            const key = line.slice(0, separator).trim();
            const value = line.slice(separator + 1).trim();
            current.entries.set(key, value);
        }
    }
    return sections;
}

async function readSections(): Promise<Section[]> {
    const text = await readFile(
        join(import.meta.dirname, "..", "standards", ".editorconfig"),
        "utf8",
    );
    return parseSections({ text });
}

function ownerOf({
    sections,
    key,
}: {
    sections: readonly Section[];
    key: string;
}): string | undefined {
    return sections.find((section) => section.entries.has(key))?.selector;
}

test("the seeded editorconfig scopes every house .NET setting to all C# files", async () => {
    // Arrange
    const sections = await readSections();

    // Act
    const owners = new Set(
        sections
            .filter((section) =>
                [...section.entries.keys()].some(
                    (key) =>
                        /^(?:dotnet|csharp)_/u.test(key) &&
                        !TEST_RELAXATIONS.includes(key),
                ),
            )
            .map((section) => section.selector),
    );

    // Assert
    assert.deepEqual(owners, new Set(["*.cs"]));
});

test("the seeded editorconfig scopes xUnit relaxations to test C# files", async () => {
    // Arrange
    const sections = await readSections();

    // Act
    const owners = new Set(
        TEST_RELAXATIONS.map((key) => ownerOf({ sections, key })),
    );

    // Assert
    assert.deepEqual(owners, new Set(["tests/**/*.cs"]));
});

test("the seeded editorconfig names field constants PascalCase and local constants camelCase", async () => {
    // Arrange
    const sections = await readSections();
    const entries =
        sections.find((section) => section.selector === "*.cs")?.entries ??
        new Map<string, string>();
    const keys = [
        "dotnet_naming_symbols.constants.applicable_kinds",
        "dotnet_naming_rule.constants_should_be_pascal_case.severity",
        "dotnet_naming_symbols.local_constants.applicable_kinds",
        "dotnet_naming_symbols.local_constants.required_modifiers",
        "dotnet_naming_rule.local_constants_should_be_camel_case.severity",
        "dotnet_naming_style.local_constant_style.capitalization",
    ];

    // Act
    const actual = new Map(keys.map((key) => [key, entries.get(key)]));

    // Assert
    assert.deepEqual(
        actual,
        new Map([
            ["dotnet_naming_symbols.constants.applicable_kinds", "field"],
            [
                "dotnet_naming_rule.constants_should_be_pascal_case.severity",
                "warning",
            ],
            ["dotnet_naming_symbols.local_constants.applicable_kinds", "local"],
            [
                "dotnet_naming_symbols.local_constants.required_modifiers",
                "const",
            ],
            [
                "dotnet_naming_rule.local_constants_should_be_camel_case.severity",
                "warning",
            ],
            [
                "dotnet_naming_style.local_constant_style.capitalization",
                "camel_case",
            ],
        ]),
    );
});
