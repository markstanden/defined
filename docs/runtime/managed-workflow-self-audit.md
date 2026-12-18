---
Area: runtime
Keywords: managed workflow, defined--verify.yml, workflow.disable, seed, self-host, dogfood, actionlint, zizmor, gitleaks, checkSetup, skipped, pr-flow, post-merge
Summary: Why this repo keeps its managed `.github/workflows/defined--verify.yml` (dogfood + audit + byte-parity), why `workflow.disable` is the wrong tool here, and how the host-repo validation step fixed the pr-flow post-merge `skipped` false positive. Amended by opt-in seeding: the workflow is installed only when `seed` names it, and this repo opts in.
---

# Why this repo keeps its managed workflow

Claim sections follow [`standards/documentation.md`](../../standards/documentation.md).

This repo installs `.github/workflows/defined--verify.yml` even though its gate
steps are skipped on `markstanden/defined` (a host-repo validation step runs
instead). The question that prompted this note: since `workflow.disable` now
exists, should this repo switch it on and `git rm` the copy to keep the Actions
tab clean? Short answer: no — the copy is the self-audit vehicle for the one
workflow every consumer runs.

## The guard

### Facts

- Each gate step in `.github/workflows/defined--verify.yml` carries
  `if: github.repository != 'markstanden/defined'`; on this repo those steps are
  skipped and a single `Host repo — managed workflow live validation` step runs
  instead, so the job concludes `success`. An earlier revision guarded the whole
  job, which made the run conclude `skipped` (observed in the post-merge rollup
  for merge `77a97be`: `Defined Gate #37183205750:completed/skipped`).
- `AGENTS.md` records the reason: the published image would compare its
  baked standards against a working tree mid-change, so any PR touching a managed
  file would false-fail on drift until release. This repo is covered by
  `.github/workflows/defined--test.yml` instead.

## What the installed copy earns its keep on

### Facts

- `workflow.disable` stopped the gate installing and checking the managed
  workflow. It was documented for hosts that **cannot** run it (Azure DevOps,
  GitLab, a private server) — `runtime/lib/config.mts:124`-`130`, `README.md:316`-`326`.
  It was not a "quiet the skipped run" knob. (Amended by
  [opt-in-seeding](../decisions/opt-in-seeding.md): the key is retired and
  fails the config parse; a host that cannot run the workflow simply does not
  name `workflow` in `seed`.)
- On every self-host `verify`, `checkSetup` byte-compares each opted-in
  file (the workflow included) against the baked source via `checkManagedFiles` —
  `runtime/setup.mts:214`-`233`. `bootstrapFiles` dropped the workflow from that
  set when disabled (`runtime/setup.mts:93`-`95`), so disabling also dropped the
  parity check. (Amended by [opt-in-seeding](../decisions/opt-in-seeding.md):
  `bootstrapFiles` and the switch are gone; the workflow is compared because
  this repo's `seed` names `workflow`.)
- The `workflow` step actionlints `filterWorkflowFiles`
  (`.github/workflows/*.yml`) and zizmors `filterWorkflowAuditFiles` (the same plus
  `.github/dependabot.yml`) — `runtime/steps/workflow.mts:190`-`230`,
  `runtime/core/workflow-files.mts:21`-`41`. The source of truth,
  `standards/workflows/defined--verify.yml`, sits **outside** that glob.

### Inferred

- Therefore deleting the installed copy and disabling would remove the
  only actionlint/zizmor/gitleaks coverage of the managed workflow's content, plus
  the byte-parity self-check. The gap: this was reasoned from the file globs, not
  proven by deleting the copy and re-running the gate.

## Recommendation

### Inferred

- Keep the installed copy. The host-repo job is one no-op step; the
  copy is dogfood, audit and parity for the artifact every consumer runs.
- If a clean Actions tab is wanted later, the principled order is to
  add `standards/workflows/defined--verify.yml` to the `workflow` step's audit set
  **first**, then drop `workflow` from `seed` and `git rm` the installed copy.
  Removing without relocating the audit trades a visible no-op for an invisible
  loss.

### Open questions

- Is relocating the audit worth it, and how does the naming
  step's workflow grammar interact with a `standards/workflows/` path it does not
  currently see? Blocked on: a decision to pursue a clean CI surface at all.

## Trap: `pr-flow` post-merge false positive

### Facts

- The `pr-flow` skill's `pr-prep.sh post-merge` reported `state: "red"` for
  merge `77a97be` solely because `Defined Gate` concluded `skipped`; the two real
  runs (`Defined Tests`, `Publish Defined Image`) were queued/successful. The
  post-merge verdict scale counts `skipped` as a failing conclusion.
- Resolved at source: the job now runs the host-repo validation step and
  skips the gate steps individually, so the run concludes `success` and the false
  positive cannot recur. Observed in the post-merge rollup for the PR #98 merge
  `f17b0f9`: `Defined Gate #37188692926:completed/success`. A `skipped` run still
  proves GitHub accepted the workflow file — an invalid one concludes
  `startup_failure`, not `skipped` — but a green run states it plainly.
- The `pr-prep` scale still counts `skipped` as failing, so any other
  workflow that legitimately skips on a push will still read red; that is a
  `pr-prep` concern, not this repo's. Its two verdicts disagree: pre-merge
  `judgeChecks` treats `SKIPPED` as green, while post-merge `judgeRuns` marks any
  non-`success` conclusion failed (`lib/pr-prep.mts` in the pr-prep source).

### Inferred

- For this repo that verdict was always a false positive — the skip
  was by design. Two fixes were open: treat `skipped` as neutral in the verdict
  scale, or expect and ignore it here.

## Trap: the double trigger

### Facts

- The managed workflow triggered on both `pull_request` and an unfiltered
  `push`, so a pushed PR tip ran twice: one `push` run and one `pull_request`
  run, two `Defined Gate` checks for one commit. Observed on PR #162,
  2026-12-07. The concurrency group keys on `github.ref`, and
  `refs/heads/<branch>` differs from `refs/pull/<n>/merge`, so it cannot
  collapse them.
- The push trigger is now `push: branches: [main]`; `pull_request` is unchanged
  (`standards/workflows/defined--verify.yml`). A feature-branch push is gated
  when its pull request opens.

### Inferred

- Gating a branch push **and** its pull request buys nothing and costs a second
  full run per tip; the pull-request run is the one a reviewer reads. Post-merge
  coverage comes from the `main` push, which the release and post-merge verdicts
  use.
- Hard-coding `main` is the one trade. `github.event.repository.default_branch`
  is not usable in `on.push.branches`, and a job-level skip would produce the
  `skipped` run this doc already records as a false positive (above). A
  consumer whose default branch is not `main` keeps full PR gating and should
  raise the name upstream.
