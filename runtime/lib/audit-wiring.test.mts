// Tests for lib/audit-wiring.mts: production defaults and audit report flow.
// Run: node --test runtime/lib/audit-wiring.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { trackedFiles } from "../../lib/git.mts";
import { run } from "../../lib/proc.mts";
import type { DefinedConfig } from "./config.mts";
import { loadWorkingConfig } from "./config.mts";
import { parseConfigText } from "../core/config-parse.mts";
import type { Diagnostic } from "../core/report.mts";
import { BASE_REF_ENV } from "./base-tree.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { nodeFs } from "./adapters/fs.mts";
import { isKnownTopic } from "./explain-topics.mts";
import {
    auditReport,
    resolveAuditDeps,
    type AuditDeps,
} from "./audit-wiring.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);

function result({
    status = 0,
    stdout = "",
    stderr = "",
}: {
    status?: number;
    stdout?: string;
    stderr?: string;
} = {}) {
    return {
        status,
        stdout,
        stderr,
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

function fakeEnv(values: Record<string, string | undefined> = {}): Environment {
    return {
        read: ({ name }) => values[name],
        all: () => ({ ...values }),
        tmpdir: () => "/tmp",
        homedir: () => "/home",
        cpuModel: () => "Test CPU",
        logicalCores: () => 8,
    };
}

function missingFile(): Error {
    const error = new Error("ENOENT") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    return error;
}

function fakeReadText(files: Record<string, string | Error>) {
    const reads: string[] = [];
    const fn = async ({ path }: { path: string }): Promise<string> => {
        reads.push(path);
        const relative = path.startsWith("/repo/")
            ? path.slice("/repo/".length)
            : path;
        const value = files[relative];
        if (value === undefined) {
            throw missingFile();
        }
        if (value instanceof Error) {
            throw value;
        }
        return value;
    };
    return { reads, fn };
}

function parseOutput(line: string): {
    status: string;
    findings?: Diagnostic[];
    scope?: Record<string, unknown>;
} {
    return JSON.parse(line) as {
        status: string;
        findings?: Diagnostic[];
        scope?: Record<string, unknown>;
    };
}

test("resolveAuditDeps_empty_usesProductionDefaults", () => {
    // Act
    const resolved = resolveAuditDeps();

    // Assert
    assert.equal(resolved.env, nodeEnv);
    assert.equal(resolved.runner, run);
    assert.equal(resolved.trackedFilesFn, trackedFiles);
    assert.equal(resolved.loadConfigFn, loadWorkingConfig);
    assert.equal(resolved.readTextFn, nodeFs.readText);
    assert.equal(resolved.baseRefEnv, BASE_REF_ENV);
    assert.equal(resolved.isKnownRuleFn, isKnownTopic);
});

test("resolveAuditDeps_explicitOverrides_takePrecedence", () => {
    // Arrange
    const env = fakeEnv({ DEFINED_BASE_REF: "ignored" });
    const runner = (() => {
        throw new Error("runner must not run");
    }) as unknown as typeof run;
    const trackedFilesFn = async () => [];
    const loadConfigFn = async () => undefined;
    const readTextFn = async () => "";
    const isKnownRuleFn = () => true;
    const deps: AuditDeps = {
        env,
        runner,
        trackedFilesFn,
        loadConfigFn,
        readTextFn,
        baseRefEnv: "CUSTOM_BASE_REF",
        isKnownRuleFn,
    };

    // Act
    const resolved = resolveAuditDeps(deps);

    // Assert
    assert.deepEqual(resolved, {
        env,
        runner,
        trackedFilesFn,
        loadConfigFn,
        readTextFn,
        baseRefEnv: "CUSTOM_BASE_REF",
        isKnownRuleFn,
    });
});

test("auditReport_repoMode_returnsConfigDeclarationAndMarkerFindings", async () => {
    // Arrange
    const configText = JSON.stringify({ eslint: { disable: true } });
    const { fn: readTextFn } = fakeReadText({
        ".defined.json": configText,
        "src/a.mts": "// eslint-disable-next-line\nconst x = 1;\n",
        "src/b.test.mts": 'test.skip("later", () => {});\n',
        "README.md": "eslint-disable\n",
        "meta.json": '{"note":"NOSONAR"}\n',
    });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "full",
        deps: {
            trackedFilesFn: async () => [
                "src/a.mts",
                "src/b.test.mts",
                "README.md",
                "meta.json",
            ],
            readTextFn,
            loadConfigFn: async () => ({
                version: "",
                eslint: { disable: true },
            }),
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(parsed.scope, {
        mode: "repo",
        files: ["src/a.mts", "src/b.test.mts"],
    });
    assert.deepEqual(
        (parsed.findings ?? []).map((finding) => [
            finding.rule,
            finding.file,
            finding.line ?? null,
        ]),
        [
            ["audit/config-weakening", ".defined.json", null],
            ["audit/purity-undeclared", ".defined.json", null],
            ["audit/suppression-marker", "src/a.mts", 1],
            ["audit/skip-or-focus", "src/b.test.mts", 1],
        ],
    );
    assert.ok(
        (parsed.findings ?? []).every((finding) =>
            finding.hint?.startsWith("defined explain audit/"),
        ),
    );
});

test("auditReport_filesMode_scansOnlyTheNamedFiles", async () => {
    // Arrange
    const configText = "{}";
    const config = {
        version: "",
        purity: { pureModules: ["src/**"] },
    } as DefinedConfig;
    const { reads, fn: readTextFn } = fakeReadText({
        ".defined.json": configText,
        "src/a.mts": "// NOSONAR\n",
        "src/b.mts": 'test.skip("later", () => {});\n',
        "src/c.mts": "// NOSONAR\n",
    });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "files",
        files: ["src/b.mts"],
        presentation: "full",
        deps: {
            trackedFilesFn: async () => ["src/a.mts", "src/b.mts", "src/c.mts"],
            readTextFn,
            loadConfigFn: async () => config,
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(parsed.scope, { mode: "files", files: ["src/b.mts"] });
    assert.deepEqual(
        (parsed.findings ?? []).map((finding) => [
            finding.rule,
            finding.file,
            finding.line,
        ]),
        [["audit/skip-or-focus", "src/b.mts", 1]],
    );
    assert.deepEqual(
        reads.filter((path) => path.includes("/src/")),
        ["/repo/src/b.mts"],
    );
});

function diffRunner({
    calls,
    refs,
    diffOutput,
    untrackedOutput,
}: {
    calls: string[];
    refs: Record<string, string>;
    diffOutput: string;
    untrackedOutput: string;
}) {
    return (async ({ cmd, args = [] }: { cmd: string; args?: string[] }) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        if (args[0] === "rev-parse") {
            const sha = refs[args[3]!];
            return sha === undefined
                ? result({ status: 1, stderr: "fatal: bad revision" })
                : result({ stdout: `${sha}\n` });
        }
        if (args[0] === "merge-base") {
            return result({ stdout: `${MERGE_BASE}\n` });
        }
        if (args[0] === "--no-optional-locks") {
            return result({ stdout: diffOutput });
        }
        if (args[0] === "ls-files") {
            return result({ stdout: untrackedOutput });
        }
        return result({ status: 1, stderr: "unexpected command" });
    }) as typeof run;
}

function diffConfig(): DefinedConfig {
    const text = JSON.stringify({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/a.mts": ["fs"] },
            },
        },
    });
    return parseConfigText({ content: text });
}

test("auditReport_filesModeWithoutFiles_usesEmptyMarkerScope", async () => {
    // Arrange
    const config = {
        version: "",
        purity: { pureModules: ["src/**"] },
        scope: { include: ["src/**"] },
    } as DefinedConfig;

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "files",
        presentation: "full",
        deps: {
            trackedFilesFn: async () => ["src/a.mts", "src/b.mts", "other.ts"],
            readTextFn: fakeReadText({ ".defined.json": "{}" }).fn,
            loadConfigFn: async () => config,
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(parsed.scope, { mode: "files", files: [] });
    assert.deepEqual(parsed.findings, undefined);
});

test("auditReport_diffMode_scansChangedAndUntrackedFilesAndSkipsDeleted", async () => {
    // Arrange
    const calls: string[] = [];
    const configText = JSON.stringify({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/a.mts": ["fs"] },
            },
        },
    });
    const { fn: readTextFn } = fakeReadText({
        ".defined.json": configText,
        "src/a.mts": "// eslint-disable-next-line\n",
        "src/new.mts": 'test.skip("later", () => {});\n',
    });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "diff",
        base: "main",
        presentation: "full",
        deps: {
            trackedFilesFn: async () => ["src/a.mts", "src/old.mts"],
            readTextFn,
            loadConfigFn: async () => diffConfig(),
            runner: diffRunner({
                calls,
                refs: { "main^{commit}": BASE, "HEAD^{commit}": HEAD },
                diffOutput: "M\0src/a.mts\0D\0src/gone.mts\0",
                untrackedOutput: "src/new.mts\0",
            }),
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(parsed.scope, {
        mode: "diff",
        files: ["src/a.mts", "src/new.mts"],
        base: BASE,
        mergeBase: MERGE_BASE,
        head: HEAD,
    });
    assert.deepEqual(
        (parsed.findings ?? []).map((finding) => finding.rule),
        ["audit/suppression-marker", "audit/skip-or-focus"],
    );
    assert.equal(calls[0], "git rev-parse --verify --quiet main^{commit}");
});

test("auditReport_diffMode_usesDefinedBaseRefFromEnv", async () => {
    // Arrange
    const calls: string[] = [];

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "diff",
        presentation: "min",
        deps: {
            env: fakeEnv({ DEFINED_BASE_REF: "develop" }),
            trackedFilesFn: async () => [],
            readTextFn: fakeReadText({ ".defined.json": "{}" }).fn,
            loadConfigFn: async () => ({ version: "", purity: {} }),
            runner: diffRunner({
                calls,
                refs: { "develop^{commit}": BASE, "HEAD^{commit}": HEAD },
                diffOutput: "",
                untrackedOutput: "",
            }),
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    assert.equal(calls[0], "git rev-parse --verify --quiet develop^{commit}");
});

test("auditReport_diffMode_defaultsToOriginHead", async () => {
    // Arrange
    const calls: string[] = [];

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "diff",
        presentation: "min",
        deps: {
            env: fakeEnv(),
            trackedFilesFn: async () => [],
            readTextFn: fakeReadText({ ".defined.json": "{}" }).fn,
            loadConfigFn: async () => ({ version: "", purity: {} }),
            runner: diffRunner({
                calls,
                refs: {
                    "origin/HEAD^{commit}": BASE,
                    "HEAD^{commit}": HEAD,
                },
                diffOutput: "",
                untrackedOutput: "",
            }),
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    assert.equal(
        calls[0],
        "git rev-parse --verify --quiet origin/HEAD^{commit}",
    );
});

test("auditReport_unresolvableBase_returnsUsageError", async () => {
    // Arrange
    const calls: string[] = [];

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "diff",
        base: "nope",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => [],
            readTextFn: fakeReadText({ ".defined.json": "{}" }).fn,
            loadConfigFn: async () => ({ version: "", purity: {} }),
            runner: diffRunner({
                calls,
                refs: {},
                diffOutput: "",
                untrackedOutput: "",
            }),
        },
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "usage-error",
        message: 'base ref "nope" does not resolve to a commit in /repo',
    });
});

test("auditReport_gitInventoryFailure_returnsFailure", async () => {
    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => {
                throw new Error("git ls-files failed");
            },
            readTextFn: async () => "",
        },
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "failure",
        message: "git ls-files failed",
    });
});

test("auditReport_unreadableConfig_returnsFailure", async () => {
    // Arrange
    const denied = new Error("permission denied") as NodeJS.ErrnoException;
    denied.code = "EACCES";
    const { fn: readTextFn } = fakeReadText({ ".defined.json": denied });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => [],
            readTextFn,
        },
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "failure",
        message: "permission denied",
    });
});

test("auditReport_nonErrorFailure_stringifiesIt", async () => {
    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => {
                throw "plain failure";
            },
            readTextFn: async () => "",
        },
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "failure",
        message: "plain failure",
    });
});

test("auditReport_unreadableSourceFile_returnsFailure", async () => {
    // Arrange
    const denied = new Error("permission denied") as NodeJS.ErrnoException;
    denied.code = "EACCES";
    const { fn: readTextFn } = fakeReadText({
        ".defined.json": "{}",
        "src/a.mts": denied,
    });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => ["src/a.mts"],
            readTextFn,
            loadConfigFn: async () => ({ version: "", purity: {} }),
        },
    });

    // Assert
    assert.deepEqual(outcome, {
        kind: "failure",
        message: "permission denied",
    });
});

test("auditReport_invalidConfig_returnsOnlyConfigInvalid", async () => {
    // Arrange
    const { fn: readTextFn } = fakeReadText({ ".defined.json": "{" });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => [],
            readTextFn,
            loadConfigFn: async () => {
                throw new Error("must not load invalid config");
            },
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(
        (parsed.findings ?? []).map((finding) => finding.rule),
        ["audit/config-invalid"],
    );
});

test("auditReport_missingConfig_returnsOnlyPurityUndeclared", async () => {
    // Arrange
    const { fn: readTextFn } = fakeReadText({
        "src/a.mts": "export const x = 1;\n",
    });

    // Act
    const outcome = await auditReport({
        repoRoot: "/repo",
        mode: "repo",
        presentation: "min",
        deps: {
            trackedFilesFn: async () => ["src/a.mts"],
            readTextFn,
            loadConfigFn: async () => undefined,
            isKnownRuleFn: isKnownTopic,
        },
    });

    // Assert
    assert.equal(outcome.kind, "ok");
    if (outcome.kind !== "ok") {
        return;
    }
    const parsed = parseOutput(outcome.line);
    assert.deepEqual(
        (parsed.findings ?? []).map((finding) => finding.rule),
        ["audit/purity-undeclared"],
    );
});
