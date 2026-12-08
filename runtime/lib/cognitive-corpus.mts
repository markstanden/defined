// cognitive-corpus.mts — the committed score table for the in-house
// cognitive-complexity rule.
//
// The contract is G. Ann Campbell's white paper v1.7. The first entries
// transcribe Appendix C's worked examples (each carries the paper's published
// total); the rest pin each rule of Appendix B on a shape the rule must count,
// plus copies of this repo's own functions. `runtime/cognitive-fixture.test.mts`
// writes every snippet into one temp repo and asserts the rule reports exactly
// `expected` for `fn`.
//
// Growing the corpus is deliberate: add a case for every construct that
// diverged from the reference, and never adjust an expected value to match a
// running implementation — a mismatch is a defect in the rule or the case.

/** One score-table row: source text, the function asserted, and its score. */
export interface CognitiveCase {
    /** Stable case name; also the file stem under `lib/`. */
    name: string;
    /** The function the rule must score, as it names it in the message. */
    fn: string;
    /** TypeScript/JavaScript source linted as `lib/<name>.mts`. */
    code: string;
    /** The published or hand-derived cognitive-complexity score of `fn`. */
    expected: number;
    /** Provenance: the paper appendix, the paper section, or a repo path. */
    source: string;
}

/** `depth` nested ifs, one per level, returning on the innermost. */
function nestedIfs({ depth }: { depth: number }): string {
    const lines = ["export function nested(a: boolean): number {"];
    for (let level = 1; level <= depth; level += 1) {
        lines.push(`${"    ".repeat(level)}if (a) {`);
    }
    lines.push(`${"    ".repeat(depth + 1)}return ${depth};`);
    for (let level = depth; level >= 1; level -= 1) {
        lines.push(`${"    ".repeat(level)}}`);
    }
    lines.push("    return 0;", "}");
    return lines.join("\n");
}

/** `depth` nested for-of loops. */
function nestedLoops({ depth }: { depth: number }): string {
    const lines = [
        "export function loops(rows: number[][]): number {",
        "    let total = 0;",
    ];
    for (let level = 1; level <= depth; level += 1) {
        lines.push(`${"    ".repeat(level)}for (const item of rows[0]) {`);
    }
    lines.push(`${"    ".repeat(depth + 1)}total += item;`);
    for (let level = depth; level >= 1; level -= 1) {
        lines.push(`${"    ".repeat(level)}}`);
    }
    lines.push("    return total;", "}");
    return lines.join("\n");
}

/** An if whose test is a run of `operands` like `operator`s. */
function logicalRun({
    operands,
    operator,
}: {
    operands: number;
    operator: "&&" | "||";
}): string {
    const chain = Array.from(
        { length: operands },
        (_, index) => `a${index}`,
    ).join(` ${operator} `);
    return [
        "export function logic(a0: boolean, a1: boolean, a2: boolean, a3: boolean, a4: boolean, a5: boolean, a6: boolean, a7: boolean, a8: boolean): number {",
        `    if (${chain}) {`,
        "        return 1;",
        "    }",
        "    return 0;",
        "}",
    ].join("\n");
}

/** The generated nesting matrices: scores follow the paper's nesting weight. */
function generatedCases(): CognitiveCase[] {
    const cases: CognitiveCase[] = [];
    for (let depth = 1; depth <= 10; depth += 1) {
        cases.push({
            name: `generated-nested-ifs-${String(depth)}`,
            fn: "nested",
            code: nestedIfs({ depth }),
            expected: (depth * (depth + 1)) / 2,
            source: "Appendix B2/B3: each nested if adds its nesting level",
        });
    }
    for (let depth = 1; depth <= 6; depth += 1) {
        cases.push({
            name: `generated-nested-loops-${String(depth)}`,
            fn: "loops",
            code: nestedLoops({ depth }),
            expected: (depth * (depth + 1)) / 2,
            source: "Appendix B2/B3: each nested loop adds its nesting level",
        });
    }
    for (let operands = 1; operands <= 6; operands += 1) {
        cases.push({
            name: `generated-logical-and-${String(operands)}`,
            fn: "logic",
            code: logicalRun({ operands, operator: "&&" }),
            expected: operands === 1 ? 1 : 2,
            source: "Appendix B1/B4: one increment per like-operator run",
        });
    }
    return cases;
}

/** The hand-written cases: paper examples, construct rules, repo functions. */
/** One hand-written case: name, function, expected score, source, code. */
type HandCase = readonly [string, string, number, string, string];

const HAND_CASES: HandCase[] = [
    [
        "paper-get-words",
        "getWords",
        1,
        "Appendix C: a switch counts once, its cases not at all",
        `export function getWords(number: number): string {
    switch (number) {
        case 1:
            return "one";
        case 2:
            return "a couple";
        case 3:
            return "a few";
        default:
            return "lots";
    }
}`,
    ],
    [
        "paper-sum-of-primes",
        "sumOfPrimes",
        7,
        "Appendix C: loops nest, and a labelled continue is fundamental",
        `export function sumOfPrimes(max: number): number {
    let total = 0;
    OUT: for (let i = 1; i <= max; i += 1) {
        for (let j = 2; j < i; j += 1) {
            if (i % j === 0) {
                continue OUT;
            }
        }
        total += i;
    }
    return total;
}`,
    ],
    [
        "paper-my-method",
        "myMethod",
        9,
        "Appendix B2: try and finally add nothing, catch nests its body",
        `export function myMethod(condition1: boolean, condition2: boolean, items: number[]): number {
    try {
        if (condition1) {
            for (const item of items) {
                while (condition2) {
                    return item;
                }
            }
        }
    } catch (error) {
        if (condition2) {
            return 1;
        }
    } finally {
        items.length;
    }
    return 0;
}`,
    ],
    [
        "paper-my-method-arrow",
        "myMethod2",
        2,
        "Appendix B2: a nested function raises the nesting level",
        `export function myMethod2(condition1: boolean): () => void {
    const run = (): void => {
        if (condition1) {
            return;
        }
    };
    return run;
}`,
    ],
    [
        "paper-overridden-symbol",
        "overriddenSymbolFrom",
        19,
        "Appendix C: total 19, including the && run in the loop's if",
        `interface JavaSymbol {
    isKind(kind: number): boolean;
    isStatic(): boolean;
}
interface ClassJavaType {
    isUnknown(): boolean;
    getSymbol(): { members(): { lookup(name: string): JavaSymbol[] } };
}
declare const unknownMethodSymbol: JavaSymbol;
declare const name: string;
declare function canOverride(symbol: JavaSymbol): boolean;
declare function checkOverridingParameters(symbol: JavaSymbol, type: ClassJavaType): boolean | null;

export function overriddenSymbolFrom(classType: ClassJavaType): JavaSymbol | null {
    if (classType.isUnknown()) {
        return unknownMethodSymbol;
    }
    let unknownFound = false;
    const symbols = classType.getSymbol().members().lookup(name);
    for (const overrideSymbol of symbols) {
        if (overrideSymbol.isKind(1) && !overrideSymbol.isStatic()) {
            const methodJavaSymbol = overrideSymbol;
            if (canOverride(methodJavaSymbol)) {
                const overriding = checkOverridingParameters(methodJavaSymbol, classType);
                if (overriding === null) {
                    if (!unknownFound) {
                        unknownFound = true;
                    }
                } else if (overriding) {
                    return methodJavaSymbol;
                }
            }
        }
    }
    if (unknownFound) {
        return unknownMethodSymbol;
    }
    return null;
}`,
    ],
    [
        "paper-yui-save",
        "save",
        20,
        "Appendix C: the JavaScript example, total 20",
        `const EVT_ERROR = "error";
const EVT_SAVE = "save";
const model = {
    save(options: Record<string, unknown>, callback: any): any {
        const self = this;
        if (typeof options === "function") {
            callback = options;
            options = {};
        }
        options || (options = {});
        self._validate(self.toJSON(), function (err) {
            if (err) {
                callback && callback.call(null, err);
                return;
            }
            self.sync(self.isNew() ? "create" : "update", options, function (err, response) {
                const facade: Record<string, unknown> = { options, response };
                if (err) {
                    facade.error = err;
                    facade.src = "save";
                    self.fire(EVT_ERROR, facade);
                } else {
                    if (!self._saveEvent) {
                        self._saveEvent = self.publish(EVT_SAVE, { preventable: false });
                    }
                    if (response) {
                        const parsed = self._parse(response);
                        facade.parsed = parsed;
                        self.setAttrs(parsed, options);
                    }
                    self.changed = {};
                    self.fire(EVT_SAVE, facade);
                }
                callback && callback.apply(null, arguments);
            });
        });
        return self;
    },
};
export const saved = model;`,
    ],
    [
        "logical-run-mixed",
        "mixed",
        4,
        "Appendix B4: a new sequence starts when the operator changes",
        `export function mixed(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean): boolean {
    if (a && b && c || d || e && f) {
        return true;
    }
    return false;
}`,
    ],
    [
        "logical-run-negated",
        "negated",
        3,
        "Appendix B4: a parenthesised sequence is its own run",
        `export function negated(a: boolean, b: boolean, c: boolean): boolean {
    if (a && !(b && c)) {
        return true;
    }
    return false;
}`,
    ],
    [
        "else-if-chain",
        "classify",
        3,
        "Appendix B1/B2: else and else-if are hybrid, never nested",
        `export function classify(value: number): string {
    if (value < 0) {
        return "negative";
    } else if (value === 0) {
        return "zero";
    } else {
        return "positive";
    }
}`,
    ],
    [
        "else-with-nested-if",
        "either",
        4,
        "Appendix B2: an else raises the nesting level for its contents",
        `export function either(a: boolean, b: boolean): number {
    if (a) {
        return 1;
    } else {
        if (b) {
            return 2;
        }
    }
    return 0;
}`,
    ],
    [
        "do-while",
        "tick",
        1,
        "Appendix B1: do-while is a loop, one structural increment",
        `export function tick(limit: number): number {
    let count = 0;
    do {
        count += 1;
    } while (count < limit);
    return count;
}`,
    ],
    [
        "catch-with-if",
        "guard",
        3,
        "Appendix B2: catch nests, try and finally never increment",
        `export function guard(run: () => void, report: (error: unknown) => void): void {
    try {
        run();
    } catch (error) {
        if (error) {
            report(error);
        }
    } finally {
        report(null);
    }
}`,
    ],
    [
        "nested-ternary",
        "label",
        3,
        "Appendix B2: a ternary nests and raises the level",
        `export function label(a: boolean, b: boolean): string {
    return a ? (b ? "both" : "first") : "neither";
}`,
    ],
    [
        "recursion-direct",
        "factorial",
        2,
        "Appendix B1: direct recursion is one fundamental increment",
        `export function factorial(n: number): number {
    if (n <= 1) {
        return 1;
    }
    return n * factorial(n - 1);
}`,
    ],
    [
        "recursion-method",
        "total",
        2,
        "Appendix B1: a method calling itself through this recurses",
        `export class Counter {
    total(n: number): number {
        if (n === 0) {
            return 0;
        }
        return n + this.total(n - 1);
    }
}`,
    ],
    [
        "nested-function",
        "outer",
        2,
        "Appendix B2: a nested function raises the nesting level",
        `export function outer(flag: boolean): () => number {
    const inner = (): number => {
        if (flag) {
            return 1;
        }
        return 0;
    };
    return inner;
}`,
    ],
    [
        "function-in-if",
        "outer",
        4,
        "Appendix B2: flow nesting and function nesting compound",
        `export function outer(flag: boolean): (() => number) | undefined {
    if (flag) {
        const inner = (): number => {
            if (flag) {
                return 1;
            }
            return 0;
        };
        return inner;
    }
    return undefined;
}`,
    ],
    [
        "nullish-coalescing",
        "pick",
        1,
        "Paper: null-coalescing is ignored; only the if counts",
        `export function pick(a: string | null, b: string): string {
    if (a ?? b) {
        return a ?? b;
    }
    return b;
}`,
    ],
    [
        "optional-chaining",
        "maybe",
        1,
        "Paper: optional chaining is ignored; only the if counts",
        `export function maybe(user?: { name?: string }): string {
    if (user?.name?.trim()) {
        return user.name.trim();
    }
    return "";
}`,
    ],
    [
        "logical-in-return",
        "both",
        1,
        "Paper: logical runs count in assignments, calls and returns",
        `export function both(a: boolean, b: boolean): boolean {
    return a && b;
}`,
    ],
    [
        "labeled-break",
        "stopAtPositive",
        7,
        "Appendix B1: a labelled break is fundamental on top of the loops",
        `export function stopAtPositive(rows: number[][]): number[] | null {
    outer: for (const row of rows) {
        for (const value of row) {
            if (value > 0) {
                break outer;
            }
        }
    }
    return null;
}`,
    ],
    [
        "for-in",
        "keys",
        1,
        "Appendix B1: for-in is a loop, one structural increment",
        `export function keys(record: Record<string, number>): string[] {
    const out: string[] = [];
    for (const key in record) {
        out.push(key);
    }
    return out;
}`,
    ],
    [
        "async-await",
        "load",
        1,
        "Paper: await is not a flow break; only the if counts",
        `export async function load(flag: boolean): Promise<number> {
    const value = await Promise.resolve(1);
    if (flag) {
        return 1;
    }
    return value;
}`,
    ],
    [
        "plain-break",
        "first",
        1,
        "Appendix B1: an early exit or plain break never increments",
        `export function first(values: number[]): number {
    for (const value of values) {
        break;
    }
    return 0;
}`,
    ],
    [
        "throw",
        "assertFlag",
        1,
        "Paper: a throw is not a flow-break structure",
        `export function assertFlag(flag: boolean): void {
    if (!flag) {
        throw new Error("flag");
    }
}`,
    ],
    [
        "repo-complexity-max-from-env",
        "complexityMaxFromEnv",
        5,
        "runtime/config/eslint.config.mjs: two ifs, one ||, one ternary",
        `const DEFAULT_COMPLEXITY_MAX = 10;

export function complexityMaxFromEnv(): number | null {
    const raw = process.env.DEFINED_ESLINT_COMPLEXITY_MAX;
    if (raw === undefined || raw === "") {
        return DEFAULT_COMPLEXITY_MAX;
    }
    if (raw === "off") {
        return null;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed > 0
        ? parsed
        : DEFAULT_COMPLEXITY_MAX;
}`,
    ],
    [
        "repo-optional-boolean",
        "optionalBoolean",
        2,
        "runtime/lib/config.mts: two guard ifs, no nesting",
        `export function optionalBoolean({ entry, key }: { entry: Record<string, unknown>; key: string }): boolean | undefined {
    const value = entry[key];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "boolean") {
        throw new TypeError(\`"\${key}" must be a boolean\`);
    }
    return value;
}`,
    ],
    [
        "repo-require-jsdoc",
        "requireJsdocFromEnv",
        1,
        "runtime/config/eslint.config.mjs: one comparison",
        `export function requireJsdocFromEnv(): boolean {
    return process.env.DEFINED_ESLINT_REQUIRE_JSDOC !== "off";
}`,
    ],
];

/** Every corpus row: the generated nesting matrix first, then the hand table. */
export const COGNITIVE_CORPUS: CognitiveCase[] = [
    ...generatedCases(),
    ...HAND_CASES.map(([name, fn, expected, source, code]) => ({
        name,
        fn,
        expected,
        source,
        code,
    })),
];
