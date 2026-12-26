# AGENTS.md

Instructions for coding agents (OpenAI Codex and others) working in this
repository. Public text only: keep credentials, host names, addresses, local
paths and personal notes out of this file. The longer guide is
[`docs/codex.md`](docs/codex.md); the product is described in
[`docs/end-to-end.md`](docs/end-to-end.md).

## Layout

- `console/api/`: Console API (Node, ES modules). Tier policy `src/policy.js`,
  route to action map `src/actions.js`, Player allowlist `src/playerScope.js`,
  host-detail scrubbing engine `src/hostScrub.js` (used by the Discord adapter),
  Discord adapter `src/integrations/discord/`, audit log `src/audit.js`. Tests in
  `test/`.
- `console/web/`: React and TypeScript app (Vite, Vitest).
- `runtime/scripts/`: the `dune` CLI and its shell and Python scripts.
- `tests/`: shell, Python and Node tests for scripts and the installer.
- `docs/`: documentation. `docs/README.md` is the index.

## Checks (what CI runs)

- Web, in `console/web`: `npm ci`, `npm test`, `npm run check:i18n`,
  `npm run build`.
- Translation catalog, from the root:
  `node console/api/scripts/export-translation-catalog.mjs --check`. Regenerate
  it with the same script; never edit it by hand.
- API, in `console/api` (Node 22, needs PostgreSQL):
  `node --experimental-test-module-mocks --test --test-concurrency=1 test/*.test.js`.
- Scripts: the `tests/*.sh` files named in `.github/workflows/ci.yml`, and
  `bash -n` on any shell file you change.

Run tests only against a disposable database and install, never a live server.

## Rules

- One concern per pull request. Link the issue. Open it as a draft.
- Tests first: write the test that fails for the right reason, then the fix.
- Never run `dune self-update` or restart the Console on a production host.
- Never print or commit secrets: `.env`, anything under `runtime/secrets/`,
  tokens, passwords, recovery codes, webhook URLs.
- Tier gates fail closed. A new route needs an action in `actions.js`. Do not
  widen a tier, the Player allowlist or an API key scope to pass a test, and never
  grant a crown-jewel action below Owner.
- What a Discord actor below Owner can read must not carry host addresses,
  directories or contact addresses (use the scrubbers in
  `src/integrations/discord/infraView.js`), and the sign-in and setup state keep the
  install directory and bound host to the Owner (`publicConfigForTier` in
  `src/config.js`). If you change `src/hostScrub.js`, update the pinned hash in
  `test/hostScrubIdentity.test.js` in the same change.
- Visible web text must be a literal string so the translation extractor sees it.
- Pull request bodies, issues, commits and docs carry no host names, local paths,
  addresses, personal ids or secrets.
- Do not skip hooks, delete a failing test or edit CI to make a change pass.
