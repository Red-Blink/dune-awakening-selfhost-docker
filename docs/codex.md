# Working With OpenAI Codex on This Repository

**Status:** Current | **Last Updated:** December 2026

A guide for a maintainer who uses [OpenAI Codex](https://openai.com/codex/) (the
CLI, the IDE extension or the cloud agent) to read, change and review this
repository. It covers how to point Codex at the repo, where things are, how to
run the same checks CI runs, the rules for safe changes, how to review a pull
request with Codex, and a set of prompts that work well here.

It is guidance for a human steering an agent. It does not change how the product
behaves. For the product itself, start with the
[end-to-end guide](end-to-end.md) and the [operator guide](operator-guide.md).

## 1. Point Codex at the repo

Codex reads an `AGENTS.md` file at the repository root before it starts work and
treats it as standing instructions. The [example instructions](maintainer-instructions.example.md) cover
the layout, test commands and safety rules. Keep your checkout’s existing
instructions. If you have none, adapt the example locally and exclude
`/AGENTS.md` in `.git/info/exclude` before creating it.

- Keep it short. Codex loads it into every session, so every line costs context.
  Prefer a pointer to this page over a copy of it.
- Put only things that are true for any contributor. Do not put credentials,
  host names, addresses, local paths, personal notes or the private rules of any
  individual workflow in it. It is public text in a public repository.
- If a rule can be checked by a test or by CI, put the check there and have
  `AGENTS.md` name it.
- A nested `AGENTS.md` inside a directory applies to that directory only. Add one
  only when a directory has conventions that differ from the root.

A typical session:

```bash
cd <your checkout>
git switch -c <topic-branch> origin/<base-branch>   # never work on main
codex                                         # Codex picks up AGENTS.md from the root
```

Tell Codex which issue the work belongs to and which one concern it may change
(section 4). A prompt that names the files and the test to run produces much
better results than "fix the bug".

## 2. Project layout

| Path | What lives there |
|---|---|
| `console/api/` | The Console API (Node, ES modules). `src/server.js` is the HTTP server and the route table; `src/policy.js` the tier policies; `src/actions.js` the route to action map; `src/playerScope.js` the Player route allowlist; `src/hostScrub.js` the host-detail scrubbing engine (used by the Discord adapter), `src/config.js` (`publicConfigForTier`) what the sign-in and setup state say about the host, and `src/errorDisclosure.js` the generic error text for Moderator and Player; `src/integrations/discord/` the Discord adapter, its policy, command catalog and OAuth; `src/auth/` the second factor and the signed-out pages; `src/audit.js` the audit log. |
| `console/api/test/` | The API test suite (`node:test`), around 365 files. Files named `*.integration.test.js` start a real Console process. |
| `console/api/data/` | Reviewed translation phrases and the generated public source catalog. Do not edit the generated catalog by hand. |
| `console/web/` | The React and TypeScript web app (Vite, Vitest). `src/features/` per page, `src/components/` shared parts, `src/lib/` helpers. |
| `runtime/scripts/` | The `dune` CLI and the shell and Python scripts behind it (start, stop, backups, `self-update.sh`, `console.sh`, readiness). |
| `runtime/` (other) | Runtime assets, metrics stack, the encrypted front door, the public probe. |
| `orchestrator/` | The SteamCMD orchestrator image. |
| `docker-compose*.yml` | The Compose files for the stack and the optional services. |
| `tests/` | Shell, Python and Node tests for scripts, the installer, backups, readiness and the release gate. |
| `docs/` | Documentation. `docs/README.md` is the index and states the status conventions. |
| `.github/workflows/` | CI: `ci.yml` and the translation contribution workflow. |

Docs worth reading before a large change:
[system overview](architecture/SYSTEM-OVERVIEW.md),
[Console IAM](console-iam.md), [API reference](console/API-REFERENCE.md) and the
[sign-in upgrade guide](console/authentication-upgrade-guide.md).

## 3. Run the test suites

CI is the authority. These are the commands `.github/workflows/ci.yml` runs, so
run them the same way. The API suite needs PostgreSQL (CI starts a service
container); use a disposable database, never a live one.

Web, from `console/web` (Node 20 or newer):

```bash
npm ci
npm test                    # vitest
npm run check:i18n          # reviewed interface translation coverage
npm run check:preview-seo
npm run build               # tsc -b and vite build
```

From the repository root, the public translation catalog check:

```bash
node console/api/scripts/export-translation-catalog.mjs --check
```

If it fails, regenerate with the same script without `--check`; do not hand-edit
the catalog.

API, from `console/api` (Node 22):

```bash
npm ci
node --experimental-test-module-mocks --test --test-concurrency=1 test/*.test.js
```

Run one file while you iterate:

```bash
node --experimental-test-module-mocks --test test/discordRouteTierPolicy.test.js
```

Runtime scripts, from the repository root (the exact list is in `ci.yml`):

```bash
bash tests/metrics-stack-unit.sh
bash tests/ready-configured-ports-test.sh
bash tests/release-gate-test.sh
python3 tests/test_self_update_identity.py
```

`bash -n <script>` for a syntax check and `shellcheck` are cheap first checks for
any shell change. CI also runs gitleaks and trivy (`tests/security-pr-checks.sh`),
`npm audit --audit-level=high` on `console/api`, and builds the Console image; do
not add a secret to a test fixture to make something pass.

When the tier action lists in `console/web/src/test/tierActions.json` fail their
check (`tierActionsFixture.test.js` in the API suite), regenerate them with
`node console/api/scripts/export-tier-actions.mjs` (add `--check` to only compare);
they are derived from `policy.js`, not typed by hand.

Run tests on a machine where running them is safe. Never point the integration
tests, or any script from `runtime/scripts/`, at a live production stack.

## 4. Safe-change rules

Give these to Codex in `AGENTS.md` and hold it to them:

1. **Never run a self-update on a production host.** `dune self-update`,
   `install`, `install-qa` and `dune console restart` replace running code and end
   every session. Use a disposable test install, take a backup first, and let a
   person decide when production changes.
2. **Never print secrets.** Do not echo `.env`, anything under `runtime/secrets/`,
   tokens, passwords, recovery codes, client secrets or webhook URLs into a
   terminal, a log, a commit, a pull request or a prompt. Ask Codex to name a file
   and a variable, not to show the value.
3. **One concern per pull request.** A fix, or a doc, or a refactor, not several.
   Link the tracking issue. Say in the body what was and was not checked.
4. **Tests first.** For a bug, write the test that fails for the right reason,
   commit it, then fix. A test that passes without the change proves nothing. For
   a refusal path, test the refusal and that no state changed.
5. **Fail closed.** A new route needs an action in `console/api/src/actions.js`
   and a tier decision; a missing mapping must deny. Do not widen a tier, a Player
   allowlist entry or an API key scope to make a test pass.
6. **No host details in output or in public text.** What a Discord actor below
   Owner can read must pass through the scrubber (section 5), and the Console's
   sign-in and setup state must keep the install directory and bound host to the
   Owner. Pull request bodies,
   issues, commits, docs and test names carry no host names, local paths, personal
   addresses, 17-digit ids, tokens or private data.
7. **Do not weaken a gate.** Do not skip hooks, delete a failing test, edit CI to
   pass, or loosen a limit. Fix the cause through a reviewed change.
8. **Keep upgrades safe.** A change to scripts, the updater, compose files,
   stored formats or defaults needs an upgrade path written down and tried on a
   disposable install, with the release you are upgrading from.
9. **Drafts until ready.** Open pull requests as drafts. A person marks ready and
   merges.

## 5. Review a pull request with Codex

Give Codex the diff and the checklist, not your conclusion. Ask for findings with
file and line, and ask it to say what it did not check. Treat "no findings" as a
hypothesis. Look at these every time.

**Tier gates in `policy.js` and its neighbours**

- `console/api/src/policy.js`: any change to `DEFAULT_POLICIES`, or to
  `CROWN_JEWEL_DENY_ACTIONS`. A crown-jewel action must stay unreachable for Admin,
  Moderator, Player and API keys. `isCrownJewelAction` also feeds the key rules.
- `console/api/src/actions.js`: every new route has an action; a route with no
  action must be refused.
- `console/api/src/playerScope.js`: the Player allowlist is deny by default; a new
  entry needs a reason and the exact-list assertions in
  `playerRouteAllowlist.test.js` updated.
- `console/api/src/apiKeyScopes.js`: no key scope reaches an owner-only action.
- `console/api/src/integrations/discord/policy.js` and `commandCatalog.js`: the
  catalog's declared tier must equal what each route enforces
  (`discordRouteTierPolicy.test.js`).
- For each tier gate, ask: what does each tier see now, and is there a test per tier?
  The per-tier tests include `tierHardening.test.js` (the default policies),
  `publicConfigForTier.test.js` and `authStateTierConfig.integration.test.js` (what
  the sign-in state says about the host), `tierErrorText.integration.test.js` (error
  text), and `discordHostScrubTiers.test.js`, `discordRawOutputTiers.test.js` and
  `discordAdapterTierScrub.test.js` (what each Discord tier sees).

**The scrubbing engine and its pinned hash**

`console/api/src/hostScrub.js` is one engine. In this build the Discord adapter uses
it (through `integrations/discord/infraView.js`); the Console's own response bodies
are not passed through it yet. What a Console caller below Owner may read about the
host is decided in `config.js` (`publicConfigForTier`: the install directory and
bound host go to the Owner only, and a Player gets no port numbers) and in
`errorDisclosure.js` (Moderator and Player get a generic sentence for database,
system and command errors). The engine is written to be shared with other stacks of
changes, so its contract is that the file stays **byte-identical** everywhere, and
`console/api/test/hostScrubIdentity.test.js` pins its SHA-256 so that a tree passes
only when it holds the pinned file. So:

- A change to `hostScrub.js` must update the pinned hash in the test in the same
  change (and in every other stack that carries the file), and the engine tests
  (`hostScrubEngine.test.js`, `hostScrub.test.js`) must cover the new case. Do not
  edit the file in only one place.
- The scrubbers are deny by default. Check that a new Discord adapter reply that
  carries command, log or map text goes through `scrubTextForTier`,
  `scrubValueForTier` or one of the `...ForTier` helpers in `infraView.js` (the
  Owner's reply is marked with `markOwnerActor`), that nothing is passed through
  because it "looks safe", and that a quantifier added to a pattern is bounded (the
  tests feed long pathological inputs).
- Only the Owner's own session, or an adapter reply marked for an Owner actor,
  receives raw host text where a scrubber applies. A missing session and an unknown
  tier get the lowest tier's view of the config. An API key gets the Admin view of
  the config.

**No host details in public text**

- Read the diff, the pull request body, commit messages and docs for host names,
  local paths, personal addresses and private ids. Test fixtures use documentation
  addresses and placeholder names.
- No secret values in tests, snapshots or logs.

**Also check**

- The test would fail without the change.
- Upgrade path and stored formats: is an old file or session still read?
- Audit rows: is a new refusal or setting change recorded, and does the row avoid
  secrets, tokens and the session id?
- Web text: visible strings are literal so the translation extractor sees them;
  `npm run check:i18n` and the catalog check pass.
- Docs: the page that describes the behaviour is updated, or named as checked.

## 6. Prompt cookbook

Replace the angle-bracket parts. Each prompt names the scope, the evidence and the
stop condition.

**1. Orient before changing anything**

> Read `AGENTS.md`, `docs/codex.md` and `docs/architecture/SYSTEM-OVERVIEW.md`.
> Then explain how a request from a signed-in Moderator reaches
> `<route>` in `console/api/src/server.js`: the session check, the policy check,
> the Player allowlist, and where error text is limited for that tier. List the
> files and functions in order. Do not change any file.

**2. A bug fix, tests first**

> Issue `<number>`: `<one-line symptom>`. First write a failing test in
> `console/api/test/<file>.test.js` that reproduces it and show me it failing for
> the stated reason. Stop and wait. After I confirm, make the smallest change in
> `<file>` that makes it pass, run the whole file, and list what you did not run.
> Change nothing outside this concern.

**3. Review a tier gate**

> Review the diff of `<branch>` against `origin/<base>` as an independent
> reviewer. For every changed route or action, tell me the lowest tier that can
> call it before and after, and name the test that proves it. Check
> `CROWN_JEWEL_DENY_ACTIONS`, `actions.js`, `playerScope.js` and the API key scopes.
> Report findings with file and line, and a final section "Not checked".

**4. Check for host details leaking below Owner**

> For the Discord adapter route `<path>` in
> `console/api/src/integrations/discord/routes.js`, trace every place the reply is
> written. Confirm each goes through `scrubTextForTier`, `scrubValueForTier` or an
> `infraView.js` helper, or is listed as unscrubbed on purpose. Then write a test in
> the style of `discordAdapterTierScrub.test.js` that plants an address, a directory
> and a contact address in what the provider returns and asserts a Player, a
> Moderator and an Admin actor see none of them while an Owner actor still does. Do
> not change `hostScrub.js`.

**5. A safe documentation update**

> Update `docs/<page>.md` so that section `<n>` matches the current behaviour of
> `<code path>`. For every claim you keep or change, quote the code that proves it.
> Do not describe behaviour you cannot find in the code; list it under "Could not
> verify". Links must point at files that exist. Run no tests; this is docs only.
> Do not include host names, local paths, addresses or ids.

**6. Prepare a pull request body**

> Write the pull request body for the current branch. Sections: Summary, What
> changed and why, Tests (commands and results you actually ran, and those you did
> not), Upgrade path, Docs checked, Scope (the changed file list from
> `git diff --name-only origin/<base>`), Risk. Quote real command output only. Leave
> out host names, local paths, addresses and ids. Do not claim a check that was not
> run.

## 7. Limits to keep in mind

- Codex is a reviewer and a drafter, not an approver. A person decides what is
  ready, what is merged and what touches production.
- Ask for a second, independent pass on any change to authentication, authorization,
  backups, the updater or the scrubbing engine, with fresh context and only the diff.
- If Codex proposes to run a script from `runtime/scripts/` against a real stack,
  stop and run it yourself on a disposable one.
