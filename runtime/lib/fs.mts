// lib/fs.mts — step-facing fs facade over the runtime's declared fs adapter.
//
// Re-exports only the node:fs operations the steps need. The effects themselves
// stay declared on runtime/lib/ctx.mts (whose allow entry owns "fs"), so the
// steps remain orchestration code without adding a new exemption to the base
// policy.

export {
    cpSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "./ctx.mts";
export { mkdtemp, readdir, readFile, rm, writeFile } from "./ctx.mts";
