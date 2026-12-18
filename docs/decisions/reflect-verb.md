---
Area: decisions
Keywords: reflect, reflection report, doclake, reflection template, run record, timings cache volume, read-only verb, stdout markdown, stderr guide, gate pin, stale record
Summary: A read-only `reflect` verb renders the defined lake reflection report from git boundary facts, the last timed run record on the cache volume, and host facts, leaving judgement fields as placeholders with a stderr fill guide.
---

# Decision — `reflect`: the scripted reflection report

## Facts

- `_reflect` files a reflection report per effort in the lake's
  `projects/defined/` folder, using `defined-reflection-template.md` (rev
  `9e12ac39`). Its mechanical fields — effort boundary, commits, status/tree,
  gate pin, and the eight gate-measurement lines — were transcribed by hand
  from the thread and terminal output, the one place numbers can drift.
- The gate had no persisted run record: `--timings` wrote its `defined:`
  channel lines to stderr only (`runtime/lib/timings.mts`, one emitter each for
  identity, timing and cache lines). `reflect` therefore reads a record a timed
  result verb writes: `<cacheDir>/run-<verb>.log` (`runtime/lib/run-record.mts`),
  channel lines in order then the stdout verdict line, parsed by
  `parseRunRecord` in `runtime/core/timing-grammar.mts`. Without `--timings` no
  record is written; a busy or failed-preparation run writes none; a write is
  staged through a sibling temp file and renamed, and a failure is one stderr
  notice that never changes the run's outcome. The verb picks the newest record
  by mtime across the three verbs.
- `defined reflect --effort <name> [--base <ref>]` (`runtime/core/argv.mts`,
  `runtime/comply.mts:runReflect`, `runtime/lib/reflect.mts`) is read-only and
  offline like `explain`: repo and content cache mounted `:ro`, no dependency
  volumes or mount point, no ratchet session, no checkout lock, no gate run.
  stdout is the Markdown document (`runtime/core/reflect-render.mts`); stderr is
  a concise fill guide that replaces the template's instruction prose, so the
  lake document needs nothing deleted after copy.
- Scripted from git (`runtime/core/reflect-facts.mts`): branch (or
  `HEAD (detached)`), base and head SHAs, `base..HEAD` commits oldest first with
  their changed files, three-dot `base...HEAD` scope counts, upstream/ahead
  publish state (`local only`, `local only (N unpushed)`, `pushed`; PR state is
  not knowable offline because the image carries no `gh`), and `--porcelain=v1
-z` dirty state. Base resolves from `--base`, then `DEFINED_BASE_REF`, then
  `origin/HEAD`; an unresolvable base is a usage error (exit 2), a git failure
  exits 1.
- Scripted from the record: command (`defined <verb> --timings`), tested SHA
  with an honest `dirty: not recorded` note plus the current tree chip, recorded
  identity host (falling back to forwarded `DEFINED_HOST` when the record has no
  identity), stale marker naming both SHAs when the recorded SHA differs from
  HEAD (an `unknown` identity SHA is not stale), exact verdict line, total/fix pass/
  no-fix pass timings, no-fix steps (phases verbatim, steps with the internal
  `no-fix/` prefix stripped, mirroring filled reports), and cache counters in
  fixed `node; purity; eslint` order. A missing record reports each measurement
  as `not measured`; the verb still exits 0.
- Circumvention candidates are mechanical diff analysis
  (`runtime/lib/circumvention-scan.mts`): added lines of `base...head` matched
  against literal patterns — disabled-rule markers (`eslint-disable`,
  `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `SuppressMessage`, `noqa`,
  `#pragma warning disable`, coverage-ignore comments,
  `[ExcludeFromCodeCoverage]`), skip/focus markers in test files, deleted test
  files, test files whose removed assertion tokens outnumber added ones (strings
  and comments ignored),
  gate-owned config changes (`.defined.json`, `eslint.config.*`,
  `Directory.Build.*`, `sonar-project.properties`, `tsconfig.json`,
  `.editorconfig`, `.gitattributes`, `defined--verify.yml`), added why-notes
  and environment reads (`process.env`, `Environment.GetEnvironmentVariable`,
  `os.environ`, `getenv(`). They are labelled candidates for the CIRCUMVENTIONS
  section, never verdicts; the report states a diff cannot show
  retry-until-green or a check not run.
- Host facts come from the `Environment` port: `DEFINED_HOST` trimmed (never
  the container hostname, which is the container ID), CPU model fallback
  `unknown`, logical CPU count from `node:os` (`runtime/lib/adapters/env.mts`).
  The launcher and source shim forward `DEFINED_LAUNCHER_REV` and
  `DEFINED_REPO_NAME` (the host checkout name, since the container mount is
  always `/repo`); the shim also sends `DEFINED_LOCAL_RUNTIME=1`, and the report
  names the gate pin as `defined <rev7> / ghcr.io/markstanden/defined:<pin|latest>`
  or `... / local source runtime (runtime/comply.sh)`.
- `cli/defined` mounts `:ro` with only the content cache `:ro` for reflect and
  delegates to `runtime/comply.sh reflect` in the source repo; the launcher
  checksum pair in `cli/install.sh` and `cli/scan.sh` moved with it. The
  `.defined.json` purity allow list adds `runtime/lib/run-record.mts: ["fs"]`.

## Inferred

- Persisting the record on the cache volume beats a `--run <file>` flag: both
  launcher and source shim mount that volume already, the repo stays write-free,
  and an agent cannot forget to capture stderr. The cost is one write on the
  opt-in `--timings` path, isolated behind the content-cache failure policy.
- A stderr guide plus placeholder-only stdout keeps the lake document
  diff-ready; instructions stay out of the document so there is nothing to
  delete after copying, and the placeholders are stable for review.

## Tested

- Unit: argv parsing for `reflect` (effort/base order, missing values, unknown
  args); `parseRunRecord`/`runRecordFileName`; `run-record.mts` round-trip,
  directory creation, replacement, absent-vs-unreadable; `runParsed` record
  write, write-failure notice, busy/no-timings no-write; `reflect-facts.mts`
  scripted git runner (empty commit, odd names, detached, no upstream, staged
  rename, malformed rev-list); whole-document renderer equality plus one test
  per decision and guide contract; `reflect.mts` collector defaults and
  `BaseRefError` classification; `runReflect` exit codes and dispatch without
  ratchet/lock/gate; launcher and shim `:ro`/cache-only/env forwarding and
  checksum pair; `env` adapter CPU facts.
- Gate: `defined comply` compliant; `defined reflect --effort smoke-test --base
98b60ca` via the checkout launcher rendered the report and guide and left the
  tree untouched.

## Open questions

- PR state (`PR #n open`) is left to the agent (offline image has no `gh`).
- An optional `explain reflect` topic waits until someone asks for it.
- Printed `/tmp` notification is not exposed to the scan; the candidate list is
  evidence only and cannot judge whether a suppression was justified.
