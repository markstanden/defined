// Type declarations for the baked purity rules (config/purity-rules.mjs).
//
// The rules run inside the image's ESLint config and are plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape without turning
// the module into TypeScript. Parameters are `unknown` because the callers
// (tests and the .mjs config) pass ESTree-shaped plain objects.

/** True when an import declaration is entirely type-only (erased at runtime). */
export function isTypeOnlyImport(node: unknown): boolean;

/** True when a named type-only export is fully erased. */
export function isTypeOnlyExportNamed(node: unknown): boolean;

/** True when a type-only `export *` is fully erased. */
export function isTypeOnlyExportAll(node: unknown): boolean;

/** True when a specifier names a Node builtin (bare, subpath or `node:`). */
export function isBuiltinSpecifier(specifier: string): boolean;

/** The effect a runtime built-in import exercises, or null when it is deterministic. */
export function builtinEffect(specifier: string): string | null;

/** The effect an ambient global exercises, keyed by its dotted member path. */
export function ambientEffect(name: string, keys: string[]): string | null;

/** The repo paths a relative specifier may name, or null when it is not an edge. */
export function boundaryTargets(input: {
    file: string;
    specifier: unknown;
}): { base: string; source: string | null } | null;

/** The dotted or literal-computed member key, or null when it is dynamic. */
export function staticMemberKey(member: unknown): string | null;

/** The static member path (`base` + `keys`), or null when any link is dynamic. */
export function memberPath(node: unknown): { base: unknown; keys: string[] } | null;

/** True when the member chain reads `import.meta.env`. */
export function isImportMetaEnv(node: unknown): boolean;

/** The root identifier of a member chain through TypeScript wrappers, or null. */
export function rootIdentifier(node: unknown): unknown;

/** True when the expression is a `void` unary expression (through wrappers). */
export function isVoidExpression(node: unknown): boolean;

/** True when the expression is the `undefined` identifier. */
export function isUndefinedIdentifier(node: unknown): boolean;

/** True when comments carry the deliberate dynamic-import seam note. */
export function hasDynamicImportNote(comments: readonly { value?: string | null }[]): boolean;

/** The ESLint rule object for the pure-module floor. */
export const pureModuleRule: unknown;

/** The ESLint rule object for CQS queries. */
export const cqsQueryRule: unknown;

/** The ESLint rule object for CQS commands. */
export const cqsCommandRule: unknown;

/** The ESLint rule object for CQS targets. */
export const cqsTargetsRule: unknown;

/** The ESLint rule object for the effect frontier. */
export const effectAdapterRule: unknown;

/** The ESLint rule object for the adapter export surface. */
export const adapterSurfaceRule: unknown;

/** The ESLint rule object for import boundaries. */
export const importBoundaryRule: unknown;
