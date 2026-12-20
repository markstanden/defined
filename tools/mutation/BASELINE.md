# Mutation audit baseline

Generated from the Stryker JSON report, fresh lcov and run log under `.mutation-testing/`
by `npm --prefix tools/mutation run mutation:baseline`. Raw reports remain
gitignored; compare later audits against these counts.

Audit commands: `npm --prefix tools/mutation run mutation:coverage`, `mutation`
and `mutation:summary`.

- **Scope:** 118 source files, 22861 mutants.
- **Test selection:** 132 test files.
- **Result:** 19545 killed, 2939 survived, 188 timeout, 183 no coverage, 6 runtime errors.
- **Scores:** 86.34% total, 87.04% covered, 85.52% strict kills (timeouts excluded).
- **Dry-run net:** 8797 ms (the timeout comparison input).
- **Timeout fan-out:** coveredBy median 2, p90 6, max 15 (n=188).
- **Not covering:** 5 — `cli/scan.test.mts`, `runtime/core/fixture-files.test.mts`, `runtime/editorconfig.test.mts`, `runtime/gate-fixture-cleanup.test.mts`, `runtime/lib/purity-rules.test.mts`.

| Module                                          |   Mutants |    Killed | Survived | Timeout |  No cov |      Score |    Covered | Survivor lines | Covered survivor lines |
| ----------------------------------------------- | --------: | --------: | -------: | ------: | ------: | ---------: | ---------: | -------------: | ---------------------: |
| `runtime/core/test-review/rules.mts`            |      3079 |      2584 |      450 |      33 |      12 |     85.00% |     85.33% |            285 |                    285 |
| `runtime/steps/eslint.mts`                      |       844 |       677 |      151 |       0 |      16 |     80.21% |     81.76% |            105 |                    105 |
| `standards/no-boolean-flag.mjs`                 |       518 |       375 |      128 |       0 |      15 |     72.39% |     74.55% |             65 |                     65 |
| `runtime/core/test-review/declarations.mts`     |      1163 |      1021 |      120 |      19 |       3 |     89.42% |     89.66% |             66 |                     66 |
| `runtime/comply.mts`                            |       977 |       811 |      110 |      11 |      44 |     84.22% |     88.20% |             93 |                     93 |
| `runtime/steps/purity.mts`                      |       573 |       445 |      103 |       0 |      25 |     77.66% |     81.20% |             71 |                     71 |
| `runtime/steps/dotnet-coverage.mts`             |       734 |       637 |       90 |       2 |       5 |     87.06% |     87.65% |             55 |                     55 |
| `runtime/core/mutation-report.mts`              |       600 |       511 |       84 |       5 |       0 |     86.00% |     86.00% |             48 |                     48 |
| `standards/cognitive-complexity.mjs`            |       383 |       298 |       83 |       0 |       2 |     77.81% |     78.22% |             54 |                     54 |
| `runtime/lib/explain-topics.mts`                |       521 |       439 |       82 |       0 |       0 |     84.26% |     84.26% |             74 |                     74 |
| `runtime/core/test-review/opencollection.mts`   |       371 |       287 |       81 |       2 |       1 |     77.90% |     78.11% |             32 |                     32 |
| `runtime/core/config-parse.mts`                 |      1094 |      1011 |       80 |       3 |       0 |     92.69% |     92.69% |             51 |                     51 |
| `standards/duplicate-shapes.mjs`                |       248 |       172 |       74 |       2 |       0 |     70.16% |     70.16% |             45 |                     45 |
| `runtime/core/ratchet.mts`                      |       752 |       677 |       73 |       2 |       0 |     90.29% |     90.29% |             53 |                     53 |
| `runtime/core/regex-trial/detectors.mts`        |       226 |       151 |       72 |       3 |       0 |     68.14% |     68.14% |             34 |                     34 |
| `runtime/steps/node-coverage.mts`               |       745 |       655 |       71 |       0 |      16 |     88.27% |     90.22% |             48 |                     48 |
| `runtime/core/import-graph.mts`                 |       371 |       299 |       63 |       9 |       0 |     83.02% |     83.02% |             36 |                     36 |
| `runtime/steps/test-hygiene.mts`                |       260 |       186 |       61 |       0 |      13 |     71.54% |     75.30% |             34 |                     34 |
| `runtime/core/test-review/dotnet-discovery.mts` |       459 |       397 |       57 |       5 |       0 |     87.58% |     87.58% |             47 |                     47 |
| `runtime/core/test-review/discovery.mts`        |       258 |       203 |       55 |       0 |       0 |     78.68% |     78.68% |             28 |                     28 |
| `standards/regex-density.mjs`                   |       191 |       143 |       46 |       2 |       0 |     75.92% |     75.92% |             27 |                     27 |
| `runtime/core/regex-trial/census.mts`           |       263 |       216 |       40 |       5 |       2 |     84.03% |     84.67% |             21 |                     21 |
| `runtime/core/test-review/mask.mts`             |       318 |       262 |       40 |      16 |       0 |     87.42% |     87.42% |             19 |                     19 |
| `runtime/steps/node.mts`                        |       286 |       245 |       40 |       0 |       1 |     85.66% |     85.96% |             35 |                     35 |
| `runtime/core/circumvention-scan.mts`           |       294 |       255 |       39 |       0 |       0 |     86.73% |     86.73% |             25 |                     25 |
| `runtime/steps/workflow.mts`                    |       264 |       220 |       39 |       1 |       4 |     83.71% |     85.00% |             27 |                     27 |
| `runtime/steps/dotnet.mts`                      |       357 |       317 |       38 |       0 |       2 |     88.80% |     89.30% |             28 |                     28 |
| `runtime/core/reflect-render.mts`               |       544 |       516 |       28 |       0 |       0 |     94.85% |     94.85% |             25 |                     25 |
| `runtime/steps/architecture.mts`                |       191 |       163 |       28 |       0 |       0 |     85.34% |     85.34% |             17 |                     17 |
| `lib/proc.mts`                                  |        90 |        31 |       27 |      32 |       0 |     70.00% |     70.00% |             20 |                     20 |
| `runtime/steps/tofu.mts`                        |       207 |       182 |       23 |       1 |       1 |     88.41% |     88.83% |             14 |                     14 |
| `runtime/core/node-lockfile.mts`                |        73 |        51 |       22 |       0 |       0 |     69.86% |     69.86% |             10 |                     10 |
| `runtime/lib/node-packages.mts`                 |       257 |       238 |       19 |       0 |       0 |     92.61% |     92.61% |             10 |                     10 |
| `runtime/steps/shell.mts`                       |       145 |       118 |       19 |       4 |       4 |     84.14% |     86.52% |             10 |                     10 |
| `runtime/core/coverage-diagnostic.mts`          |       155 |       133 |       18 |       4 |       0 |     88.39% |     88.39% |             11 |                     11 |
| `runtime/lib/lock.mts`                          |       117 |        99 |       17 |       1 |       0 |     85.47% |     85.47% |             10 |                     10 |
| `runtime/steps/naming.mts`                      |        90 |        73 |       17 |       0 |       0 |     81.11% |     81.11% |             12 |                     12 |
| `runtime/lib/ratchet-run.mts`                   |        90 |        74 |       15 |       0 |       1 |     82.22% |     83.15% |             13 |                     13 |
| `runtime/steps/node-checks.mts`                 |       107 |        86 |       15 |       0 |       6 |     80.37% |     85.15% |              9 |                      9 |
| `runtime/core/mutation-commands.mts`            |       219 |       205 |       14 |       0 |       0 |     93.61% |     93.61% |              8 |                      8 |
| `runtime/core/purity.mts`                       |       258 |       242 |       14 |       0 |       2 |     93.80% |     94.53% |             10 |                     10 |
| `runtime/core/report.mts`                       |       186 |       172 |       14 |       0 |       0 |     92.47% |     92.47% |              6 |                      6 |
| `runtime/lib/cache.mts`                         |       147 |       133 |       14 |       0 |       0 |     90.48% |     90.48% |             10 |                     10 |
| `runtime/steps/typecheck.mts`                   |        90 |        76 |       14 |       0 |       0 |     84.44% |     84.44% |              7 |                      7 |
| `runtime/core/agents-block.mts`                 |       121 |       108 |       13 |       0 |       0 |     89.26% |     89.26% |              6 |                      6 |
| `runtime/core/base-tree-git.mts`                |        59 |        46 |       13 |       0 |       0 |     77.97% |     77.97% |              4 |                      4 |
| `runtime/core/perf-bench.mts`                   |       326 |       310 |       12 |       4 |       0 |     96.32% |     96.32% |              6 |                      6 |
| `runtime/core/reflect-facts.mts`                |       184 |       171 |       12 |       1 |       0 |     93.48% |     93.48% |              7 |                      7 |
| `standards/ast-walk.mjs`                        |        34 |        22 |       12 |       0 |       0 |     64.71% |     64.71% |             12 |                     12 |
| `runtime/core/mutation-container.mts`           |       159 |       148 |       11 |       0 |       0 |     93.08% |     93.08% |             11 |                     11 |
| `runtime/core/snippet-guard.mts`                |        96 |        80 |       11 |       1 |       4 |     84.38% |     88.04% |              6 |                      6 |
| `runtime/core/migrations.mts`                   |       155 |       145 |       10 |       0 |       0 |     93.55% |     93.55% |              9 |                      9 |
| `runtime/core/node-package-plan.mts`            |        87 |        77 |       10 |       0 |       0 |     88.51% |     88.51% |              4 |                      4 |
| `lib/capture.mts`                               |        63 |        50 |        8 |       5 |       0 |     87.30% |     87.30% |              5 |                      5 |
| `runtime/core/regex-trial/report.mts`           |        82 |        74 |        8 |       0 |       0 |     90.24% |     90.24% |              5 |                      5 |
| `runtime/core/timing-grammar.mts`               |        72 |        64 |        8 |       0 |       0 |     88.89% |     88.89% |              5 |                      5 |
| `runtime/lib/cache-metrics.mts`                 |        36 |        28 |        8 |       0 |       0 |     77.78% |     77.78% |              3 |                      3 |
| `runtime/steps/yaml.mts`                        |        74 |        66 |        8 |       0 |       0 |     89.19% |     89.19% |              5 |                      5 |
| `runtime/core/reflect.mts`                      |       126 |       119 |        7 |       0 |       0 |     94.44% |     94.44% |              4 |                      4 |
| `runtime/lib/scratch.mts`                       |        82 |        73 |        7 |       2 |       0 |     91.46% |     91.46% |              6 |                      6 |
| `lib/git.mts`                                   |        51 |        44 |        6 |       0 |       1 |     86.27% |     88.00% |              2 |                      2 |
| `runtime/core/bounded-output.mts`               |        57 |        51 |        6 |       0 |       0 |     89.47% |     89.47% |              5 |                      5 |
| `runtime/core/test-review/suppression.mts`      |        87 |        81 |        6 |       0 |       0 |     93.10% |     93.10% |              4 |                      4 |
| `runtime/core/workflow-files.mts`               |        41 |        35 |        6 |       0 |       0 |     85.37% |     85.37% |              2 |                      2 |
| `runtime/steps/node-deps.mts`                   |        96 |        90 |        6 |       0 |       0 |     93.75% |     93.75% |              4 |                      4 |
| `runtime/core/base-session.mts`                 |        24 |        19 |        5 |       0 |       0 |     79.17% |     79.17% |              5 |                      5 |
| `runtime/core/coverage-population.mts`          |        56 |        51 |        5 |       0 |       0 |     91.07% |     91.07% |              5 |                      5 |
| `runtime/lib/eslint-example.mts`                |        56 |        51 |        5 |       0 |       0 |     91.07% |     91.07% |              5 |                      5 |
| `runtime/setup.mts`                             |       108 |       102 |        5 |       0 |       1 |     94.44% |     95.33% |              5 |                      5 |
| `runtime/core/finding-migrations.mts`           |        85 |        80 |        4 |       0 |       1 |     94.12% |     95.24% |              3 |                      3 |
| `runtime/core/glob.mts`                         |        63 |        58 |        4 |       1 |       0 |     93.65% |     93.65% |              3 |                      3 |
| `runtime/core/mutation-audit.mts`               |        90 |        86 |        4 |       0 |       0 |     95.56% |     95.56% |              4 |                      4 |
| `runtime/lib/base-tree.mts`                     |        84 |        79 |        4 |       0 |       1 |     94.05% |     95.18% |              3 |                      3 |
| `runtime/lib/managed-files.mts`                 |        25 |        21 |        4 |       0 |       0 |     84.00% |     84.00% |              2 |                      2 |
| `runtime/core/js-files.mts`                     |        18 |        15 |        3 |       0 |       0 |     83.33% |     83.33% |              2 |                      2 |
| `runtime/lib/explain.mts`                       |        24 |        21 |        3 |       0 |       0 |     87.50% |     87.50% |              2 |                      2 |
| `lib/proc-result.mts`                           |        47 |        45 |        2 |       0 |       0 |     95.74% |     95.74% |              2 |                      2 |
| `runtime/core/argv.mts`                         |       231 |       226 |        2 |       3 |       0 |     99.13% |     99.13% |              2 |                      2 |
| `runtime/core/coverage.mts`                     |        50 |        47 |        2 |       1 |       0 |     96.00% |     96.00% |              1 |                      1 |
| `runtime/core/mutation-changed.mts`             |        27 |        25 |        2 |       0 |       0 |     92.59% |     92.59% |              2 |                      2 |
| `runtime/core/ownership-drift.mts`              |        31 |        29 |        2 |       0 |       0 |     93.55% |     93.55% |              2 |                      2 |
| `runtime/core/purity-migration.mts`             |         9 |         8 |        1 |       0 |       0 |     88.89% |     88.89% |              1 |                      1 |
| `runtime/core/severities.mts`                   |        21 |        20 |        1 |       0 |       0 |     95.24% |     95.24% |              1 |                      1 |
| `runtime/lib/adapters/console.mts`              |         5 |         4 |        1 |       0 |       0 |     80.00% |     80.00% |              1 |                      1 |
| `runtime/lib/adapters/fs.mts`                   |        58 |        57 |        1 |       0 |       0 |     98.28% |     98.28% |              1 |                      1 |
| `runtime/lib/adapters/random.mts`               |         2 |         1 |        1 |       0 |       0 |     50.00% |     50.00% |              1 |                      1 |
| `runtime/lib/agents-block.mts`                  |        18 |        17 |        1 |       0 |       0 |     94.44% |     94.44% |              1 |                      1 |
| `runtime/lib/scoped-command.mts`                |        70 |        69 |        1 |       0 |       0 |     98.57% |     98.57% |              1 |                      1 |
| `lib/paths.mts`                                 |        15 |        12 |        0 |       3 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `lib/proc-errors.mts`                           |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/ctx.mts`                          |        20 |        20 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/errno.mts`                        |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/eslint-config.mts`                |        17 |        17 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/eslint-example.mts`               |        32 |        32 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/eslint-migration.mts`             |        10 |        10 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/explain-render.mts`               |         1 |         1 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/managed-files.mts`                |        24 |        24 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/mutation-concurrency.mts`         |        33 |        33 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/prettier-config.mts`              |         8 |         8 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/property-seed-resolve.mts`        |        23 |        21 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/regex-escape.mts`                 |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/run-record.mts`                   |        15 |        15 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/scope.mts`                        |        13 |        13 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/step-result.mts`                  |        33 |        33 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/test-review/line-index.mts`       |        27 |        22 |        0 |       5 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/timings.mts`                      |        24 |        24 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/core/tree-snapshot.mts`                |        13 |        13 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/adapters/clock.mts`                |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/adapters/env.mts`                  |        11 |        11 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/adapters/process.mts`              |        14 |        14 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/adapters/timer.mts`                |         6 |         6 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/config-path.mts`                   |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/config.mts`                        |        16 |        16 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/ctx.mts`                           |        14 |        14 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/reflect-wiring.mts`                |        18 |        18 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/run-record.mts`                    |        32 |        32 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/lib/timings.mts`                       |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `standards/eslint-env.mjs`                      |         1 |         1 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| **All**                                         | **22861** | **19545** | **2939** | **188** | **183** | **86.34%** | **87.04%** |              — |                      — |

Survivors are audit follow-up, not a gate failure; triage by survivor cluster
rather than relying on the aggregate score alone.
