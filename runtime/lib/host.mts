// lib/host.mts — step-facing facade over the runtime's declared host adapters.
//
// Environment and temp-root primitives live in runtime/lib/scratch.mts
// ("env"); the wall-clock date and stderr line live in runtime/lib/timings.mts
// ("clock", "process"). This module itself holds no effects, so the frontier
// stays on the existing base declarations.

export { processEnvironment, readEnv, tmpdir } from "./scratch.mts";
export { todayIso, writeStderrLine } from "./timings.mts";
