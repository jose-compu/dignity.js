# Contributing to dignity.js

Thank you for helping improve dignity.js. This guide covers the basics for first-time contributors.

## Good first issues

New to the repo? Start here:

**[good first issues on GitHub](https://github.com/jose-compu/dignity.js/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)**

These are scoped tasks (docs, tests, small examples) that do not require deep P2P expertise.

## Development setup

```bash
git clone https://github.com/jose-compu/dignity.js.git
cd dignity.js
npm ci
npm test
```

Node.js **18+** is required. The daily CI full matrix exercises Node 18, 20, and 22.

### CI and git hooks

After `npm ci`, the `prepare` script points git at `.githooks/` (skipped when `CI` is set or when this is not a git checkout, so consumers and CI installs are unaffected).

- **pre-push:** runs affected tests (`jest --changedSince=origin/main --coverage=false`, or `jest --onlyChanged` when `origin/main` is missing). Touching a **global** file runs the full suite (`npm test`). Bypass hooks with `git push --no-verify` when you must.
- **pre-commit (light):** reminds you when staged files include a global path; it does not run the full suite by itself.

**Pull requests and merges to `main`** run **affected** Jest tests on Node 22 (no coverage thresholds), plus `build` and `docs:check`, unless a global file changed or the push has no parent SHA — then the full suite runs with coverage. **merge_group** follows the same rules.

**Pushes to `main`** diff against the previous commit (`github.event.before`); affected tests by default, full suite when a global file changed.

**Daily full suite** (`schedule` at 03:00 UTC, or **workflow_dispatch**): Jest with coverage thresholds on Node 18/20/22, browser e2e, and the Node WebRTC contract matrix. Scheduled runs **skip expensive jobs** when `main` had no commits in the last 24 hours and no `v*` release tag on `main` points to a commit from that window (so the first daily run after a release still runs the full matrix); `ci-ok` still passes.

**npm publish** (tag `v*` via `publish.yml`): affected Jest since the previous release tag (`git describe --tags --abbrev=0 HEAD^`), without coverage, then `build`; full suite with coverage only when there is no previous tag or a global file changed since that tag. Tag/version, toolchain, Trusted Publishing, and `npm publish --provenance` checks are unchanged.

**Global paths** (force full tests in CI and in pre-push hooks): `package.json`, `package-lock.json`, `.nvmrc`, `jest.config*`, Babel/TypeScript config, `.github/workflows/**`, `tests/fixtures/**`, `tests/helpers/**`, `docs/benchmarks/**`, `docs/openapi-like.json`, `docs/assets/playground-demos.js`, `scripts/ci-affected-decide.sh`, and `.githooks/**`.

Set **`ci-ok`** as the only required status check on GitHub (not individual matrix job names).

## Before you open a PR

1. **Branch** from `main` (e.g. `feat/my-change` or `release/0.10`).
2. **Run tests:** `npm test` (or `npm run test:unit` for faster iteration).
3. **Match style:** follow existing patterns in the file you edit; keep diffs focused.
4. **Docs:** if you change public API behavior, update `docs/openapi-like.json` and run `npm run docs:api-reference` when applicable.
5. **No drive-by refactors** — one concern per PR when possible.

### Optional test targets

| Command | When |
| --- | --- |
| `npm run test:peer-group` | PeerGroup / CQRS changes |
| `RUN_STRESS_TESTS=1 npm run test:stress-peer-group` | Gossip scale harness |
| `npm run benchmark:quick` | Benchmark script changes |
| `npm run docs:check` | Docs asset changes |

## Reporting bugs

Use the [bug report template](https://github.com/jose-compu/dignity.js/issues/new?template=bug_report.yml). Include reproduction steps, Node/browser version, and expected vs actual behavior.

## Feature requests

Use the [feature request template](https://github.com/jose-compu/dignity.js/issues/new?template=feature_request.yml). Describe the use case and how it fits the dignity.js scalable data layer and replicated object model.

## Code of conduct

Be respectful in issues and PRs. Maintainers may close contributions that are hostile, spam, or unrelated to the project goals.

## License

By contributing, you agree that your contributions will be licensed under the [Apache 2.0 License](LICENSE).
