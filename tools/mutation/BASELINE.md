# Mutation audit baseline

Generated from the Stryker JSON reports, fresh lcov and run log under `.mutation-testing/`
by the mutation-harness engine. Raw reports remain gitignored; compare
later audits against these counts.

## Script audit

- **Scope:** 119 source files, 22525 mutants.
- **Test selection:** 133 test files.
- **Result:** 19265 killed, 2881 survived, 187 timeout, 186 no coverage, 6 errors.
- **Scores:** 86.38% total, 87.10% covered, 85.55% strict kills (timeouts excluded).
- **Dry-run net:** 9519 ms (the timeout comparison input).
- **Timeout fan-out:** coveredBy median 2, p90 7, max 16 (n=187).
- **Not covering:** 5 — `cli/scan.test.mts`, `runtime/core/fixture-files.test.mts`, `runtime/editorconfig.test.mts`, `runtime/gate-fixture-cleanup.test.mts`, `runtime/lib/purity-rules.test.mts`.

| Module                             |   Mutants |    Killed | Survived | Timeout |  No cov |      Score |    Covered | Survivor lines | Covered survivor lines |
| ---------------------------------- | --------: | --------: | -------: | ------: | ------: | ---------: | ---------: | -------------: | ---------------------: |
| `lib`                              |       273 |       189 |       43 |      40 |       1 |     83.88% |     84.19% |             29 |                     29 |
| `capture.mts`                      |        63 |        50 |        8 |       5 |       0 |     87.30% |     87.30% |              5 |                      5 |
| `git.mts`                          |        51 |        44 |        6 |       0 |       1 |     86.27% |     88.00% |              2 |                      2 |
| `paths.mts`                        |        15 |        12 |        0 |       3 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `proc-errors.mts`                  |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `proc-result.mts`                  |        47 |        45 |        2 |       0 |       0 |     95.74% |     95.74% |              2 |                      2 |
| `proc.mts`                         |        90 |        31 |       27 |      32 |       0 |     70.00% |     70.00% |             20 |                     20 |
| `runtime`                          |      1195 |      1010 |      125 |      11 |      48 |     85.51% |     89.09% |            107 |                    107 |
| `comply.mts`                       |      1087 |       908 |      120 |      11 |      47 |     84.62% |     88.45% |            102 |                    102 |
| `setup.mts`                        |       108 |       102 |        5 |       0 |       1 |     94.44% |     95.33% |              5 |                      5 |
| `runtime/core`                     |     12771 |     11174 |     1449 |     121 |      25 |     88.46% |     88.63% |            874 |                    874 |
| `agents-block.mts`                 |       121 |       108 |       13 |       0 |       0 |     89.26% |     89.26% |              6 |                      6 |
| `argv.mts`                         |       293 |       285 |        2 |       6 |       0 |     99.32% |     99.32% |              2 |                      2 |
| `audit-config.mts`                 |        91 |        83 |        8 |       0 |       0 |     91.21% |     91.21% |              2 |                      2 |
| `audit-declarations.mts`           |       128 |       126 |        2 |       0 |       0 |     98.44% |     98.44% |              2 |                      2 |
| `audit-rules.mts`                  |        11 |        11 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `audit-scope.mts`                  |        69 |        63 |        4 |       2 |       0 |     94.20% |     94.20% |              3 |                      3 |
| `audit.mts`                        |        81 |        74 |        6 |       1 |       0 |     92.59% |     92.59% |              5 |                      5 |
| `base-session.mts`                 |        24 |        19 |        5 |       0 |       0 |     79.17% |     79.17% |              5 |                      5 |
| `base-tree-git.mts`                |        59 |        46 |       13 |       0 |       0 |     77.97% |     77.97% |              4 |                      4 |
| `bounded-output.mts`               |        57 |        51 |        6 |       0 |       0 |     89.47% |     89.47% |              5 |                      5 |
| `circumvention-scan.mts`           |       292 |       251 |       41 |       0 |       0 |     85.96% |     85.96% |             27 |                     27 |
| `config-parse.mts`                 |      1094 |      1011 |       80 |       3 |       0 |     92.69% |     92.69% |             51 |                     51 |
| `coverage-diagnostic.mts`          |       155 |       133 |       18 |       4 |       0 |     88.39% |     88.39% |             11 |                     11 |
| `coverage-population.mts`          |        56 |        51 |        5 |       0 |       0 |     91.07% |     91.07% |              5 |                      5 |
| `coverage.mts`                     |        50 |        47 |        2 |       1 |       0 |     96.00% |     96.00% |              1 |                      1 |
| `ctx.mts`                          |        20 |        20 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `errno.mts`                        |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `eslint-config.mts`                |        17 |        17 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `eslint-example.mts`               |        32 |        32 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `eslint-migration.mts`             |        10 |        10 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `explain-render.mts`               |         1 |         1 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `finding-migrations.mts`           |        85 |        80 |        4 |       0 |       1 |     94.12% |     95.24% |              3 |                      3 |
| `glob.mts`                         |        63 |        58 |        4 |       1 |       0 |     93.65% |     93.65% |              3 |                      3 |
| `import-graph.mts`                 |       371 |       299 |       63 |       9 |       0 |     83.02% |     83.02% |             36 |                     36 |
| `js-files.mts`                     |        18 |        15 |        3 |       0 |       0 |     83.33% |     83.33% |              2 |                      2 |
| `managed-files.mts`                |        24 |        24 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `migrations.mts`                   |       155 |       145 |       10 |       0 |       0 |     93.55% |     93.55% |              9 |                      9 |
| `node-lockfile.mts`                |        73 |        51 |       22 |       0 |       0 |     69.86% |     69.86% |             10 |                     10 |
| `node-package-plan.mts`            |        87 |        77 |       10 |       0 |       0 |     88.51% |     88.51% |              4 |                      4 |
| `ownership-drift.mts`              |        31 |        30 |        1 |       0 |       0 |     96.77% |     96.77% |              1 |                      1 |
| `perf-bench.mts`                   |       326 |       310 |       12 |       4 |       0 |     96.32% |     96.32% |              6 |                      6 |
| `prettier-config.mts`              |         8 |         8 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `property-seed-resolve.mts`        |        23 |        21 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `purity-migration.mts`             |         9 |         8 |        1 |       0 |       0 |     88.89% |     88.89% |              1 |                      1 |
| `purity.mts`                       |       258 |       242 |       14 |       0 |       2 |     93.80% |     94.53% |             10 |                     10 |
| `ratchet.mts`                      |       752 |       679 |       73 |       0 |       0 |     90.29% |     90.29% |             53 |                     53 |
| `reflect-facts.mts`                |       184 |       171 |       12 |       1 |       0 |     93.48% |     93.48% |              7 |                      7 |
| `reflect-render.mts`               |       544 |       516 |       28 |       0 |       0 |     94.85% |     94.85% |             25 |                     25 |
| `reflect.mts`                      |       126 |       119 |        7 |       0 |       0 |     94.44% |     94.44% |              4 |                      4 |
| `regex-escape.mts`                 |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `regex-trial/census.mts`           |       263 |       216 |       40 |       5 |       2 |     84.03% |     84.67% |             21 |                     21 |
| `regex-trial/detectors.mts`        |       226 |       151 |       72 |       3 |       0 |     68.14% |     68.14% |             34 |                     34 |
| `regex-trial/report.mts`           |        82 |        74 |        8 |       0 |       0 |     90.24% |     90.24% |              5 |                      5 |
| `report.mts`                       |       186 |       172 |       14 |       0 |       0 |     92.47% |     92.47% |              6 |                      6 |
| `run-record.mts`                   |        15 |        15 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `scope.mts`                        |        13 |        13 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `severities.mts`                   |        21 |        20 |        1 |       0 |       0 |     95.24% |     95.24% |              1 |                      1 |
| `snippet-guard.mts`                |        96 |        80 |       11 |       1 |       4 |     84.38% |     88.04% |              6 |                      6 |
| `step-result.mts`                  |        33 |        33 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `suppression-grammar.mts`          |       116 |       105 |       11 |       0 |       0 |     90.52% |     90.52% |             10 |                     10 |
| `test-review/declarations.mts`     |      1163 |      1021 |      120 |      19 |       3 |     89.42% |     89.66% |             66 |                     66 |
| `test-review/discovery.mts`        |       258 |       203 |       55 |       0 |       0 |     78.68% |     78.68% |             28 |                     28 |
| `test-review/dotnet-discovery.mts` |       459 |       397 |       57 |       5 |       0 |     87.58% |     87.58% |             47 |                     47 |
| `test-review/line-index.mts`       |        27 |        22 |        0 |       5 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `test-review/mask.mts`             |       318 |       262 |       40 |      16 |       0 |     87.42% |     87.42% |             19 |                     19 |
| `test-review/opencollection.mts`   |       371 |       287 |       81 |       2 |       1 |     77.90% |     78.11% |             32 |                     32 |
| `test-review/rules.mts`            |      3079 |      2584 |      450 |      33 |      12 |     85.00% |     85.33% |            285 |                    285 |
| `test-review/suppression.mts`      |        87 |        81 |        6 |       0 |       0 |     93.10% |     93.10% |              4 |                      4 |
| `timing-grammar.mts`               |        72 |        64 |        8 |       0 |       0 |     88.89% |     88.89% |              5 |                      5 |
| `timings.mts`                      |        24 |        24 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `tree-snapshot.mts`                |        13 |        13 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `workflow-files.mts`               |        41 |        35 |        6 |       0 |       0 |     85.37% |     85.37% |              2 |                      2 |
| `runtime/lib`                      |      1848 |      1645 |      198 |       3 |       2 |     89.18% |     89.27% |            157 |                    157 |
| `adapters/clock.mts`               |         5 |         5 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `adapters/console.mts`             |         5 |         4 |        1 |       0 |       0 |     80.00% |     80.00% |              1 |                      1 |
| `adapters/env.mts`                 |        11 |        11 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `adapters/fs.mts`                  |        58 |        57 |        1 |       0 |       0 |     98.28% |     98.28% |              1 |                      1 |
| `adapters/process.mts`             |        14 |        14 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `adapters/random.mts`              |         2 |         1 |        1 |       0 |       0 |     50.00% |     50.00% |              1 |                      1 |
| `adapters/timer.mts`               |         6 |         6 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `agents-block.mts`                 |        18 |        17 |        1 |       0 |       0 |     94.44% |     94.44% |              1 |                      1 |
| `audit-wiring.mts`                 |       114 |       100 |       14 |       0 |       0 |     87.72% |     87.72% |             13 |                     13 |
| `base-tree.mts`                    |        84 |        79 |        4 |       0 |       1 |     94.05% |     95.18% |              3 |                      3 |
| `cache-metrics.mts`                |        36 |        28 |        8 |       0 |       0 |     77.78% |     77.78% |              3 |                      3 |
| `cache.mts`                        |       147 |       133 |       14 |       0 |       0 |     90.48% |     90.48% |             10 |                     10 |
| `config-path.mts`                  |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `config.mts`                       |        16 |        16 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `ctx.mts`                          |        14 |        14 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `eslint-example.mts`               |        56 |        51 |        5 |       0 |       0 |     91.07% |     91.07% |              5 |                      5 |
| `explain-topics.mts`               |       533 |       450 |       83 |       0 |       0 |     84.43% |     84.43% |             75 |                     75 |
| `explain.mts`                      |        24 |        21 |        3 |       0 |       0 |     87.50% |     87.50% |              2 |                      2 |
| `lock.mts`                         |       117 |        99 |       17 |       1 |       0 |     85.47% |     85.47% |             10 |                     10 |
| `managed-files.mts`                |        25 |        21 |        4 |       0 |       0 |     84.00% |     84.00% |              2 |                      2 |
| `node-packages.mts`                |       257 |       238 |       19 |       0 |       0 |     92.61% |     92.61% |             10 |                     10 |
| `ratchet-run.mts`                  |        90 |        74 |       15 |       0 |       1 |     82.22% |     83.15% |             13 |                     13 |
| `reflect-wiring.mts`               |        18 |        18 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `run-record.mts`                   |        32 |        32 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `scoped-command.mts`               |        70 |        69 |        1 |       0 |       0 |     98.57% |     98.57% |              1 |                      1 |
| `scratch.mts`                      |        82 |        73 |        7 |       2 |       0 |     91.46% |     91.46% |              6 |                      6 |
| `timings.mts`                      |         7 |         7 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `runtime/steps`                    |      5063 |      4236 |      723 |       8 |      93 |     83.87% |     85.44% |            481 |                    481 |
| `architecture.mts`                 |       191 |       163 |       28 |       0 |       0 |     85.34% |     85.34% |             17 |                     17 |
| `dotnet-coverage.mts`              |       734 |       637 |       90 |       2 |       5 |     87.06% |     87.65% |             55 |                     55 |
| `dotnet.mts`                       |       357 |       317 |       38 |       0 |       2 |     88.80% |     89.30% |             28 |                     28 |
| `eslint.mts`                       |       844 |       677 |      151 |       0 |      16 |     80.21% |     81.76% |            105 |                    105 |
| `naming.mts`                       |        90 |        73 |       17 |       0 |       0 |     81.11% |     81.11% |             12 |                     12 |
| `node-checks.mts`                  |       107 |        86 |       15 |       0 |       6 |     80.37% |     85.15% |              9 |                      9 |
| `node-coverage.mts`                |       745 |       655 |       71 |       0 |      16 |     88.27% |     90.22% |             48 |                     48 |
| `node-deps.mts`                    |        96 |        90 |        6 |       0 |       0 |     93.75% |     93.75% |              4 |                      4 |
| `node.mts`                         |       286 |       245 |       40 |       0 |       1 |     85.66% |     85.96% |             35 |                     35 |
| `purity.mts`                       |       573 |       445 |      103 |       0 |      25 |     77.66% |     81.20% |             71 |                     71 |
| `shell.mts`                        |       145 |       118 |       19 |       4 |       4 |     84.14% |     86.52% |             10 |                     10 |
| `test-hygiene.mts`                 |       260 |       186 |       61 |       0 |      13 |     71.54% |     75.30% |             34 |                     34 |
| `tofu.mts`                         |       207 |       182 |       23 |       1 |       1 |     88.41% |     88.83% |             14 |                     14 |
| `typecheck.mts`                    |        90 |        76 |       14 |       0 |       0 |     84.44% |     84.44% |              7 |                      7 |
| `workflow.mts`                     |       264 |       220 |       39 |       1 |       4 |     83.71% |     85.00% |             27 |                     27 |
| `yaml.mts`                         |        74 |        66 |        8 |       0 |       0 |     89.19% |     89.19% |              5 |                      5 |
| `standards`                        |      1375 |      1011 |      343 |       4 |      17 |     73.82% |     74.74% |            203 |                    203 |
| `ast-walk.mjs`                     |        34 |        22 |       12 |       0 |       0 |     64.71% |     64.71% |             12 |                     12 |
| `cognitive-complexity.mjs`         |       383 |       298 |       83 |       0 |       2 |     77.81% |     78.22% |             54 |                     54 |
| `duplicate-shapes.mjs`             |       248 |       172 |       74 |       2 |       0 |     70.16% |     70.16% |             45 |                     45 |
| `eslint-env.mjs`                   |         1 |         1 |        0 |       0 |       0 |    100.00% |    100.00% |              0 |                      0 |
| `no-boolean-flag.mjs`              |       518 |       375 |      128 |       0 |      15 |     72.39% |     74.55% |             65 |                     65 |
| `regex-density.mjs`                |       191 |       143 |       46 |       2 |       0 |     75.92% |     75.92% |             27 |                     27 |
| **All**                            | **22525** | **19265** | **2881** | **187** | **186** | **86.38%** | **87.10%** |          **—** |                  **—** |

Survivors are audit follow-up, not a gate failure; triage by survivor cluster
rather than relying on the aggregate score alone.
