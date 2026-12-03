# AGENTS.md — web2-lab

<!-- graffino-agentic:begin v1 -->
## How we work here

**Before any work:** `git fetch --all --prune`, then `git pull --ff-only`. Stop on a
non-fast-forward or on uncommitted changes you did not make.

**Always load** (indexes; open the entry, or its topic file, before you rely on it):
`docs/agents/DECISIONS.md`, `docs/agents/PATTERNS.md`,
`docs/agents/CONTRACTS.md`, `docs/agents/OPEN-QUESTIONS.md`, `CONTEXT.md`.

**Load on demand:**

| When | Load |
|---|---|
| You rely on an entry | the entry, or its topic file under `docs/agents/<kind>/` |
| Structural work | `docs/agents/ARCHITECTURE.md` |
| Old code or a past decision needs explaining | `docs/agents/DECISIONS-SUPERSEDED.md`, `PATTERNS-SUPERSEDED.md` (never obeyed) |
| UI work | `docs/design/DESIGN.md`, `docs/design/registry.yaml` |

**Flow:** a change to more than a few lines, or one with a design choice, starts with
`/plan`. The approved plan runs with `/build`. Small fixes go straight to build, with
tests first where tests exist.

### The gate
Ask yourself: **does this change something already approved?**
- **Do, then report:** add a `candidate` pattern; add or answer an open question
  (only with an answer the user gave); write a `Proposed answer` the evidence
  supports (the question stays `investigating` until the user confirms it); fix a
  typo, link or moved path; code that follows the approved entries.
- **Propose and wait:** change, supersede or delete an `approved` pattern or
  decision; promote `candidate → approved`; add a decision; code that contradicts an
  entry. Use this shape, then stop:

```text
PROPOSAL: <add-decision | change | supersede | promote | delete>
- Existing: <ID and what it says, or "none">
- Proposed: <the new rule>
- Why now: <what changed>
- Impact: <files that follow the old rule>
- If approved: <old ID> → superseded-by <new ID> (kept, not deleted)
```
Before you propose, check `docs/agents/REJECTED.md`: never re-propose a rejected item
without new evidence. A rejected proposal is added there with the reason.

### Hard rules
- Build only from `approved` entries. Unanswered means out of scope: record a Q-,
  never invent a value, a requirement or a behaviour.
- Add nothing nobody asked for. Note it as a suggestion instead.
- Build the smallest change that meets the approved criteria, reusing existing code.
  A new abstraction, dependency, configuration option, extension point or broad
  refactor needs a concrete reason today. Never at the cost of tests or error handling.
- Tests first where the repo has tests. Never change what an existing test asserts
  to make code pass; an assertion you think is wrong goes to the user.
- Never write a secret, token, password or personal data into a file, commit or log.
- Never push, tag, release, or deploy without the user's go for that action.
- When you cite past work, label the intent: **replicate** (only for an `approved`
  pattern) or **for awareness only**. History is not a template.
- The code wins over any document. When they disagree, say so and fix the document.
- Report honestly: a failed check is reported with its output; a skipped step is
  named with its reason.

### Ledger rules
- IDs are one sequence per kind in this repo: `D-`, `PATTERN-`, `C-`, `Q-`. Never renumber.
- A provided contract (C-) lives here only; consumers link to it. Changing one is a
  PROPOSAL, and the plan names the consumer files too.
- Superseded entries stay (`status: superseded-by <ID>`) so old code stays explainable.
  Their index lines live in `DECISIONS-SUPERSEDED.md` / `PATTERNS-SUPERSEDED.md`, not
  in the always-loaded indexes; the lint (`--fix`) moves them.
- After any ledger change: `python3 docs/agents/tools/ledger-lint.py --fix` (next free
  ID: `--next D`). It must pass.
- **Confirmed:** when the user confirms an entry in a plan, set `- **Confirmed:** <date>`
  on it. Any edit to an entry removes its Confirmed line.
- A new reusable practice becomes a `candidate` pattern in the same session.
- A settled constraint becomes a decision PROPOSAL in the same session.
<!-- graffino-agentic:end -->

## 1. What this repo is
The Web 2 course project: a feature flags and A/B testing service with a JavaScript
SDK (see `README.md`). The whole repo is this one project. The repo started empty on
2026-11-12. Hand-in and hosting are still open (`docs/agents/OPEN-QUESTIONS.md`).

## 2. Stack and commands
Stack: Node.js (JavaScript), Express, PostgreSQL, Docker Compose; tests with `node --test` (D-002).

```bash
# Ledger check (works today)
python3 docs/agents/tools/ledger-lint.py          # --fix rebuilds the indexes

# Setup: copy .env.example to .env and fill in POSTGRES_PASSWORD and TEST_DATABASE_URL
(cd server && npm install)                        # server dependencies (express, pg)
docker compose up -d --build --wait               # PostgreSQL + server on :3000 (builds the image)
docker compose up -d --wait db                    # only PostgreSQL, for the server tests
docker compose exec server npm run seed           # ParkingLot project, demo flags + keys (idempotent; prints the SDK keys; rebuild with --build after seed changes)
(cd server && npm run -s hash-password)           # prints ADMIN_PASSWORD_HASH for .env (D-019); the password is not echoed
(cd server && set -a && . ../.env && set +a && npm test)   # server tests; need db up, wipe web2_test
(cd sdk && npm test)                              # SDK unit tests (node --test)
(cd sdk && npm pack)                              # sdk/web2-lab-sdk-0.3.0.tgz for another app (D-007; README → „SDK-ul în altă aplicație”)
(cd p1 && npm test)                               # P1 unit tests (node --test)
(cd dashboard && npm test)                        # dashboard unit tests (node --test)
(cd server && set -a && . ../.env && set +a && DATABASE_URL="postgres://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5432/web2" npm run -s load-test)
#   ↑ ingest load test, 1,000 events/s for 60 s (--duration 5 for a smoke run); local stack only; docs/LOAD-TEST.md
#   start page: http://127.0.0.1:3000/ (DS-web2-home; links P1 and the dashboard)
#   dashboard: http://127.0.0.1:3000/dashboard/ (served by the server; set ADMIN_PASSWORD_HASH in .env)
#   experiment results: http://127.0.0.1:3000/dashboard/experiment.html (DS-web2-experiment)
#   audit log: http://127.0.0.1:3000/dashboard/audit.html (DS-web2-audit)
#   flag detail (rules, rollout): click a flag name in the list → /dashboard/flag.html?key=…&env=… (DS-web2-flag-detail)
cp p1/config.example.js p1/config.js              # then paste the prod key printed by the seed
python3 -m http.server -b 127.0.0.1 8000          # from the repo root; P1 at http://127.0.0.1:8000/p1/
#   ↑ serves the whole repo, including .env and .git: stop it after use; never bind beyond 127.0.0.1
#   or: set P1_SDK_KEY in .env, then P1 at http://127.0.0.1:3000/p1/ (served by the server, D-015)
# CI:                    .github/workflows/test.yml runs the SDK, P1, dashboard and server tests on push to main and on PRs; no deploy (D-017)
# lint:                  none for now (Q-002)
# screenshot:            not set yet (Q-003)
```

Add each command here once it exists, and run it once before you write it down.

## 3. Layout
- `docs/agents/` — the knowledge ledger (decisions, patterns, contracts, questions).
- `docs/design/` — design guardrails, the DS- registry, mocks and screenshots.
- `.claude/` — the `/plan` and `/build` skills and the planner and builder agents.
- `server/` — Express API, SSE and event ingest; serves `dashboard/`. Tests in `server/test`.
- `dashboard/` — the admin dashboard, static HTML + JavaScript.
- `sdk/` — the browser SDK package (`npm pack`). Tests in `sdk/test`.
- `p1/` — the parking app (P1), static HTML + JavaScript.
- One `docker-compose.yml` at the root (Q-004). These folders don't exist until the
  first build creates them.

## 4. Rules for this repo
- Lab structure, naming and tooling follow the answers to the open questions.
  Until then, ask before you create a top-level folder.

## 5. Release
- Code lives on GitHub: `https://github.com/Edward628/web2-lab` (public), remote `origin`.
- The default branch is `main`. Push only with the user's go.
- Hosting (D-014): the server on Render, PostgreSQL on Neon; P1 live at https://web2-lab-0c75.onrender.com/p1/
  (first deploy 2026-11-26, checked in a browser by the user).
  Auto-deploy is off: deploy only with the user's go (Render → Manual Deploy → latest commit).
- One-time setup, done by the user with their own accounts (no secrets pass through an agent):
  1. Neon: a project, PostgreSQL 17, region Frankfurt; copy the connection URL and end it in
     `?sslmode=verify-full`.
  2. Seed, from your own terminal: `cd server && npm install && read -rs DATABASE_URL && export DATABASE_URL && npm run seed`
     (paste the URL; it is not echoed or kept in history). Note the `prod` key it prints.
  3. Render: New → Web Service → public repo `https://github.com/Edward628/web2-lab`, branch
     `main`, runtime Docker, Dockerfile path `server/Dockerfile`, Docker build context `.`,
     region Frankfurt, plan Free, health check path `/p1/`, Auto-Deploy off. Env vars:
     `DATABASE_URL` (the Neon URL) and `P1_SDK_KEY` (the prod key). Admin API (C-007, D-019):
     add `ADMIN_PASSWORD_HASH` (from `npm run hash-password`, at least 12 characters) at the first
     deploy after the experiment. Login is limited to 10 failures a minute (Q-038, C-007).
  4. Check: open `/p1/` in two browsers; reserve a spot; one exposure and one conversion row in Neon.
- **Experiment freeze (D-016):** the `reserve-button-color` experiment runs 2026-11-26 08:05 –
  2026-12-03 08:05 Europe/Bucharest (06:05 UTC). Until it ends: no deploy that changes `p1/` or
  `sdk/`, no change to the `reserve-button-color` flag or its experiment, and no DELETE or UPDATE
  on `exposures`, `conversions` or `ingested_events` in Neon (read-only `SELECT` is fine). Work
  on `p1/` and `sdk/` may be built and merged, but not deployed.
- **Demo service (Q-005):** a second Render service, `web2-lab-demo`
  (https://web2-lab-demo.onrender.com/), runs `main` against a separate Neon branch `demo` (a copy
  of production made on 2026-11-30), so a classmate can see the whole site before the experiment
  ends. It does not touch the experiment (D-016). The demo seed (demo flags) was run there on
  2026-12-01.
- Render's proxy turns the ETag `"N"` into `W/"N"`, so the SDK gets `200`, never `304` (Q-044).
- How labs are handed in, and any tag: not decided yet (Q-005).

## 6. Definition of done
- Tests pass, once a test command exists (Q-002), and the CI run on the PR is green (D-017).
- The build passes, once a build command exists (Q-001).
- Screenshots of every changed screen, light and dark, compared with
  `docs/design/DESIGN.md`, once a screenshot command exists (Q-003).
- `python3 docs/agents/tools/ledger-lint.py` passes.
- New practices recorded as candidate patterns; open points recorded as Q- entries.
