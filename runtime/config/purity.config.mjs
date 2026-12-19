// Purity/CQS config — baked in runtime/config/ and selected by the purity step
// with an explicit --config. The step owns file selection, so this config is
// intentionally blind to the consumer's own eslint.config.*, ignores and inline
// disable comments: it runs the pinned parser and only the local rules.
//
// The per-file policy travels through the JSON file named by
// DEFINED_PURITY_POLICY_FILE (produced by core/purity.mts), because a baked
// config cannot read the consumer's .defined.json. A file rather than an
// environment variable: Linux caps one environment string at 128 KiB and an
// `allow` boundary's deny set can overrun it. Each rule looks its own file up
// by exact repo-relative path; ESLint's `files` globbing is deliberately not
// used for selection.
//
// Canonical copy:
// https://github.com/markstanden/defined/blob/main/runtime/config/purity.config.mjs

import { readFileSync } from "node:fs";

import tseslint from "typescript-eslint";

import {
    adapterSurfaceRule,
    cqsCommandRule,
    cqsQueryRule,
    cqsTargetsRule,
    effectAdapterRule,
    importBoundaryRule,
    pureModuleRule,
} from "./purity-rules.mjs";

// Every advertised JS/TS extension is configured explicitly (the step filters
// the git inventory to the same set in core/js-files.mts).
const PURITY_FILES = [
    "**/*.js",
    "**/*.mjs",
    "**/*.cjs",
    "**/*.jsx",
    "**/*.ts",
    "**/*.mts",
    "**/*.cts",
    "**/*.tsx",
];

function policyFromFile() {
    const path = process.env.DEFINED_PURITY_POLICY_FILE;
    if (path === undefined || path === "") {
        throw new Error(
            "purity: DEFINED_PURITY_POLICY_FILE is unset — run the purity step, not eslint directly",
        );
    }
    let raw;
    try {
        raw = readFileSync(path, "utf8");
    } catch {
        throw new Error("purity: DEFINED_PURITY_POLICY_FILE cannot be read");
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error("purity: DEFINED_PURITY_POLICY_FILE is not valid JSON");
    }
    return parsed;
}

const policy = policyFromFile();
const options = { policy };

export default [
    {
        files: PURITY_FILES,
        languageOptions: {
            parser: tseslint.parser,
            parserOptions: {
                ecmaVersion: "latest",
                sourceType: "module",
                jsx: true,
            },
        },
        plugins: {
            defined: {
                rules: {
                    "pure-module": pureModuleRule,
                    "cqs-command": cqsCommandRule,
                    "cqs-query": cqsQueryRule,
                    "cqs-targets": cqsTargetsRule,
                    "effect-adapter": effectAdapterRule,
                    "adapter-surface": adapterSurfaceRule,
                    "import-boundary": importBoundaryRule,
                },
            },
        },
        linterOptions: { reportUnusedDisableDirectives: "off" },
        rules: {
            "defined/pure-module": ["error", options],
            "defined/cqs-targets": ["error", options],
            "defined/cqs-command": ["error", options],
            "defined/cqs-query": ["error", options],
            "defined/effect-adapter": ["error", options],
            "defined/adapter-surface": ["error", options],
            "defined/import-boundary": ["error", options],
        },
    },
];
