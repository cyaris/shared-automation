# shared-automation

Shared GitHub Actions workflows and automation used across cyaris repositories.

This repository is the neutral home for reusable workflow implementations that should not live in an application or
library repository. Downstream repositories should keep thin local wrapper workflows that define when the workflow runs,
then call the reusable implementation here with `uses: cyaris/shared-automation/.github/workflows/<workflow>.yml@main`.

The reusable workflow implementations guard manual `workflow_dispatch` runs. By default, they only allow the
`cyaris` GitHub actor to run manually dispatched workflows; another actor will fail immediately before any checkout,
release, upload, or deployment work happens. The guard checks the actor who started the run and the actor who
re-ran it, so a re-run by anyone else is rejected too. Rollup additionally accepts `github-actions[bot]` so the repository's
scheduled upstream-watch workflow can dispatch a rebuild when a tracked dependency changes, but only after verifying
through the GitHub API that the supplied run reference is an authorized `upstream-watch.yml` run in the same
repository that was active when GitHub created the Rollup run; this is time-bounded authorization of that run reference,
not cryptographic proof that the referenced run issued the dispatch.

Reusable workflow and composite-action contracts use structured inputs such as booleans, paths, refs, file lists, and
validated spec lines. They avoid caller-provided shell command strings unless a documented repository need cannot be
expressed through fixed package scripts or structured configuration.

## Node Tooling

The root `package.json` covers the Node scripts under `.github/scripts/` that back `.github/workflows/auto-release.yml`
and the Vite public environment parsing shared by `.github/workflows/ci.yml` and `.github/actions/rollup-upload`.

- `npm run format` applies Prettier
- `npm run format:check` checks Prettier formatting
- `npm run lint` applies ESLint
- `npm test` runs the `node --test` suites

`.prettierrc.cjs` and `eslint.config.mjs` define the formatting and lint rules those scripts apply, and
`.github/workflows/ci-self.yml` runs the format check, lint, and tests when the package changes.

## Renovate

The shared preset in `default.json` prepares Renovate dependency automation. Participating repositories keep small local
`renovate.json` files that extend `github>cyaris/shared-automation`, so the preset centralizes common grouping,
scheduling, labels, and ignored generated paths while allowing repository-local overrides.

The shared preset covers:

- npm dependency and lockfile updates
- GitHub Actions and reusable workflow references
- lockfile maintenance before 6am on Mondays in `America/Chicago`
- grouped minor and patch npm updates for production and development dependencies
- grouped GitHub Actions updates, including `cyaris/shared-automation` workflow references
- generated and vendored path exclusions
  - `node_modules`
  - `_site`
  - `.svelte-kit`
  - `dist`
  - `build`
- the `actionlint` and `zizmor` versions pinned in `.github/workflows/workflow-validation.yml`, tracked through custom
  regex managers because shell commands install those tools instead of a package manifest

Third-party GitHub Actions should use hash pins with readable major-version comments, then rely on Renovate for future
updates. First-party reusable workflow callers keep `cyaris/shared-automation` refs on `main` so each run uses the latest
shared workflow implementation. Repository-specific action families, such as GitHub Pages actions in `cyaris.github.io`,
may stay on their own supported major versions when they do not overlap with shared workflow implementation actions.

Renovate automerge is not enabled. Dependency updates should arrive as reviewable pull requests unless a repository
adds an explicit local automerge policy later.

Remote setup is still required before Renovate runs. Install the Renovate GitHub App for each participating repository,
and grant the app access to `cyaris/shared-automation` so it can resolve the shared preset. For private repositories,
grant the app read access to both the target repository and this preset repository.

## Branch Model

Use `main` for stable reusable workflow definitions and `dev` for proposed changes. Dependent repositories should call
`@main` so they use the latest stable shared workflow commit at run time. If a downstream caller is published before a
required workflow reaches `main`, leave that caller on `@main`, disclose that it will fail temporarily, and promote the
upstream implementation normally; do not hide the dependency with an `@dev` or commit-SHA reference.

Future stable references should use this model:

- `@v1` for backward-compatible workflow-contract changes after the major tag is approved
- immutable release tags such as `@v1.2.0` when a caller needs a fixed release point
- `@v2` only for breaking workflow-contract changes

The auto-release workflow manages release reconciliation for this repository and callers that inherit the shared release
policy. Release runs decide meaningful release milestones from the repository history and policy instead of relying on
commit-prefix parsing.

## Workflows

### `.github/workflows/aws-cdk-deploy.yml`

Reusable AWS CDK deployment workflow for Node-based infrastructure packages. It installs the caller's locked
dependencies, optionally synthesizes and tests the stack, authenticates to AWS, and runs `cdk deploy` with interactive
approval disabled. Caller wrappers own their triggers and should invoke deployment only from a production branch.

With `deploy-on-changes-to` set to the infrastructure directory, the workflow deploys only when that path differs from
the commit of the calling workflow's newest successful run on the same branch and event, or when no such run exists.
It does not compare the triggering push's own range: a newer push replaces a still-pending run in a concurrency group,
and a failed run leaves its stack undeployed, so either would hide a change from every later run. This relies on the
caller's run failing whenever deployment fails, which a publication job that depends on this one ensures. Runs of
other events are not counted, since a caller may skip deployment for them. The `deployed` output reports whether the
stack deployed. A caller that also publishes application artifacts should make that publication
depend on this workflow job so code cannot reach production before infrastructure it requires.

The workflow accepts these inputs:

- `allowed-dispatch-actor`, defaulting to `cyaris`
- required `aws-region`
- optional `aws-role-to-assume` for OIDC authentication
- optional `deploy-on-changes-to`, which deploys only when that path changed as described above; empty always deploys
- optional `deploy-parameters`, one nonempty CloudFormation `Name=value` per line, passed only to `cdk deploy`
- `install-root-dependencies`, defaulting to `false`, which also runs `npm ci` at the caller's repository root for a
  stack that bundles code from outside its package
- optional `local-dependency-repositories`, newline-separated `owner/repo:path:ref` specs, each cloned beside the caller
  and installed and built before the caller's own install
- `node-version`, defaulting to `24`
- `run-synth` and `run-test`, both defaulting to `true`
- required `stack-name`
- `working-directory`, defaulting to `infra`

AWS OIDC is preferred. Every caller grants its reusable-workflow job `contents: read`, `actions: read`, and
`id-token: write`, because the shared jobs read the calling workflow's runs and request the ID token, and a called
workflow cannot request a permission its caller withholds. A
caller that passes `aws-role-to-assume` stores the deployment role ARN in a repository variable. When the role input is
empty, callers must forward `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`; `AWS_SESSION_TOKEN` is optional. Missing
credentials fail before checkout or deployment. The optional `CHECKOUT_TOKEN` secret reads private local dependency
repositories, and `github.token` is used without it.

The caller checks out under its repository name, so a relative `file:` dependency resolves beside it, as in shared CI.

This reusable workflow is not directly dispatchable from the GitHub Actions UI. A local caller may expose
`workflow_dispatch`; the shared workflow permits that deployment only for `allowed-dispatch-actor`.

### `.github/workflows/auto-create-dev-pr.yml`

Reusable workflow for opening a pull request from `dev` to the caller repository default branch after changes are pushed
to `dev`, when no such pull request already exists.

Typical caller wrapper (list `master` instead of `main` when that is the default branch):

```yaml
name: Auto-create dev pull request

on:
  push:
    branches:
      - dev
      - main
  workflow_dispatch:

permissions:
  contents: read
  pull-requests: write

jobs:
  auto-create-dev-pr:
    if: ${{ github.event_name != 'push' || github.ref_name != 'dev' || vars.DEV_PR_OPEN != 'true' }}
    uses: cyaris/shared-automation/.github/workflows/auto-create-dev-pr.yml@main
    secrets:
      CHECKOUT_TOKEN: ${{ secrets.CHECKOUT_TOKEN }}
      RELEASE_TOKEN: ${{ secrets.RELEASE_TOKEN }}
```

The workflow records whether a dev pull request is open in the caller's `DEV_PR_OPEN` repository variable, and the
caller's job-level `if` skips `dev` pushes while it is `true`. A skipped job never starts a runner, so only the first
`dev` push after a merge runs the workflow. Each run sets the variable from the current state:

- `true` after finding or creating an open pull request from `dev`
- `false` when `dev` has no commits ahead of the base branch

The production-branch push trigger resets the variable after the pull request merges, and creates a new pull request
right away if `dev` already has newer commits. If a dev pull request is closed without merging, `DEV_PR_OPEN` stays
`true` until the next production-branch push or a manual dispatch of the caller, which always runs the workflow.

Each run uses only GitHub API calls with no checkout, and checks for an open pull request before comparing branches. The
reusable job serializes runs with a repository/branch-specific concurrency group, so overlapping pushes queue before the
pull request existence check and creation step run.

Important inputs:

- `default-branch`, defaulting to the caller repository default branch
- `dev-branch`, defaulting to `dev`
- `title` and `body` for caller-specific pull request text
- `allowed-dispatch-actor`, defaulting to `cyaris`

Secrets:

- `CHECKOUT_TOKEN` for writing the `DEV_PR_OPEN` repository variable. The workflow falls back to `RELEASE_TOKEN`, and
  fails with an explicit error when neither token is passed and the variable needs to change.
- `RELEASE_TOKEN` (optional) for trusted user or agent-authored pull requests. When callers pass this secret, the
  workflow uses it for `gh pr create`.

### `.github/workflows/auto-create-dev-pr-self.yml`

Local workflow for this repository. It runs on pushes to `dev` and `main` and on manual dispatch, skips `dev` pushes
while `DEV_PR_OPEN` is `true`, then delegates pull request creation to `.github/workflows/auto-create-dev-pr.yml`.

### `.github/workflows/auto-release-self.yml`

Local workflow for this repository. It runs from manual dispatch only, then delegates release reconciliation to
`.github/workflows/auto-release.yml`.

### `.github/workflows/auto-release.yml`

Reusable release-reconciliation workflow for `workflow_call` consumers. It gathers the caller repository's commit
history through a selected commit, combines the shared release policy in this repository with optional caller policy
overrides, asks the configured OpenAI model which existing releases need updates and which missing release milestones
need creation, and can apply those changes when explicitly enabled.

The context-gathering, planning, and apply logic live in `.github/scripts/gather-release-context.js`,
`plan-release-reconciliation.js`, and `apply-release-reconciliation.js`. The `node --test` suites run through
`.github/workflows/ci-self.yml` and cover each script.

Typical caller wrapper:

```yaml
jobs:
  auto-release:
    uses: cyaris/shared-automation/.github/workflows/auto-release.yml@main
    permissions:
      contents: write
    with:
      publish: false
      update-existing: true
    secrets:
      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
      RELEASE_TOKEN: ${{ secrets.RELEASE_TOKEN }}
      CHECKOUT_TOKEN: ${{ secrets.CHECKOUT_TOKEN }}
```

Important inputs:

- `release-sha`, defaulting to the default branch tip, and `policy-path`
- `openai-model`, defaulting to `gpt-5-mini`
- `dry-run` for decision reporting without applying release changes, defaulting to `false`
- `publish` for creating and updating releases instead of only reporting the plan, defaulting to `false`
- `update-existing` for allowing edits to existing release titles and notes, defaulting to `true`
- `shared-automation-repository` and `shared-automation-ref` for the shared release policy checkout
- `allowed-dispatch-actor`, defaulting to `cyaris`

The workflow always reconciles against the caller repository's GitHub-reported default branch, with no override input;
GitHub Actions retains report-only review artifacts for 30 days.

The local `.github/workflows/auto-release-self.yml` wrapper uses the reusable defaults, so manual runs in this
repository are report-only unless `publish` is explicitly enabled.

Required secret:

- `OPENAI_API_KEY` for release reconciliation; missing secrets and failed OpenAI API requests fail the workflow

Optional secrets:

- `RELEASE_TOKEN` for release and tag creation
- `CHECKOUT_TOKEN` for reading private repositories used by the workflow

Every successful planning run writes a Markdown summary to the Actions run summary and uploads an artifact named
`release-review-<repo>-<sha>` containing:

- `release-review-summary.md`
- `release-plan.json`
- `release-context.json`
- `existing-releases.raw.json`
- `commits.tsv`
- `files.txt`

For multi-repository historical reviews:

1. keep `publish: false`
2. download each repository's artifact
3. compare the proposed create/update/skip actions
4. update the release policy or rerun with different inputs

GitHub Actions cannot edit propositions inside the running planning step, so publish in a later explicit run after
approving the plan.

### `.github/workflows/ci-self.yml`

Local workflow for this repository's own `.github/scripts` package. It runs through manual dispatch or on pushes to
`main` that touch:

- `.github/scripts/**`
- `.github/workflows/ci-self.yml`
- `.github/workflows/ci.yml`
- `.gitignore`
- `.prettierrc.cjs`
- `eslint.config.mjs`
- `package.json`
- `package-lock.json`

The workflow delegates to `.github/workflows/ci.yml` with formatting, linting, and `npm test` enabled. It disables
`run-check` and `run-build` because this repository has no type-check or build step. The reusable workflow accepts a UI
dispatch only from `allowed-dispatch-actor` (default `cyaris`) and rejects any other actor before running checks.

### `.github/workflows/ci.yml`

Reusable Node package validation workflow. It checks out the caller repository, optionally checks out and builds local
`file:` dependency repositories, and runs `npm ci`. It then runs these fixed scripts unless the matching `run-*` flag
disables the step:

- `npm run format:check`
- `npm run lint`
- `npm run check`
- `npm test`
- `npm run build`

`run-test` defaults to `false` because not every caller declares a `test` script.

`run-browser-test`, also defaulting to `false`, runs `npm run test:browser` in separate jobs. The caller declares
`@playwright/test` as a development dependency and commits its `package-lock.json`. The planner reads the exact locked
release version and pins the corresponding Playwright Ubuntu 24.04 (`noble`) image by digest. The image supplies the
browser system libraries and these browsers:

- Chromium
- Firefox
- WebKit

The workflow installs additional browsers named in `playwright-browsers`. The caller's `test:browser` script builds
and serves whatever it tests, typically through its Playwright `webServer`.

`browser-test-shards`, from `1` to `10` and defaulting to `1`, splits the browser tests across that many parallel jobs.
With multiple shards, each job passes `--shard=<n>/<total>` to `npm run test:browser`, so the caller's script forwards
extra arguments to Playwright. The `node-package-ci` job runs the other checks directly on the runner. Each
`browser-test <n>/<total>` job pulls the image, checks out the caller, and installs and builds any local dependencies
before running its share of the tests. The caller's job succeeds only when every job succeeds.

When `npm run test:browser` fails, the job uploads the caller's `playwright-report` and `test-results` folders as a
`browser-test-results` artifact, kept for 7 days, so traces and test attachments from the failing run can be
downloaded from its summary page. With more than one shard, each failing shard uploads its own
`browser-test-results-<n>-of-<total>` artifact.

Typical caller wrapper:

```yaml
name: CI

on:
  push:
    branches:
      - main
  workflow_dispatch:

jobs:
  node-package-ci:
    uses: cyaris/shared-automation/.github/workflows/ci.yml@main
    with:
      local-dependency-repositories: |
        cyaris/svelte-lib:svelte-lib:main
    secrets:
      CHECKOUT_TOKEN: ${{ secrets.CHECKOUT_TOKEN }}
      RELEASE_TOKEN: ${{ secrets.RELEASE_TOKEN }}
```

Important inputs:

- `working-directory` and `node-version`
- standard-script flags; set one to `false` to skip its npm script
  - `run-format`
  - `run-lint`
  - `run-check`
  - `run-build`
- `run-test` to run `npm test`, defaulting to `false`
- `run-browser-test` to run `npm run test:browser` in the matching Playwright image, defaulting to `false`
- `playwright-browsers`, defaulting to `chromium`, naming space-separated browsers for browser tests
- `browser-test-shards`, from `1` to `10` and defaulting to `1`, splitting `run-browser-test` across parallel jobs
- optional `local-dependency-repositories` entries as `owner/repo:path:ref`
- optional `vite-public-environment` entries as `VITE_NAME=value`; values reach only `npm run build` and must be public
- `shared-automation-repository` and `shared-automation-ref`, defaulting to `cyaris/shared-automation` on `main`, naming
  the source of the Vite public environment parser
- `allowed-dispatch-actor`, defaulting to `cyaris`
- `timeout-minutes`, defaulting to `30`, after which GitHub cancels the job rather than letting a hung step hold the
  runner for its six-hour limit

When a caller supplies `local-dependency-repositories`, the workflow installs and builds those repositories before it
runs `npm ci`. This sequence keeps local `file:` dependencies usable even when Git ignores generated `dist/` output.

Optional secret:

- `CHECKOUT_TOKEN` for reading private dependency repositories, and for reading a private
  `shared-automation-repository` when the caller also sets `vite-public-environment`

`RELEASE_TOKEN` is the fallback for both. A private parser repository that neither token can read fails the shared
automation checkout before the build step runs.

### `.github/workflows/python-ci.yml`

Reusable Python project validation workflow. It checks out the caller repository, installs the project with its `dev`
extra, and runs these fixed checks unless the matching `run-*` input disables the step:

- `python -m black --check .`
- `python -m isort --check-only .`
- `python -m pytest`

Typical caller wrapper:

```yaml
name: Backend CI

on:
  push:
    branches:
      - main
    paths:
      - "backend/**"
      - ".github/workflows/backend-ci.yml"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  python-ci:
    uses: cyaris/shared-automation/.github/workflows/python-ci.yml@main
    with:
      working-directory: backend
```

Important inputs:

- `working-directory` and `python-version`
- fixed-check flags
  - `run-black`
  - `run-isort`
  - `run-pytest`
- `pre-test-python-script` for an optional checked-in Python data-preparation entry point
- `data-cache-path` and `data-cache-key`, which must be supplied together when prepared test data should persist across runs
- `allowed-dispatch-actor`, defaulting to `cyaris`

The optional preparation script and cache path must stay within `working-directory`. The workflow restores the data
cache before invoking the script, so the caller's script remains responsible for downloading only missing or stale
inputs and validating the resulting dataset.

### `.github/workflows/rollup.yml`

Reusable Rollup workflow for Svelte apps that need both shared CI validation and embedded bundle uploads. It resolves
standard `svelte-lib` refs and local dependency refs to exact commit SHAs at run time, runs the shared CI workflow first,
then runs the shared rollup upload action. Caller wrappers should run on manual dispatch and production-branch pushes,
not on `dev` pushes. As a migration safeguard, the reusable workflow skips the upload job when a legacy caller invokes
it from a `dev` push. Each caller still owns:

- manual input declarations
- S3 destinations
- bundle lists
- extra dependency refs
- caller repository variables

`deployment-enabled` defaults to `true`. A caller whose deployment target is not ready can set it to `false`; shared CI
still runs, while only the upload job is skipped.

The run's branch determines what each upload-capable run uploads and invalidates:

- Production-branch pushes and dispatches upload unprefixed `bundle.*` objects, while manual or trusted upstream-watch
  dispatches on `dev` upload staged `dev_bundle.*` objects.
- `production-files` maps repository-root files to explicit S3 keys, and those files upload only from `main` or
  `master`.
- CloudFront invalidation runs on every branch, so a `dev` run also invalidates the configured paths.

A caller that configures CloudFront invalidation must pass both the distribution ID and at least one invalidation path;
the workflow fails before upload when either half is missing.

After each configured bundle or production-file upload, the workflow reads the object back from S3 and verifies both
its declared `Content-Type` and a SHA-256 digest against the local source. Dry runs print upload operations without
performing this remote verification.

Callers can pass public browser configuration to the Rollup build through `vite-public-environment`, using one
`VITE_NAME=value` entry per line. Only Vite's intentionally public `VITE_*` values belong in this input; callers must
never pass secrets. `.github/scripts/parse-vite-environment.js` validates every entry before building and fails on an
entry that:

- omits `=`
- names a key outside `VITE_[A-Z0-9_]+`
- carries an empty value
- repeats a key an earlier entry already set

Only the first `=` separates the key from the value, so a value may itself contain `=` and spaces. Blank lines are
skipped, so an unset input builds normally. These values reach both shared CI's `npm run build` step and the Rollup
build; other shared CI steps do not receive them. Shared CI sparse-checks out `shared-automation-repository` at
`shared-automation-ref` into the reserved `.shared-automation-parser` directory to reach the parser, and only when a
caller supplies this input alongside `run-build`. A `local-dependency-repositories` entry may not claim that directory.

This reusable workflow is not directly dispatchable from the GitHub Actions UI; manually run the caller repository's
local wrapper workflow instead. Human dispatches remain restricted to `allowed-dispatch-actor`; Rollup also accepts
`github-actions[bot]` for repository-controlled dispatches from upstream-watch; Rollup verifies them by looking up
`source-run-id` through the GitHub API rather than trusting the actor name alone.

Important inputs:

- CI inputs
  - `working-directory`
  - `node-version`
  - `run-format`
  - `run-lint`
  - `run-check`
  - `run-build`
  - `run-test`, defaulting to `false`
  - `run-browser-test`, defaulting to `false`
  - `playwright-browsers`, defaulting to `chromium`, passed to shared CI to identify any additional browsers to install
  - `browser-test-shards`, defaulting to `1`, passed to the CI job
  - `ci-timeout-minutes`, defaulting to `30`, passed to the CI job's `timeout-minutes`
- Deployment gate: `deployment-enabled`, which skips only upload after CI
- Upload inputs
  - `dist-directory`
  - `bundle-files`
  - `production-files`
  - `cloudfront-distribution-id`
  - `cloudfront-invalidation-paths`
  - `s3-bucket`
  - `s3-prefix`
  - `aws-region`
  - `aws-role-to-assume`
  - `manual-dry-run`
  - `sync-dist-extras`
  - `cache-control`
  - `cache-control-overrides`
  - `metadata-refresh-files`
  - `svelte-lib-repository`
  - `vite-public-environment`
- `shared-automation-repository` and `shared-automation-ref`, defaulting to `cyaris/shared-automation` on `main`, which
  Rollup forwards to shared CI as the source of the Vite public environment parser
- Shared dependency input: `local-dependency-repositories` for dependencies used by both CI and upload
- `allowed-dispatch-actor`, defaulting to `cyaris`
- `source-run-id`, which upstream-watch's dispatch call populates automatically; not intended for manual use

Every uploaded object receives `cache-control` unless a `cache-control-overrides` line names it. Each line is
`name:cache-control`, where `name` is a `bundle-files` path, which covers its `dev_` upload too, or a
`production-files` S3 key. An override that matches no listed file fails the upload. Overrides do not apply to
`sync-dist-extras` or `metadata-refresh-files`.

The `github-actions[bot]` dispatch exception only applies when `source-run-id` resolves, through the GitHub API, to an
authorized `upstream-watch.yml` run in the same repository and the Rollup run's creation time falls within the source
run's lifetime. `source-run-id` is caller-supplied input, so this is time-bounded authorization of a legitimate run
reference, not cryptographic proof that the referenced run issued the dispatch; checking the creation time only limits
how long a valid run ID stays usable, even when upstream-watch finishes before Rollup gets a runner.

Automated dispatch requires:

- The upstream-watch caller's job permissions:
  - `actions: write`, for the `gh workflow run` dispatch call
  - `contents: read`
- The Rollup caller's job permissions:
  - `actions: read`, so `resolve-inputs` can look up and verify `source-run-id`
  - `contents: read`
  - `id-token: write`, only when using `aws-role-to-assume` instead of static AWS credentials
- A caller `workflow_dispatch` input that declares and forwards `source-run-id`

Callers that only dispatch manually (`cyaris`) need none of those changes.

Rollup callers use production branch refs such as `main` for first-party local dependency specs. On a `dev` Rollup, the
workflow selects each dependency's `dev` branch instead; pinned commit SHAs and other explicitly configured refs remain
unchanged. The workflow resolves the selected refs once to exact commit SHAs before checkout. Dependencies listed in
`local-dependency-repositories` use `owner/repo:path:ref` entries, such as `cyaris/fireworks:fireworks:main`, and the
workflow passes them to both CI and upload with the same resolved SHA.

The composite upload implementation lives at `.github/actions/rollup-upload/action.yml`. AWS OIDC is the preferred
authentication path. Rollup caller repositories should store the role ARN in a repository variable such as
`AWS_ROLLUP_UPLOAD_ROLE_ARN`, pass it to `aws-role-to-assume`, and grant `actions: read` and `contents: read` on the job
that calls `.github/workflows/rollup.yml`; grant `id-token: write` only when using `aws-role-to-assume`. If
`aws-role-to-assume` is blank, the action falls back to static AWS access-key secrets. Dry runs validate that one of
those credential paths exists, because a dry run should prove the configured deployment credentials are available even
though it does not write S3 objects. An upload that actually runs needs `s3:GetObject` in addition to `s3:PutObject`,
because the action reads each uploaded bundle and production file back to verify it; a dry run performs neither write
nor read-back, and `deployment-enabled: false` skips the upload job entirely. Callers that set
`cloudfront-distribution-id` must also grant `cloudfront:CreateInvalidation` to that role or access key, because the
invalidation runs after every S3 upload has already succeeded.

Optional secrets:

- `CHECKOUT_TOKEN` for reading private dependency repositories
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` when `aws-role-to-assume` is omitted

Private dependency note: callers that install private repositories through local `file:` dependencies need a
checkout-capable token.

### `.github/workflows/upstream-watch.yml`

Reusable daily-cron watcher for repositories whose local `file:` dependencies can change without a new caller commit.
The workflow:

- resolves the same `svelte-lib` and `local-dependency-repositories` refs as `rollup.yml`
- compares each resolved ref with a repository variable that records the last-seen commit SHA
- dispatches the caller's `Rollup` workflow through `workflow_dispatch` when a dependency moves
- passes its run ID as `source-run-id` so Rollup can authorize the dispatch through the GitHub API

Each invocation watches one branch set and dispatches one matching Rollup branch. Caller workflows can invoke it once
for production refs and once for `dev`; a dev invocation enables `allow-nonproduction-refs`, watches upstream `dev`
commits, and dispatches the caller's `dev` Rollup. Each dependency must otherwise track `main`, `master`, or a pinned
commit SHA. The watcher compares branch commits and does not track pull requests individually.

Important inputs:

- `svelte-lib-repository`, defaulting to `cyaris/svelte-lib`
- `svelte-lib-ref`, defaulting to `main`
- `local-dependency-repositories` for additional dependencies to watch, in the same `owner/repo:path:ref` format used
  by `rollup.yml`; production watches can pass the Rollup value unchanged, while dev watches select the corresponding
  `dev` refs. Each checkout path is restricted to letters, digits, hyphens, and underscores since it becomes part of a
  repository variable name
- `allow-nonproduction-refs`, defaulting to `false` — set to `true` only for a documented, intentional need to watch
  `svelte-lib-ref` or a `local-dependency-repositories` entry on a ref other than `main`, `master`, or a pinned commit
  SHA
- `rollup-workflow-file`, the workflow file name in the caller repository to dispatch, defaulting to `rollup.yml`
- `dispatch-ref`, required, the `main`, `master`, or `dev` branch to dispatch that workflow on
- `allowed-dispatch-actor`, defaulting to `cyaris`

The workflow derives production tracking variables from the dependency's checkout path and scopes nonproduction
variables by dispatch branch:

- `svelte-lib` becomes `UPSTREAM_SVELTE_LIB_SHA`
- `fireworks` becomes `UPSTREAM_FIREWORKS_SHA`
- `svelte-lib` dispatched to `dev` becomes `UPSTREAM_DEV_SVELTE_LIB_SHA`
- `fireworks` dispatched to `dev` becomes `UPSTREAM_DEV_FIREWORKS_SHA`

The first run for a dependency seeds its variable without dispatching a rollup because no prior value exists. The
workflow updates the stored SHA as soon as the dispatch call succeeds, rather than waiting for the Rollup run to finish.
If Rollup later fails, its own run history records the failure; the next scheduled check does not retry it.

Required secret:

- `CHECKOUT_TOKEN` or `RELEASE_TOKEN`, used to read upstream commits and to read and write the caller repository's
  tracking variables. Unlike other reusable workflows, this one fails the run outright if neither secret is set, since
  it cannot do its job without one.

Private dependency note: `GITHUB_TOKEN` cannot write repository variables, so `CHECKOUT_TOKEN`/`RELEASE_TOKEN` must
carry enough scope for that in addition to reading the watched upstream repositories.

### `.github/workflows/workflow-validation.yml`

Reusable workflow validation for GitHub Actions and automation configuration. It runs on changes to workflow,
composite-action, release-policy, Renovate config, and automation documentation files in this repository.
Dependent repositories with meaningful local workflow logic can call it from a thin local wrapper.

Typical caller wrapper:

```yaml
name: Workflow validation

on:
  push:
    branches:
      - main
    paths:
      - ".github/release-policy.yml"
      - ".github/workflows/**"
      - "renovate.json"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  workflow-validation:
    uses: cyaris/shared-automation/.github/workflows/workflow-validation.yml@main
```

Validation includes:

- GitHub Actions syntax and expression checks with `actionlint`
- JSON parsing for configured release and Renovate files
- GitHub Actions security analysis with `zizmor`

The shared `zizmor` run requires hash pins for third-party GitHub Actions but allows `cyaris/shared-automation` reusable
workflow callers to use normal branch or tag refs while maintainers prepare the stable major-tag model.

Important inputs:

- `json-files`, defaulting to `renovate.json`
- `allowed-dispatch-actor`, defaulting to `cyaris`

Pure declarative-caller repositories do not need a local wrapper by default. Add one when a repository owns workflow
behavior that should be validated before merge:

- concurrency behavior, dispatch inputs, or secret wiring
- local shell logic
- local permissions, including deployment permissions
- Pages deployment steps
- rollup resolver behavior
