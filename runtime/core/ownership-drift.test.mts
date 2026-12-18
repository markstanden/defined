// Tests for core/ownership-drift.mts: advisory notices for consumer overrides
// that weaken the house floor.
// Run: node --test runtime/core/ownership-drift.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { DefinedConfig } from "../lib/config.mts";
import { configDrift } from "./ownership-drift.mts";

const EMPTY_CONFIG: DefinedConfig = { version: "" };

test("configDrift_cleanConfig_isEmpty", () => {
    // Act
    const notices = configDrift(EMPTY_CONFIG);

    // Assert
    assert.deepEqual(notices, []);
});

test("configDrift_eslintDisabled_reportsWeakenedHouseFloor", () => {
    // Act
    const notices = configDrift({
        version: "",
        eslint: { disable: true },
    });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.equal(notices[0]!.file, ".defined.json");
    assert.match(notices[0]!.message, /eslint\.disable/u);
});

test("configDrift_dotnetDisabled_reportsOneNotice", () => {
    // Act
    const notices = configDrift({ version: "", dotnet: { disable: true } });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.match(notices[0]!.message, /dotnet\.disable/u);
});

test("configDrift_typecheckDisabled_reportsOneNotice", () => {
    // Act
    const notices = configDrift({ version: "", typecheck: { disable: true } });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.equal(notices[0]!.file, ".defined.json");
    assert.match(notices[0]!.message, /typecheck\.disable/u);
});

test("configDrift_coverageLineBelowHouseMinimum_reportsOneNotice", () => {
    // Act
    const notices = configDrift({
        version: "",
        coverage: {
            node: {
                command: "npm run test:coverage",
                minimums: { line: 60 },
            },
        },
    });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.match(notices[0]!.message, /coverage\.node\.minimums\.line/u);
    assert.match(notices[0]!.message, /80/u);
});

test("configDrift_coverageLineAtHouseMinimum_reportsNothing", () => {
    // Act
    const notices = configDrift({
        version: "",
        coverage: {
            dotnet: { command: "dotnet test", minimums: { line: 80 } },
        },
    });

    // Assert
    assert.deepEqual(notices, []);
});

test("configDrift_coverageLineAboveHouseMinimum_reportsNothing", () => {
    // Act
    const notices = configDrift({
        version: "",
        coverage: {
            node: {
                command: "npm run test:coverage",
                minimums: { line: 81 },
            },
        },
    });

    // Assert
    assert.deepEqual(notices, []);
});

test("configDrift_scopeInclude_reportsTheNarrowedScope", () => {
    // Act
    const notices = configDrift({
        version: "",
        scope: { include: ["src/**", "tests/**"] },
    });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.equal(notices[0]!.file, ".defined.json");
    assert.match(
        notices[0]!.message,
        /scope\.include: narrows the content checks to 2 selector\(s\)/u,
    );
});

test("configDrift_reportsScopeWithoutTheBootstrapPhase", () => {
    // Act
    const notices = configDrift({
        version: "",
        scope: { include: ["src/**"] },
    });

    // Assert
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "config");
    assert.match(notices[0]!.message, /1 selector\(s\)/u);
});
