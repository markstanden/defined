---
Area: decisions
Keywords: purity, pure-module, pureModules, test files, selector, colocated tests, directory glob
Summary: A pureModules selector resolves against non-test files only, so a directory glob can cover a folder of colocated tests without selecting or failing them.
---

# `pureModules` never selects test files

A directory glob such as `runtime/core/**` is the natural way to declare a pure
folder, but it also matches every colocated `*.test.mts` file. Those were
selected as pure modules and then failed `defined/pure-module` on
`import "node:test"`. Test files are already excluded from the effect frontier,
boundaries and layers; pure modules now use the same rule.

## Facts

- `resolvePureModules` in `runtime/lib/purity.mts:171-185` passes the
  non-test filtered file lists into `selectFiles` with `isTestFile`, the
  predicate the frontier, boundaries and layers already use (`*.test.*`,
  `*.spec.*`). The rule itself still gates on `policy.pure.includes(file)` with
  no change (`runtime/config/purity-rules.mjs:553`), and the architecture chain
  check shares the resolver.
- A selector that matches only test files is a policy error naming the test
  exclusion, not a silent pass or a misleading missing-file message.
- `runtime/lib/purity.test.mts:277-288` pins the behaviour red-first: with
  `pureModules: ["runtime/core/**"]` and files
  `["runtime/core/glob.mts", "runtime/core/glob.test.mts"]`, `policy.pure` is
  `["runtime/core/glob.mts"]`.
- `runtime/purity-fixture.test.mts:205-209` adds a colocated test under the
  fixture's pure directory glob and asserts no finding for it (`:457`).
- `standards/node-purity.md:45-49` and `README.md:820-825` state the
  exemption.

## Tested

- `node --test runtime/lib/purity.test.mts` — red before the fix with the
  `.test.mts` path selected; green after (43 pass).
- `node --test runtime/purity-fixture.test.mts` — red before the fix with one
  finding on `lib/pure/colocated.test.mts`; green after (7 pass).

## Open questions

- None.
