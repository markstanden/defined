// Tests for runtime/lib/adapters/env.mts: the Environment port and node adapter.
// Run: node --test runtime/lib/adapters/env.test.mts

import assert from "node:assert/strict";
import {
    cpus as osCpus,
    homedir as osHomedir,
    tmpdir as osTmpdir,
} from "node:os";
import { test } from "node:test";

import { all, cpuModel, homedir, logicalCores, read, tmpdir } from "./env.mts";

const NAME = "DEFINED_ADAPTER_ENV_TEST";

function restoreEnv(previous: string | undefined): void {
    if (previous === undefined) {
        delete process.env[NAME];
    } else {
        process.env[NAME] = previous;
    }
}

// Why use ambient-environment here: the Environment adapter reads the live process environment; the test sets and restores a unique variable.
test("read returns the named environment value", () => {
    // Arrange
    const previous = process.env[NAME];
    process.env[NAME] = "abc";
    try {
        // Act
        const value = read({ name: NAME });

        // Assert
        assert.equal(value, "abc");
    } finally {
        restoreEnv(previous);
    }
});

// Why use ambient-environment here: the Environment adapter reads the live process environment; the test removes a unique variable and restores its prior value.
test("read returns undefined for an absent name", () => {
    // Arrange
    const previous = process.env[NAME];
    delete process.env[NAME];
    try {
        // Act
        const value = read({ name: NAME });

        // Assert
        assert.equal(value, undefined);
    } finally {
        restoreEnv(previous);
    }
});

// Why use ambient-environment here: all() snapshots the live process environment; the test sets and restores a unique variable.
test("all includes current environment entries", () => {
    // Arrange
    const previous = process.env[NAME];
    process.env[NAME] = "abc";
    try {
        // Act
        const environment = all();

        // Assert
        assert.equal(environment[NAME], "abc");
    } finally {
        restoreEnv(previous);
    }
});

// Why use ambient-environment here: the test sets a unique variable to prove all() returns a copy rather than aliasing process.env, then restores it.
test("all returns a copy that does not mutate the process environment", () => {
    // Arrange
    const previous = process.env[NAME];
    process.env[NAME] = "abc";
    try {
        const environment = all();

        // Act
        environment[NAME] = "changed";

        // Assert
        assert.equal(process.env[NAME], "abc");
    } finally {
        restoreEnv(previous);
    }
});

test("tmpdir returns the OS temporary directory", () => {
    // Act
    const dir = tmpdir();

    // Assert
    assert.equal(dir, osTmpdir());
});

// Why use ambient-environment here: the Environment adapter exposes the OS home directory; the test pins the expected value to the same platform query.
test("homedir returns the current user's home directory", () => {
    // Act
    const dir = homedir();

    // Assert
    assert.equal(dir, osHomedir());
});

// Why use ambient-environment here: the Environment adapter reads the host CPU description; the test pins the value to the same platform query.
test("cpuModel returns the first CPU model the OS reports", () => {
    // Act
    const model = cpuModel();

    // Assert
    assert.equal(model, osCpus()[0]?.model ?? "unknown");
});

test("cpuModel when the source reports no CPUs returns unknown", () => {
    // Act
    const model = cpuModel({ cpus: () => [] });

    // Assert
    assert.equal(model, "unknown");
});

// Why use ambient-environment here: the Environment adapter reads the host logical core count; the test pins it to the same platform query.
test("logicalCores returns the OS logical CPU count", () => {
    // Act
    const cores = logicalCores();

    // Assert
    assert.equal(cores, osCpus().length);
});
