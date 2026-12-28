# House ESLint

The gate lints a repo's git-scoped JS/TS with ESLint 10 (flat config) as a
first-class step, so linting is batteries-included rather than re-solved per
repo.

## What the gate owns

- The **config** lives in the image (`standards/eslint.config.mjs`); the gate
  never edits a consumer's `package.json`.
- Name `eslintConfig` in `.defined.json` `seed` and the same copy installs at
  the repo root as a gate-owned file: `comply` keeps it at the gate copy,
  `verify` reports a hand-edit as drift, and a pin bump refreshes it. The token
  installs the config and every sibling module it imports
  (`eslint-env.mjs`, `cognitive-complexity.mjs`, `no-boolean-flag.mjs`,
  `duplicate-shapes.mjs`, `regex-density.mjs`, `ast-walk.mjs`), and each file
  is drift-judged on its own content. Your own `eslint .` then runs the same
  file the gate does —
  through your restored ESLint and plugins, so the gate's verdict is your
  toolchain's verdict. That needs the config's external imports in your
  `package.json`; the gate installs files, never a dependency. In read-only
  `verify`, a drifted or absent seeded copy is previewed with the baked house
  config, so a pin bump's rules still judge the work before `comply` restores
  the seed; a `preview` notice names the substitution.
- With no root config and no token the baked house config runs (via `--config`),
  and its plugins resolve in-image.
- A repo-owned `eslint.config.*` at the root runs instead (through the repo's
  restored ESLint), so its own deps and version resolve. The gate writes
  `eslint.config.defined.mjs` beside it as an example of the current default and
  adds it to `.git/info/exclude`. A second root config beside the seeded
  `eslint.config.mjs` is a policy error: ESLint would load the other one and
  leave the gate-owned file inert.
- `"eslint": { "disable": true }` in `.defined.json` turns the step off;
  `complexityMax`, `cognitiveComplexityMax`, `requireJsdoc` and `recommended`
  tune the house floor below (house and seeded config — a repo-owned config
  governs itself).

## Dependencies for a seeded config

The config imports `@eslint/js`, `globals`, `typescript-eslint`,
`eslint-plugin-regexp`, `eslint-plugin-jsdoc` and `eslint-config-prettier`; the
parser needs a `typescript` its peer range accepts (typescript-eslint 8.x peers
`<6.1.0`, so a repo typechecking on TS 7 keeps the two apart). Install them at
the versions pinned for the gate revision you run — `runtime/tool-versions.env`
is in the image at `/opt/defined/runtime/tool-versions.env`; the
`ESLINT_*`/`GLOBALS_*`/`ESLINT_TYPESCRIPT_VERSION` lines are the set. The gate
installs the file, never a dependency.

The step runs after `node` and before `node-checks`; `comply` runs `--fix` then
always re-checks, `verify` never writes. The baked house config runs ESLint
with `--concurrency auto` (ESLint 10.15; JSON output was verified
byte-identical with and without it); repo-owned and seeded configs run the
consumer's own ESLint version and do not pass the flag.

## Performance

- The verification pass caches one ESLint verdict per linted file, keyed by
  the file's content hash and an identity of the tool pin, the house config and
  its imported rule modules, and the `.defined.json` ESLint tunables. A repeat
  run with no changes spawns no ESLint process; a cached check is a hash pass
  over the files, measured in milliseconds on a consumer. A changed file
  re-lints only that file; editing the house config, a rule module or the tool
  pin invalidates the whole manifest once.
- The cache covers the baked house config and a seeded config. A repo-owned
  `eslint.config.*` bypasses caching because its invalidation inputs are not
  defined, so it pays a full lint on every pass; seeding `eslintConfig` keeps
  the same floor with caching. A seeded config that reaches a relative import
  outside the seeded file set also bypasses the cache.
- A miss run passes `--concurrency auto` to ESLint 10 for the baked config:
  ESLint uses a single process for up to 50 files and up to half the available
  cores above that, so small edit loops do not pay worker startup and a full
  post-bump lint still uses the machine. The repair pass reads the cache, runs
  `--fix` only on files without a cached clean verdict, and records each
  post-fix verdict under the file's new content hash (a clean result or the
  remaining findings; an unparseable report or an exit-1 report with no findings
  records nothing),
  so the authoritative verification pass reuses it instead of linting the same
  changed files twice. With every file cached clean, repair starts no ESLint
  process.

## The floor

Grown deliberately, each addition dated. A rule that flags conforming code is
a defect to fix, not a floor to hold back; a new rule ships with the env-door
opt-out its entry names so a repo can take a deliberate, temporary exception.

- `regexp/no-super-linear-backtracking` and `regexp/no-super-linear-move` — the
  super-linear-regex floor (the local reproduction of Sonar
  `typescript:S8786`);
- `complexity` max **10** per function (2026-10-01) — the cyclomatic ceiling,
  so a wide, shallow function is named with its score at review time. It is not
  a proxy for cognitive complexity: the metrics diverge as nesting deepens, so
  a function can pass at 10 and still be deeply nested (the cognitive floor
  below closes that gap). Test files (`*.test.*`, `*.spec.*`) are exempt: a
  linear test script is not a design smell, and Sonar does not gate test code
  either. Per-repo tunable: `"eslint": { "complexityMax": 12 }` raises it,
  `false` drops the rule; the step forwards the value to the baked config as
  `DEFINED_ESLINT_COMPLEXITY_MAX`;
- `house/cognitive-complexity` max **10** per function (2026-12-08) — Sonar
  `typescript:S3776`'s metric, owned in-house and deliberately tighter than
  Sonar's 15 (see the section below). Test files are exempt alongside the
  cyclomatic ceiling. Per-repo tunable:
  `"eslint": { "cognitiveComplexityMax": 12 }` raises it, `false` drops the
  rule; the step forwards it as `DEFINED_ESLINT_COGNITIVE_MAX`;
- the **code-shape floor** (2026-12-10): `house/no-boolean-flag`,
  `house/duplicate-conditionals`, `house/optional-spread-duplication` and
  `house/regex-density` (see the section below). Test and fixture files are
  exempt; a staged `legacyCodebase` migration is the only way to grandfather a
  pre-existing finding, and it cannot exempt new code;
- the **public-API documentation floor** (2026-10-03): the `jsdoc/*` rules
  below. Per-repo tunable: `"eslint": { "requireJsdoc": false }` drops the
  floor (forwarded as `DEFINED_ESLINT_REQUIRE_JSDOC=off`);
- the **recommended sets** (2026-10-12): core `@eslint/js`
  (`js.configs.recommended`) first, then `tseslint.configs.recommended` — the
  latter ported from a TypeScript OpenCode plugin's repo config so that repo
  (and any repo like it) can drop its own `eslint.config.*`. `languageOptions.globals` is
  `globals.node`, so the core `no-undef` rule does not flag
  `process`/`console`/`module` in `.js`/`.mjs`/`.cjs` (typescript-eslint
  switches `no-undef` off for TS — the compiler does the checking there).
  Per-repo tunable: `"eslint": { "recommended": false }` drops both sets
  (forwarded as `DEFINED_ESLINT_RECOMMENDED=off`). Oracle: the core set adds
  nothing beyond `no-undef` across the house repos and the fixture except
  `no-useless-escape` (a redundant `\[` inside a character class);
- the **naming floor** (2026-10-12): `@typescript-eslint/naming-convention`
  (see below);
- `eslint-config-prettier` last, so ESLint never votes on formatting.

Every tunable above is honoured only by the baked house config; a repo-owned
config governs itself and sees none of the variables.

## The cognitive-complexity floor (2026-12-08)

`house/cognitive-complexity` scores each function with the metric in G. Ann
Campbell's white paper _Cognitive Complexity — a new way of measuring
understandability_ v1.7, Appendix B. It runs at **10**, five below Sonar's
threshold: the aim is a lower-complexity codebase, not merely the absence of
today's findings. The cyclomatic rule stays — a wide, shallow function and a
narrow, deep one are different defects, and a function may trip both. Two
findings on one function is the intended stricter floor, not noise.

The rule is ours: `standards/cognitive-complexity.mjs` imports nothing, so it
loads in the image and in a seeded consumer without a new package. The
`eslintConfig` seed token installs it beside the config. Its contract is the
paper's published worked examples plus a table of construct cases
(`runtime/core/cognitive-corpus.mts`), and `runtime/cognitive-fixture.test.mts`
asserts the score of every row through a real container lint.

**Dominance, not parity.** The rule is designed to score at or above Sonar's
implementation for every function: under-counting would let code pass at 10 and
still fail Sonar's 15, which is the defect the floor exists to prevent.
Over-counting is a visible false positive that review fixes. A divergence from
the reference becomes a corpus row, never a quiet adjustment; the offline
reference run recorded in the decision record
([`docs/decisions/cognitive-complexity-floor.md`](../../docs/decisions/cognitive-complexity-floor.md))
is the permanent check.

Unit boundaries follow the paper's examples. A named method (function
declaration, class or object method) is its own unit; a lambda or callback is
part of the enclosing unit and raises its nesting level, exactly as the paper's
YUI `save` and `myMethod2` examples score it. A top-level function expression
is a unit of its own. `try`/`finally`, plain `break`/`continue`, `??`,
optional chaining and `switch` cases never increment. Recursion is counted
directly (a unit calling itself by name or through `this`); indirect cycles are
not resolved, which is at most one point light and invisible at the default
threshold.

Adopting the `eslint.config.defined.mjs` example sidecar by hand needs
`eslint-env.mjs` and `cognitive-complexity.mjs` beside it (plus the other
sibling modules the config imports), just as the seed token installs them.

Every unit in this repo was brought under 10 in the same change — the honest
cost of adopting the floor.

The rule message also names extracting branch-heavy ternaries and
note-building decisions into named helpers: moving a dense `?:` chain or the
branches that choose a message or note into a named helper lowers the score
without changing the metric or threshold.

## The code-shape floor (2026-12-10)

Four in-house rules remove the survivor families a mutation audit keeps
finding. Each is an AST rule in `standards/`, imports nothing, and is exempt in
test and fixture files.

- **`house/no-boolean-flag`.** A boolean parameter typed `boolean` (or
  defaulting to a boolean literal) that is read in a condition — `if`,
  ternary, `!`, `&&`/`||`, loop test — is two decisions behind one name. The
  fix is a caller branch or two named functions. When the flag selects a
  whole-document shape or options object, translate that shape at the boundary
  and pass the translated value inward: translating at the boundary beats
  threading a flag through every internal function. A boolean already stored in
  a pre-existing options or schema record is data and stays out of scope (the
  rule reads a parameter, not a property, so do not break a persisted or public
  contract to satisfy it). A boolean only stored or forwarded is data and stays
  silent, and an inline callback passed as a call argument is exempt because
  the library owns its signature. Class methods and constructors are judged
  like any other function.

    A flag stored on `this` in one method and read in a condition in another
    method of the same class reports through the property
    (`this.recursive = recursive` … `if (!this.recursive)`). A literal
    assignment (`this.stopped = true`) is lifecycle data and stays silent, as
    does a property with no parameter behind it. The read is same-class and
    non-computed; an alias or a nested class is unread. A boolean added to an
    options bag is still a flag: the same second decision, one property deeper.
    Examples:

    ```js
    // reports: parse(input, strict)
    function parse(input, strict) {
        return strict ? JSON.parse(input) : input;
    }
    // reports through "this.recursive"
    class Walker {
        constructor(recursive) {
            this.recursive = recursive;
        }
        walk(input) {
            if (!this.recursive) return input;
            return this.descend(input);
        }
    }
    // silent: a boolean stored as data, with no condition reading it
    function setVisible(flag) {
        this.visible = flag;
    }
    // silent: literal lifecycle state
    class Stopper {
        stop() {
            this.stopped = true;
        }
        tick() {
            if (this.stopped) return;
        }
    }
    ```

- **`house/duplicate-conditionals`.** A **composite** condition (one carrying
  `&&` or `||`) that occurs three or more times in a file is one decision
  written repeatedly. The second and later occurrences report, naming the first
  line. A simple guard repeated across independent functions is ordinary code,
  and a literal loop test (`while (true)`) is an idiom; both stay silent.
  Example: three `if (a && b)` tests become one `isReady()` predicate.

- **`house/optional-spread-duplication`.** The shape
  `...(x !== undefined ? { x } : {})` is a local idiom once and a missing
  helper twice. From the second occurrence, each spread reports. The consequent
  must be a single shorthand object for the tested name and the alternate an
  empty object; anything else is a different expression and stays silent.

- **`house/regex-density`.** Alternatives (`|`), optional quantifiers and
  character classes each score one; a literal over the budget (6) reports. A
  dense literal bound to a named constant, class property or array table is
  already a grammar home and is exempt: the rule reports only an **inline**
  dense literal, where the grammar is buried in the decision that consumes it.
  A string passed to `new RegExp(...)` is not read. Hoisting a single-use
  literal into a named constant is documentation, not a win: the named-home
  exemption is for a grammar read in more than one place. This rule sits above
  the existing `regexp/*` super-linear floor; it is about the grammar a reader
  meets, not backtracking.

### How a code-shape rule is staged

A pre-existing finding is grandfathered only by a `legacyCodebase` toggle
migration:

```json
"legacyCodebase": {
  "migrations": [
    {
      "rule": "house/no-boolean-flag",
      "from": "off",
      "to": "on",
      "owner": "mark",
      "ticket": "#200",
      "due": "2026-12-31"
    }
  ]
}
```

The eslint step lints the materialised base tree with the same baked config and
derives a key per finding — `path:rule:<trimmed source line>` — with a count per
key. A working finding whose key is present at the base, and whose count is up
to the base count, is grandfathered before the due date. An insertion or a
re-indent above a finding leaves its key alone; editing the finding's own line,
a second identical copy above the base count, a new file, or a new rule has no
allowance and fails. The key is the code text, because that is what an agent
greps and what a refactor preserves; the report prints the source line beside
`path:line:rule` (clamped for display only — the key is never truncated). A
migration with no base finding left is stale and must be removed; a past-due
migration grandfathers nothing. There is deliberately no rule-level off switch:
the migration is the sanctioned path, and it cannot exempt new code. A repo-owned
ESLint config governs itself and sees no migration.

Every run emits a `migration` notice naming the rule, the grandfathered count
distributed per file and the deadline, in the compact line as well as with
`--full`. A base finding that is a false positive is a rule defect
to fix before the pin bump, never a migration entry.

## The naming floor (2026-10-12)

`@typescript-eslint/naming-convention` as `error` — the reference
implementation named in [`naming/typescript.md`](naming/typescript.md).
Selectors, in order (a later, more specific selector wins):

- `default` camelCase (a leading underscore is allowed);
- `variable` camelCase or UPPER_CASE;
- `import` camelCase or PascalCase — an import binding names a value _or_ a
  type, so a PascalCase class/component import must pass;
- `function` camelCase;
- `typeLike` PascalCase;
- `property` camelCase, UPPER_CASE, snake_case or PascalCase;
- `typeProperty` camelCase, snake_case or PascalCase;
- `property`, `objectLiteralProperty` and `objectLiteralMethod` with the
  `requiresQuotes` modifier — format `null`: a quoted key is data (a path
  literal, a wire event name such as `"session.created"`), not an identifier
  to style.

Oracle-verified on ESLint 10.12.0 / typescript-eslint 8.71.1 /
@typescript-eslint parser 6.0.3 (2026-10-12):

- without the `import` selector the `variable` format applies and every
  PascalCase class import reports — a rule defect, not a code smell
  (an Astro site: 29 findings, all correct imports);
- `requiresQuotes` must be repeated per key-bearing selector — `property` alone
  does not cover object-literal members (the dotfiles consumer: 3 wire event names);
- `*.config.{mjs,ts,mts}` and `**/*.d.ts` are exempt: a tool config's keys are
  data, and a declaration file describes a framework's shapes (Astro's ambient
  `const Component`), not the repo's to rename.

The recommended set's `@typescript-eslint/no-unused-vars` is overridden with
`argsIgnorePattern`, `varsIgnorePattern` and `caughtErrorsIgnorePattern` `^_`,
so an intentionally-unused binding may carry the leading underscore the naming
rule already allows.

## The public-API documentation floor (2026-10-03)

Exported functions, arrow functions and function expressions, exported class
members (methods, accessors and fields), and interface members need a JSDoc
block carrying a real summary; where an author documents a parameter or a
returned value, the tag's description is mandatory and names must match the
signature. Rules:

- `jsdoc/require-jsdoc` — `publicOnly: { cjs: true, esm: true }` with contexts
  `FunctionDeclaration`, `ArrowFunctionExpression`, `FunctionExpression`,
  `MethodDefinition`, `PropertyDefinition`, `TSMethodSignature`,
  `TSPropertySignature`, and `enableFixer: false`.
  Oracle-verified on eslint-plugin-jsdoc 65.0.2 / ESLint 10.11.0 /
  typescript-eslint 8.70.1:
    - `publicOnly` covers `export`/`module.exports` functions but NOT exported
      class members — the explicit `MethodDefinition`/`PropertyDefinition`
      contexts make exported members reportable while private (`private`, `#`)
      members, non-exported classes and inline callbacks stay exempt;
    - `FunctionExpression` must be listed or a DOCUMENTED class method still
      reports as missing (the method's block only attaches through its
      function-expression node); listing it does not double-report methods;
    - interface members are reported regardless of the interface's own export
      marker (the plugin does not walk to the enclosing export); documented
      shapes stay clean, so the practical cost is documenting the shape once;
- `jsdoc/check-param-names` (fixer off) — a recorded `@param` name must match
  the signature, and a tag for a parameter that does not exist is a finding.
  `require-param-name` alone does NOT catch this (2026-10-03 review: a
  `@param typo` tag for `value` passed the floor). Destructured `root0`-style
  docs are accepted as written;
- `jsdoc/require-param-description`, `jsdoc/require-param-name` — a recorded
  parameter tag must carry a description;
- `jsdoc/require-returns-description` — a recorded `@returns` must carry a
  description;
- `jsdoc/require-description` — covers the declaration forms that require a
  block (`ExportNamedDeclaration:not(Program)`,
  `ExportDefaultDeclaration`, `MethodDefinition`, `PropertyDefinition`,
  `TSMethodSignature`, `TSPropertySignature`): an empty or whitespace-only
  block is a finding wherever a block is required. Ordinary summaries pass.

What the floor deliberately does NOT catch: a non-empty junk summary
(`/** silence */`) passes `require-description` everywhere — prose quality is
review work, and no shipped rule separates a junk word from a real one.
(`jsdoc/informative-docs` is the candidate if a future rule wants this
enforced; it needs a false-positive audit across consumers first.)

Test files are exempt from the whole floor: a fixture firehose is not
machinery a future consumer calls into.

Deliberately outside the floor: `jsdoc/require-param` and
`jsdoc/require-returns` (tag-presence) are NOT enforced. In TypeScript, every
options-object parameter needs `@param root0` boilerplate for each destructured
member — hundreds of ceremonial tags across these modules and consumers (the
2026-10-03 adoption audit priced this repo alone at ~500 entries). Summary +
described-when-present tags is the floor; the doctrine's "describe every
parameter" stays a documentation and review standard. Revisit once repos
converge.

## The floor never manufactures docs

Every rule that admits an auto-fixer runs with `enableFixer: false`
(2026-10-03: with fixers on, comply's repair pass filled this repo's own
tree with empty `@param root0` stubs that passed the check). A docblock must
be written by a human or agent who read the code; a stub that exists to
turn a check green is worse than no docblock, and the gate must not
produce that path. A failing finding is resolved by writing the prose.

## What the floor cannot do

A linter proves the sections exist and carry words. It cannot prove the words
describe the real behaviour — that is review work. Never add a comment to
satisfy the rule; document private helpers only when their behaviour needs
explanation, and write `@param`/`@returns` text that a caller cannot guess
from the signature (accepted ranges, null/empty behaviour, thrown failures).
House doctrine lives in [`documentation.md`](documentation.md).

## Adding a rule

Append to `standards/eslint.config.mjs`, dated, and bring the repos that
run it into line rather than holding the rule back. Bump the ESLint pins in
`runtime/tool-versions.env` in the same change that uses them — the image tag is
the content hash of that file, so a pin change rebuilds. Oracle-verify a new
rule on the pinned versions first and record the findings here, as the naming
and jsdoc entries do.

Still unadopted: the typed (`recommendedTypeChecked`/`strictTypeChecked`) rules
— they need type information (`parserOptions.projectService` and every linted
file inside a tsconfig), which the baked config does not have.

## Baked by default, seeded on opt-in

A config in the repo resolves its plugins from the repo, so a consumer must
carry them in its `package.json`. That is why the floor is baked and runs
in-image by default: the gate supplies the deps and nobody has to mirror them.

It stops there for a repo that wants the floor to govern its _own_ lint command
too — a pre-commit hook, `npm run lint`, an IDE. A baked config is invisible to
those, and the alternative used to be a hand copy that drifts after every pin
bump. Naming `eslintConfig` in `seed` is the opt-in to that cost: the gate
installs the same file at the root, keeps it at the gate copy, and runs it
through the consumer's own toolchain, so the two verdicts agree. Leave the token
out to keep the baked path (or your own config) exactly as before.
