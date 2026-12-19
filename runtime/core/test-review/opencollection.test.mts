// Tests for core/test-review/opencollection.mts: the line-oriented request and
// environment readers. Run: node --test runtime/core/test-review/opencollection.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    isEnvironmentPath,
    readCollectionRequest,
    readEnvironmentVariables,
} from "./opencollection.mts";

/** A minimal OpenCollection http request. */
function request(extra: readonly string[] = []): string {
    return [
        "info:",
        "  name: Get users",
        "  type: http",
        "http:",
        "  method: GET",
        "  url: https://api.example.test/users",
        ...extra,
        "runtime:",
        "  assertions:",
        "    - expression: res.status == 200",
    ].join("\n");
}

test("a non-request file reads as null", () => {
    // Act
    const parsed = readCollectionRequest({
        path: "notes.yml",
        content: "info:\n  name: Not a request\n",
    });

    // Assert
    assert.equal(parsed, null);
});

test("a request without a name falls back to the file name", () => {
    // Arrange
    const content = [
        "info:",
        "  type: http",
        "http:",
        "  url: {{baseUrl}}/x",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({
        path: "collections/users/get.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.name, "get.bru");
});

test("a request without a name strips trailing slashes from the path fallback", () => {
    // Arrange
    const content = [
        "info:",
        "  type: http",
        "http:",
        "  url: {{baseUrl}}/x",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({
        path: "collections/users/",
        content,
    });

    // Assert
    assert.equal(parsed?.name, "users");
});

test("a request without a name uses an empty fallback for a root-only path", () => {
    // Arrange
    const content = [
        "info:",
        "  type: http",
        "http:",
        "  url: {{baseUrl}}/x",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({ path: "/", content });

    // Assert
    assert.equal(parsed?.name, "");
});

test("a request without a name keeps a backslash in the path fallback", () => {
    // Arrange
    const content = [
        "info:",
        "  type: http",
        "http:",
        "  url: {{baseUrl}}/x",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({
        path: "a\\b.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.name, "a\\b.bru");
});

test("a quoted info name is unquoted", () => {
    // Arrange
    const content = [
        "info:",
        '  name: "Get users"',
        "  type: http",
        "http:",
        "  url: {{baseUrl}}/users",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.name, "Get users");
});

test("a literal url is recorded", () => {
    // Arrange
    const content = request();

    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content,
    });

    // Assert
    assert.deepEqual(parsed?.url, {
        line: 6,
        text: "url: https://api.example.test/users",
    });
});

test("a templated authority is not a literal url", () => {
    // Arrange
    const content = [
        "info:",
        "  name: Get users",
        "  type: http",
        "http:",
        "  method: GET",
        "  url: https://{{host}}/users",
        "runtime:",
        "  assertions:",
        "    - expression: res.status == 200",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.url, null);
});

test("a literal credential inside the auth block is recorded", () => {
    // Arrange
    const content = request([
        "  auth:",
        "    bearer:",
        '      token: "literal-secret"',
    ]);

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.credential?.text, "token: <literal>");
});

test("a templated credential is ignored", () => {
    // Arrange
    const content = request([
        "  auth:",
        "    bearer:",
        "      token: {{token}}",
    ]);

    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.credential, null);
});

test("a credential outside the auth block is ignored", () => {
    // Arrange
    const content = request([
        "  headers:",
        "    - name: authorization",
        "      value: token",
    ]);

    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content,
    });

    // Assert
    assert.equal(parsed?.credential, null);
});

test("the auth block ends at the next section or a less-indented line", () => {
    // Arrange — the credential sits after the auth block closed.
    const content = request([
        "  auth:",
        "    bearer:",
        "  timeout: 10",
        "  headers:",
        "    - name: authorization",
        "      token: literal-secret",
    ]);

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.credential, null);
});

test("an expression row marks assertions", () => {
    // Act
    const parsed = readCollectionRequest({
        path: "get.bru",
        content: request(),
    });

    // Assert
    assert.equal(parsed?.hasAssertions, true);
});

test("a tests script with non-blank code is recorded", () => {
    // Arrange
    const content = [
        "info:",
        "  name: Get users",
        "  type: http",
        "http:",
        "  method: GET",
        "  url: {{baseUrl}}/users",
        "runtime:",
        "  scripts:",
        "    - type: tests",
        "      code: |",
        "        test('works', () => {});",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.hasTestsScript, true);
});

test("a tests script code block at end of file with no text is not recorded", () => {
    // Arrange
    const content = [
        "info:",
        "  name: Get users",
        "  type: http",
        "http:",
        "  method: GET",
        "  url: {{baseUrl}}/users",
        "runtime:",
        "  scripts:",
        "    - type: tests",
        "      code: |",
        "",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.hasTestsScript, false);
});

test("lines in an unknown section leave the request unchanged", () => {
    // Arrange
    const content = request(["meta:", "  owner: team"]);

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.name, "Get users");
});

test("a tests script with only blank code is not recorded", () => {
    // Arrange
    const content = [
        "info:",
        "  name: Get users",
        "  type: http",
        "http:",
        "  method: GET",
        "  url: {{baseUrl}}/users",
        "runtime:",
        "  scripts:",
        "    - type: tests",
        "      code: |",
        "",
        "    - type: after-response",
        "      code: |",
        "        test('works', () => {});",
    ].join("\n");

    // Act
    const parsed = readCollectionRequest({ path: "get.bru", content });

    // Assert
    assert.equal(parsed?.hasTestsScript, false);
});

test("environment variables are read with value, secret and line", () => {
    // Arrange
    const content = [
        "variables:",
        "  - name: baseUrl",
        "    value: https://api.example.test",
        "  - name: token",
        '    value: "secret"',
        "    secret: true",
    ].join("\n");

    // Act
    const variables = readEnvironmentVariables(content);

    // Assert
    assert.deepEqual(
        variables.map(({ name, value, secret, line }) => ({
            name,
            value,
            secret,
            line,
        })),
        [
            {
                name: "baseUrl",
                value: "https://api.example.test",
                secret: false,
                line: 2,
            },
            { name: "token", value: "secret", secret: true, line: 4 },
        ],
    );
});

test("an environment entry without a value reads as empty", () => {
    // Arrange
    const content = ["variables:", "  - name: empty"].join("\n");

    // Act
    const variables = readEnvironmentVariables(content);

    // Assert
    assert.deepEqual(variables, [
        { name: "empty", value: "", secret: false, line: 2 },
    ]);
});

test("an environment entry with an unknown field ignores the field", () => {
    // Arrange
    const content = ["variables:", "  - name: baseUrl", "    type: text"].join(
        "\n",
    );

    // Act
    const variables = readEnvironmentVariables(content);

    // Assert
    assert.deepEqual(variables, [
        { name: "baseUrl", value: "", secret: false, line: 2 },
    ]);
});

test("an environment entry with no value on its item line reads as empty", () => {
    // Arrange
    const content = ["variables:", "  - name:"].join("\n");

    // Act
    const variables = readEnvironmentVariables(content);

    // Assert
    assert.deepEqual(variables, [
        { name: "", value: "", secret: false, line: 2 },
    ]);
});

test("only environments yaml paths are environment files", () => {
    // Arrange
    const paths = [
        "collections/environments/local.yml",
        "collections/environments/local.yaml",
        "collections/local.yml",
        "environments/local.json",
    ];

    // Act
    const results = paths.map((path) => isEnvironmentPath(path));

    // Assert
    assert.deepEqual(results, [true, true, false, false]);
});
