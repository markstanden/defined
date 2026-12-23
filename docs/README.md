---
Area: root
Keywords: defined gate, project brief, verified commands, layout, traps, deep dives, container image, quality gate, named volume, mount point, rootless podman
Summary: The `defined` project brief — what the repo is, the commands that prove it, the layout, and the traps worth not re-deriving.
---

# Project brief

Portable quality gate: one container image (the "defined gate") that detects a
repo's stack and runs house checks. Source repo has no application code —
verification is the gate's own suite plus the self-host gate.

## Verified commands

- `node --test` — full unit suite; 500 pass on 2026-10-04 (475 before #68;
  fixture e2e inside it skips cleanly without podman).
- `node --test runtime/fixture.test.mts` — the real-container e2e: builds/drives
  the gate image over a generated broken repo; needs podman or docker. Runs the
  tofu step with no registry egress since #90 (fixture is provider-free).
- `./runtime/comply.sh` — the gate on itself (`defined comply` equivalent for
  gate development). `--check-only` is the read-only pass. Both print one JSON
  result line. Tool-pin changes rebuild the image automatically.
- TypeScript typecheck runs in-image (global `tsc`).

## Layout

- `runtime/steps/<id>.mts` — one module per run-plan step; runners are injected
  so step tests use fakes from `runtime/test-helpers.mts` (test-only module).
- `runtime/config/` — baked consumer-facing configs (`prettier.config.mjs`,
  `yamllint.yml`, the purity configs, the AGENTS block); plugins must install
  under the `/opt/defined` prefix. The house ESLint config lives in `standards/`
  because it is also a seeded artefact.
- `runtime/core/` pure gate logic, `runtime/lib/` effectful shell and adapters,
  `lib/` shared host modules, `cli/` launcher.
- `runtime/tool-versions.env` — the single pin source; its sha256 (first 12) IS
  the local image tag and the published tag.
- `standards/` — opt-in gate-owned defaults + house doctrine (installed only
  when `.defined.json` `seed` names them; comply restores each copy).
- `runtime/lib/explain.mts` — step/rule/guide → house-doc map (`docRel`); `defined
  explain` serves `standards/` docs verbatim.
- `docs/` — knowledge: this brief, `<area>/` deep dives, `decisions/`, `issues/`.
  `docs/plans/PLAN_*.md` is session scratch, gitignored via `.git/info/exclude`
  (pattern `PLAN_*.md`), never committed.

## Traps

- The gate's own eslint enforces cyclomatic complexity ≤ 10: a step function
  over that fails the gate. Extract helpers (e.g. #68's `partitionByHash` +
  `verifyNode`/`verifyEslint`) rather than adding branches in place.
- ESLint flat config silently ignores files outside the eslint process CWD's
  base path: running the house config from a foreign cwd returns `[]` with
  rc 0 and no diagnostics. Always set cwd to the repo root. (Bit the docblock
  compliance sweep 2026-10-03 — false zero.)
- In-memory `Linter.verify` needs a `files` match in the config object or it
  reports "No matching configuration found".
- `dotnet format --verify-no-changes` on a project whose build fails reports
  the BUILD errors; the dotnet step's "format findings" notice carries that
  output, and can mean a build failure (e.g. CS1591) or a non-fixable
  suggestion diagnostic, not only a formatting diff.
- The e2e tofu fixture must stay provider-free: a declared provider makes
  `tofu init` fetch from the registry and flake on egress. Core-only
  `terraform_data`, no `required_providers` (#89/#90). tflint's
  `terraform_required_providers` box only checks providers actually referenced,
  so the block's absence is clean.
- jsdoc plugin (v65) quirks behind the documentation floor: its fixers must
  stay disabled (`enableFixer: false`) — they manufacture empty `@param` stubs;
  `require-param-name` checks tag presence only; `publicOnly` misses exported
  class members (explicit `MethodDefinition`/`PropertyDefinition` contexts are
  needed), and `require-description` catches empty/whitespace blocks only, not
  junk summaries.
- `defined explain <step>` docs live in `standards/`; the README is not served,
  so a path the README documents is invisible to explain until a `standards/`
  doc exists (`docRel`).
- Anything held across a `comply` run must release before `runGate`'s
  `process.exit` on a failing run: that exit does not unwind a `finally` and
  once stranded the #75 lock, so the very next run reported `busy`. See
  [`runtime/comply-checkout-lock.md`](runtime/comply-checkout-lock.md).
- `pr-flow`'s `pr-prep.sh post-merge` counts a `skipped` run as a failing
  conclusion — a trap for any workflow that legitimately skips. `Defined Gate`
  no longer trips it: on this repo the job runs a host-repo validation step and
  concludes `success`. See
  [`runtime/managed-workflow-self-audit.md`](runtime/managed-workflow-self-audit.md).
- A named volume mounted at a path _inside_ the bind-mounted repo
  (`defined-node-<pin>-<repo_hash>:/repo/node_modules`) makes the engine create
  that mount point on the host as the namespace root — `100000:100000` under
  rootless podman — leaving a directory the invoking user cannot write, so a
  host `npm install` there fails. `cli/defined` and `runtime/comply.sh` create
  it as the invoking user before the run and drop it afterwards when empty
  (`cli/defined.test.mts`, `runtime/comply-sh.test.mts`). A dir an earlier run
  already poisoned is not repaired — only root can `chown` — so both warn and
  name the one-off `rmdir`. `explain` mounts no deps volume and never creates
  one.

## Status

The fifteen-issue `issues-attack` roadmap is landed: #68 (content caches) was
squash-merged as #99 (`83695b8`, 2026-10-04) and the effort's plan record is
closed. Two backlog issues remain open: [#91 (lint `.astro` files in the eslint
step)](issues/91-astro-lint.md) and [#92 (Tailwind CSS check or a documented
non-goal)](issues/92-tailwind-position.md). Deep dives below.

## Deep dives

- [`runtime/async-process-runner.md`](runtime/async-process-runner.md) — the
  async process runner (#69).
- [`runtime/content-caches.md`](runtime/content-caches.md) — per-file
  prettier/eslint verdict caches (#68).
- [`runtime/bounded-concurrency.md`](runtime/bounded-concurrency.md) — bounded
  concurrency + deterministic reports (#70).
- [`runtime/comply-checkout-lock.md`](runtime/comply-checkout-lock.md) — the
  per-checkout comply lock (#75).
- [`runtime/managed-workflow-self-audit.md`](runtime/managed-workflow-self-audit.md)
  — why this repo keeps its managed workflow (and how the host-repo step made
  it green).
- [`runtime/coverage-boundary-property-tests.md`](runtime/coverage-boundary-property-tests.md)
  — the exact-boundary coverage defect, the property test that found it, and
  the dev-dependency restore inside the container.
- [`runtime/warm-copy-stability.md`](runtime/warm-copy-stability.md) — the
  read-only copy race: the stat bracket, the raced-pass error and the
  coverage-scoped diagnostics hint (#67).
