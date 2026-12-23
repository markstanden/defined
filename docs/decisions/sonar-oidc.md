---
Area: decisions
Keywords: defined, sonar, sonarcloud, oidc, github actions, quality gate, workflow
Summary: The defined test workflow authenticates to SonarQube Cloud with GitHub OIDC via sonarqube-auth-action (id-token write, export-env false), waits for the quality gate, and stores no SONAR_TOKEN secret.
---

# Decision — OIDC SonarQube Cloud scan

## Facts

- `.github/workflows/defined--test.yml` grants the test job `id-token: write`
  and passes `export-env: false` to
  `SonarSource/sonarqube-auth-action@b372e2c2930aadfcc4f4399446da1e12772709ad`
  (v1.2.0). The scan step
  (`SonarSource/sonarqube-scan-action@ba9859eae8dd6bd29e412f25ddbbef3d032000f4`,
  v8) receives `SONAR_TOKEN: ${{ steps.auth.outputs.sonar-token }}` and
  `GITHUB_TOKEN` as step env, with `-Dsonar.organization` and
  `-Dsonar.projectKey` from the auth step and `sonar.qualitygate.wait=true`.
- No `SONAR_TOKEN` secret is read by the workflow. The project key is
  `markstanden_defined` (`sonar-project.properties`), the repository is public,
  and the prior token-based integration is replaced.
- Behaviour change: `sonar.qualitygate.wait=true` makes "Defined Tests" fail
  when the SonarQube quality gate is red (previously the scan only reported).
- Before the first OIDC run, the operator must: (a) bind the GitHub repository
  to the SonarCloud project (check `/dop-translation/project-bindings?projectId=<uuid>`
  expecting slug `markstanden/defined`, using `~/.config/secrets/sonarqube`; not
  run in the planning session); (b) disable Automatic Analysis via
  `POST https://sonarcloud.io/api/autoscan/activation` with
  `projectKey=markstanden_defined&enable=false`, otherwise CI analysis fails
  with "running CI analysis while Automatic Analysis is enabled"; and (c)
  confirm the project's main branch is `main` (not `master`), or
  `sonar.qualitygate.wait=true` fails on a non-main branch. Fork pull requests
  skip both Sonar steps because they receive no `id-token: write`; only
  same-repository PRs and main pushes scan.
- Rollback: keep the `SONAR_TOKEN` secret until the first OIDC run on `main` is
  green; reverting the workflow commit restores the token path. Delete the
  secret after the green OIDC proof. The action pins are the lake's tested pins
  (`auth` v1.2.0, `scan` v8.2.2); Dependabot bumps them for this workflow.

## Inferred

- A missing project binding fails the auth step with
  `SonarQube Cloud rejected the GitHub OIDC token: Repository not bound to a
  SonarCloud project`, so the first PR run is the OIDC proof once bound.

## Tested

- Workflow syntax/audits: `actionlint`, `zizmor .` and the gate `workflow`
  step run on both workflows; `sonar-project.properties` and the README
  description match the workflow wiring. The live OIDC scan awaits a pushed
  branch/PR and the operator binding check.

## Open questions

- None.
