# Session log

What was decided, what was rejected, and what could not be verified. Newest first. [SPEC.md](../SPEC.md) is the original build spec, [SPIKE.md](../SPIKE.md) the Phase 0 findings and their v1.0 addendum.

## 2026-10-18: public release, v1.0

### Done

- **Personal-data sweep.** The account address, the Windows user name in paths, the vault path and the employer's name were replaced with neutral placeholders in the docs, the tests, the fixtures and the raw spike recordings. One recording split the user name across two stream deltas, which a plain search misses; it was fixed by hand and checked by joining every recording's deltas back together. No tokens or credentials were found anywhere in the tree.
- **Config moved to `.env`**, with `.env.example` documenting every variable (a test keeps the two in step). The bridge loads `.env` from its own folder, found from the code rather than the working directory, and never overrides what the MCP client passes. Nothing personal is a default any more.
- **`AGY_ACCOUNT`**: a run that agy logs under another account fails as `wrong_account`, and `gemini_quota` names the signed-in account or refuses another account's numbers.
- **`CONTENT_RULE`**, the never-send sentence, and the configured blocked folders and image folder now flow into the tool descriptions instead of being hard-coded.
- **`VAULT_DIR` is optional**: without it deep research answers inline and `save: "vault"` is refused. `RESEARCH_SUBDIR` names the folder inside the vault.
- **README rewritten** for strangers: what it is, why agy headless, install, registration in Claude Code and Claude Desktop, the read-only agent lock, telemetry, known agy issues, limits. MIT licence. Version 1.0.0; Node 20.12 or newer for `util.parseEnv`.
- **Tests:** 83 pass in 10 files (73 before; the new ones cover config, `.env` loading, the account check and the configurable descriptions).
- **Live smoke test on agy 1.4.2** (agy had updated itself from 1.2.16): quota, ask, read of a URL and one image all passed, about 29k tokens. Details in the SPIKE.md addendum.

### Decided

- **Licence holder:** the author's real name.
- **One fresh commit for the public repo.** The development history before this release (the Phase 0 spike, the build, the fixes) contained the account and local paths in about 80 files per commit, so it stays private. The public history starts here, at v1.0.
- **The account check discards a run rather than preventing it.** agy only logs the account once it has signed in, so a mismatched run has already happened; failing it stops the result, and every later run, until the sign-in is fixed.
- **Telemetry:** the bridge keeps writing `enableTelemetry: false` before every run, although agy 1.4.2 deletes it again on every start (sparse settings, so false looks like the default).

### Rejected

| What | Why |
|---|---|
| A default `BLOCKED_DIRS` of `~/Documents/Work` | A personal rule, not a default for strangers; it lives in the local `.env` now |
| A default `VAULT_DIR` | Deep research would create folders in a guessed path on a stranger's disk; answering inline is the honest default |
| Checking the account with an extra `/usage` spawn before every run | Doubles the spawns for something each run's own log already says |
| Calling agy's `/config` in print mode to read the live telemetry value | If it isn't a print-mode command it goes to the default agent as a prompt; one look in an interactive session is cheaper and certain |
| Rewriting the private commits with the same scrub and publishing them | Keeps the build story, but a single fresh commit was chosen: nothing from before the sweep can leak, and nothing needs rewriting |

### Not verified

- The live telemetry value in agy 1.4.2. agy removes `enableTelemetry: false` on every start and the docs say it stores only non-default values, which points to false being the default, but nobody has looked at `/config` → Enable Telemetry yet.
- Claude Desktop and Cowork with the `.env`-based config. The smoke test spawns `dist/index.js` over stdio the way any client does, but no Desktop session was run.
- Deep research and `gemini_read` of a local file on agy 1.4.2; not re-run, to save quota.

### Open

- Look at `/config` → Enable Telemetry once in an interactive agy session, then drop the first "Not verified" item.
