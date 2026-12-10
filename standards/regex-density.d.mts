// Type declarations for the baked regex-density rule.
//
// The rule runs inside the image's ESLint config and is plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape.

/** One pattern's density counts. */
export interface RegexDensity {
    /** Alternation branches (`|`) outside a character class. */
    alternations: number;
    /** Optional quantifiers that are not lazy and not a group prefix. */
    optional: number;
    /** Character classes. */
    classes: number;
    /** The three counts added. */
    total: number;
}

/** Score one regex source pattern. */
export function regexDensity(pattern: string): RegexDensity;

/** The house budget when the config passes no option. */
export const DEFAULT_REGEX_DENSITY_MAX: number;

/** The slice of ESLint's `context` the rule reads. */
export interface RegexDensityRuleContext {
    /** The rule options; the house config may pass `{ max }`. */
    options: ReadonlyArray<{ max?: number }>;
    /** ESLint's reporter. */
    report(descriptor: {
        node: unknown;
        messageId: string;
        data: Record<string, string>;
    }): void;
}

/** The visitor the rule builds; ESLint calls `Program` once per file. */
export interface RegexDensityRuleVisitors {
    /** Visit the file once and report every dense inline regex literal. */
    // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
    Program(program: unknown): void;
}

/** The ESLint rule object for the regex-density floor. */
export const regexDensityRule: {
    create(context: RegexDensityRuleContext): RegexDensityRuleVisitors;
};
