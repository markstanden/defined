---
Area: runtime
Keywords: content cache, per-file cache, FileCache, partitionByHash, identityHash, hashFile, oxfmt, prettier, eslint, purity, node step, verifyEslint, DEFINED_CACHE_DIR, named volume, read-only verify, timings, cache metrics, issue 68, base-tree, migration, repair pass, seeded config, consumer config
Summary: How the gate reuses per-file node (Oxfmt/Prettier)/eslint/purity verdicts and base-tree migration verdicts across iterations (#68) — identity is tool versions + formatter config shas + ignore/editorconfig + `.defined.json` overrides, consumer config inputs or seeded gate-owned files; the cache lives on a pin+repo named volume outside the read-only checkout, and hits report under `--timings`.
---

# Content-based format/lint caches (`runtime/lib/cache.mts`, #68)

Issue #68 memoises the node (Oxfmt/Prettier), eslint and purity no-fix verdicts per
file, so a repeated gate iteration over a large checkout re-runs only what
changed; base-tree migration lints are cached as one verdict per identity. Claim
sections follow [`standards/documentation.md`](../../standards/documentation.md).

## What changed

### Facts

- `runtime/lib/cache.mts` is new: a content-addressed per-file verdict
  cache. One manifest per step lives at `<dir>/<step>.json`; an entry is keyed by
  `sha256(CACHE_FORMAT + identity + path + content-hash)` (`keyFor`,
  `runtime/lib/cache.mts:216`), stores its `path` alongside the verdict, and the
  identity is the `sha256` of the sorted labelled parts (`identityHash`,
  `runtime/lib/cache.mts:59`).
- The node (oxfmt by default, or prettier when `.defined.json` `formatter` is
  `"prettier"`) no-fix pass routes through `verifyOxfmt` or `verifyNode`
  (`runtime/steps/node.mts`); each formatter has its own manifest
  (`oxfmt.json` / `node.json`) and identity. Oxfmt's identity hashes the pinned
  tool, both house formatter config shas (`prettier.config.mjs` and
  `prettierignore`), the repo `.prettierignore`, every tracked `.editorconfig`,
  every tracked `.gitignore`, and discovered `.oxfmtrc.json(c)` /
  `oxfmt.config.ts(mts)` files; Prettier's
  hashes the same house config shas plus its consumer config inputs. eslint
  through `verifyEslint` (`runtime/steps/eslint.mts`); purity through
  `lintCached` (`runtime/steps/purity.mts`). They call `partitionByHash`
  (`runtime/lib/cache.mts`) to split the scope into cached verdicts and the
  files that must be re-run, then merge in file order so a cached and an uncached
  run produce the same diagnostics.
- The repair (`fix`) pass reads the same cache for `node` and `eslint` and runs
  the tool only over files without a cached clean verdict. The `node` formatter
  never writes the cache; the `eslint` repair records its post-fix per-file
  verdict under the file's post-fix content hash (a clean result or the
  remaining findings; an unparseable report or an exit-1 report with no findings
  records nothing), so the authoritative no-fix pass reuses it instead of
  linting the same files twice. With every file cached clean, repair spawns
  neither prettier nor eslint.
- Caching is bypassed for a repo-owned ESLint config (its invalidation inputs
  are not defined), and for a consumer Prettier config or a seeded ESLint config
  that reaches a relative import outside the hashed files. A consumer Prettier
  config is otherwise cached from its bytes plus `package.json`, every root
  lockfile, `.editorconfig` files and ignore files; a seeded ESLint config is
  cached from the seeded gate-owned files, `package.json`, root lockfiles and
  the `.defined.json` overrides already hashed.
- The migration base-tree lint is cached as a single verdict per identity
  (`eslint-base`, `purity-base`): base commit, tool pin, rule code/config and
  policy. A focused `scan --files` with an active migration no longer relints the
  whole base tree once the verdict is cached.

## Identity — what invalidates

### Facts

- Every identity includes the pinned tool/plugin versions (the sha256 of
  `runtime/tool-versions.env`, via `toolVersionsPath`) and the byte hash of the
  effective house config (`prettier.config.mjs` / `eslint.config.mjs`). ESLint
  also hashes the in-house rule modules that config imports, because a rule edit
  changes verdicts while the config file stays byte-identical.
- The `node` cache identity hashes both house formatter config files
  (`prettier.config.mjs` and `prettierignore`) for both Prettier and Oxfmt, so a
  change to either invalidates both cached verdict sets. Prettier additionally
  hashes its ignore policy — the house
  `prettierignore`, the root `.prettierignore`, and **every tracked
  `.editorconfig`** read from the working root — and, for a consumer config, the
  config bytes, `package.json`, and every root lockfile
  (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`). ESLint additionally
  hashes the `.defined.json` values its house config reads: the effective
  `DEFINED_ESLINT_COMPLEXITY_MAX` (`default` / `off` / N), the effective
  `DEFINED_ESLINT_COGNITIVE_MAX` (`default` / `off` / N),
  `DEFINED_ESLINT_REQUIRE_JSDOC` (`default` / `on` / `off`), and
  `DEFINED_ESLINT_RECOMMENDED` (`default` / `on` / `off`).
- Purity hashes the tool pin, `purity.config.mjs`, `purity-rules.mjs`, the
  resolved policy JSON and the gated JS/TS inventory (an `allow` boundary is a
  closed set over that inventory). A changed policy is a new identity, so the
  pinned "re-reads the policy and never replays a stale verdict" test still
  holds.

### Inferred

- `.editorconfig` must be part of prettier's identity because
  prettier reads it natively and it overrides `--config`; omitting it would serve
  stale verdicts after an editorconfig edit. The hashing is unit-tested
  (`hashFile`); the end-to-end editorconfig edit is not.

## Storage and the read-only-verify constraint

### Facts

- Read-only `verify` mounts the checkout `:ro`, so the cache cannot live
  inside the repo. It lives under `DEFINED_CACHE_DIR` (default
  `<home>/.cache/defined`, `resolveCacheDir`, `runtime/lib/cache.mts:40`), and the
  launcher and source shim mount a named volume keyed by pin + repo:
  `defined-cache-<pin>-<repo_hash>:/home/node/.cache/defined` (`cli/defined`,
  `runtime/comply.sh`). The image creates the directory and sets
  `DEFINED_CACHE_DIR` (`runtime/Containerfile`).
- The cache lives on the pin+repo volume (`DEFINED_CACHE_DIR`, default
  `/home/node/.cache/defined`). Node's module compile cache is disabled in the
  image (`NODE_DISABLE_COMPILE_CACHE=1`). That volume also holds OpenTofu's
  provider plugin cache (`<DEFINED_CACHE_DIR>/tofu-plugins`, passed as
  `TF_PLUGIN_CACHE_DIR` to `tofu` commands only by `tofuPluginEnv`,
  `runtime/lib/cache.mts`; a directory that cannot be created degrades to no
  override rather than failing the step).
- The npm and nuget package stores are machine-global (`defined-npm`,
  `defined-nuget`) since 2026-12-06: content-addressed, concurrency-safe, and
  shared by every checkout and pin, so a new worktree starts warm. The launcher
  labels the pin-keyed volumes at creation (`defined.repo.path`), and its one
  liveness rule (`volume_class`) removes a volume
  whose repo path or pin is gone, via `defined prune` or `update`'s labelled
  sweep; a versionless checkout keeps every pin-keyed volume.
- The manifest is written atomically (temp file + rename) and any read,
  parse or write failure is swallowed and degrades to a miss (`loadManifest`,
  `runtime/lib/cache.mts:142`; `writeManifest`, `:169`) — a cache failure is a lost
  optimisation, never a gate failure.
- Flush prunes the manifest to the caller's live git inventory: entries for
  untouched paths still in the inventory are retained (so a narrowed
  `scan --files` run keeps the rest of the cache warm for the next `comply`),
  while entries whose path left the inventory are dropped and a touched path
  replaces its stale content-hash entries (tests "flush retains untouched
  entries still in the inventory", "flush drops entries missing from the
  inventory" and "flush drops stale entries for a path touched with new
  content"). Without an inventory nothing is pruned by path. The entry shape is
  validated on load and the format bumped to 3, so older manifests read as
  empty.

## Reporting

### Facts

- The stdout contract is one JSON result line, and a step's `notice` is
  only rendered when a failing step has no diagnostics of its own
  (`runtime/core/report.mts`), so cache counts cannot ride it.
- Cache metrics therefore ride the same opt-in `--timings` stderr sink:
  `defined: cache <step> hit=<n> miss=<m>` (`reportCacheMetric`,
  `runtime/lib/cache.mts:257`). The sink is threaded as `StepInput.notify` and
  passed to the passes only when `timings` is on (`runtime/comply.mts:917`, `:927`).

## Measured effect (`add-content-format-lint-caches` @ `20c73b1`)

### Facts

- Cold (cache volume removed):
  `./runtime/comply.sh --check-only --timings` → stderr
  `defined: cache eslint hit=0 miss=77`, `defined: cache node hit=0 miss=115`,
  `defined: timing no-fix pass 2859ms`; stdout `{"status":"compliant"}`.
- Warm (immediately after): `defined: cache node hit=115 miss=0`,
  `defined: cache eslint hit=77 miss=0`, `defined: timing no-fix pass 1813ms`;
  stdout unchanged.

### Inferred

- Warm saves ~1.0s on this repo's no-fix pass (~35%). The effect
  scales with scope; the number is indicative, not a benchmark contract (image
  pull and a busy host land in it too).

## Verification

### Facts

- `node --test 'cli/*.test.mts' 'lib/*.test.mts' 'runtime/**/*.test.mts'`
  → **500 pass, 0 fail**.
- `./runtime/comply.sh` → `{"status":"compliant"}`.

New tests cover: hit/miss reuse, content edit invalidates one file, effective
config change invalidates all, added/deleted scope, cached-vs-uncached agreement
(all caching steps), consumer and seeded config identities plus relative-import
bypass, repair-pass cache reads and post-fix eslint verdict recording,
purity cache identity and inventory
invalidation, base-tree cache reuse, narrowed-run retention and inventory
pruning, corrupt manifest shapes tolerated, unwritable flush swallowed,
`partitionByHash`, metric gating, and the launcher volume.

## Traps for the next agent

### Facts

- A recorded entry is invisible to `lookup` on the same instance:
  `createFileCache` loads the manifest into memory at construction and `record`
  only fills the in-run map, so a test that records then looks up must `flush()`
  and reopen first. (The `partitionByHash` unit test failed on exactly this before
  it was rewritten.)
- Per-file caches pass their whole git inventory (not the narrowed selection)
  so flush prunes deleted paths without truncating untouched verdicts. Base-tree
  caches pass their singleton sentinel path.
- The gate's own eslint enforces cyclomatic complexity ≤ 10. The naive
  in-step cache edits pushed `runNodeStep` to 20 and `runEslintStep` to 24 and the
  gate failed; the fix was `partitionByHash` plus the `verifyNode` / `verifyEslint`
  helper extraction. Budget for extraction when adding branches to a step.
- Cache metrics must not go in `notice`: for a passing or skipped step it
  is not rendered, and only a failing step with no diagnostics surfaces it
  (`runtime/core/report.mts`).
- House rules are file-local, which is what makes per-file reuse
  sound. A future eslint rule that lints one file in the context of others (an
  import graph, a project-wide budget) would make per-file caching unsound without
  widening the unit or the identity.

### Inferred

- A consumer Prettier config is keyed by its own bytes and the root manifest
  and lockfiles; a relative import reaches files outside that set and so
  bypasses the cache. A repo-owned ESLint config still bypasses the cache
  entirely until its own invalidation inputs are defined.
