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
- The GitHub repository must be bound to the SonarCloud project before the
  first OIDC run. The operator check reads the binding API
  (`/dop-translation/project-bindings?projectId=<uuid>`) expecting a binding
  whose `slug` is `markstanden/defined`; an empty binding is bound first. This
  step reads `~/.config/secrets/sonarqube` and was not run in the planning
  session.
- Rollback: keep the `SONAR_TOKEN` secret until the first OIDC run on `main` is
  green; reverting the workflow commit restores the token path. Delete the
  secret after the green OIDC proof. The tested action pins are the lake's
  tested pins; Dependabot bumps them for this workflow.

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
