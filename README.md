# Nightshift

**An AI build harness: from an idea to a working tool, verified by tests the agent never saw.**

You describe a small tool. Nightshift drafts the spec and hidden acceptance tests, checks that those tests are themselves right, waits for your approval, then lets AI agents build and fix until the tool passes tests they were never shown. You follow and steer it from your phone.

> A portfolio project by Alex Botzis, built on the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview). It runs on one Mac for one person; see [Limitations](#limitations).

## Why

AI coding agents write code fast, but they usually write their own tests, and those pass. The agent grades its own homework, so nobody quite trusts what it ships. Nightshift is built around the opposite rule: **pass or fail is decided by exit codes of tests the builder cannot see, never by the agent saying it is done.**

## How it works

```mermaid
flowchart LR
  idea[Your idea] --> intake[Intake drafts<br/>task, contract, tests]
  intake --> tested[Tests are tested<br/>reference build + planted bugs]
  tested --> approve{You approve}
  approve --> builder[Builder]
  builder --> checks{Checks and<br/>hidden tests}
  checks -- fail: test names only --> fixer[Fixer]
  fixer --> checks
  checks -- pass --> review[Code + UI review]
  review -- blocking finding --> fixer
  review -- clean --> tool[Working tool<br/>committed, try it on your phone]
```

1. **Intake** turns a one-line idea into a precise task, a contract (the commands that decide pass or fail) and 6 to 12 hidden acceptance tests.
2. **The tests are tested** before anyone trusts them. A separate reference build must pass them, which catches tests that demand too much. Then a mutator agent plants realistic bugs in that build, and the tests must catch them, which catches tests too weak to matter. The verdict is **Trusted**, **Weak** or **Disputed**.
3. **You approve** the task, contract and tests (edit anything first).
4. **The build loop** runs a builder, the checks, the hidden tests, a code review and an advisory UI review with screenshots. A fixer loops until everything passes or a limit is hit: budget, fix rounds, time, or the same tests failing twice in a row.
5. **On a pass**, the work is committed to a `harness/<name>` branch in a fresh repo with no remote, so nothing is ever pushed.

When a run gets stuck, **Why it stopped** shows what failed round by round and what the fixer said last, and **Continue with instructions** lets you steer the same run (like requesting changes on a pull request). **Try the app** starts a finished UI build and opens it on your phone.

## Results from the first real runs

| Run | What happened | Cost |
| --- | --- | --- |
| URL shortener, from a one-line idea | Intake drafted 11 hidden tests; the reference build passed them in one round; 10 of 10 planted bugs were caught. Verdict: Trusted. | $0.90 |
| Kanban board (web app) | Blocked by a hidden test that wrongly assumed how the page was built. The diagnosis showed why; continued from a phone, it passed with code review and UI review. | $0.50 |
| Markdown link checker (CLI) | A hidden test forced a real fix round; passed in 2 rounds. | $0.59 |

Costs are the Agent SDK's estimates for the model calls.

## Quick start

**You need:** macOS, Node.js 22+, Google Chrome (for UI screenshots), and [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) signed in, or `ANTHROPIC_API_KEY` set.

```bash
git clone <this repo> nightshift
cd nightshift
npm install
npm test
npm run ui
```

Open <http://127.0.0.1:4400>, go to **New run**, and either describe an idea under **From an idea** or pick an example (`link-checker`, `kanban-board`).

### From your phone (optional)

The dashboard listens on localhost only. To reach it from your phone, use [Tailscale](https://tailscale.com):

```bash
echo 'NIGHTSHIFT_ALLOWED_USER=you@example.com' > .env
npm run remote
```

`npm run remote` shares the dashboard and the app preview with your own Tailscale devices only (Tailscale Serve, never Funnel), and both refuse any login but yours.

### From the terminal

```bash
npx tsx src/cli.ts intake --idea "A tiny URL shortener with a JSON file for storage" --budget 2
npx tsx src/cli.ts run --contract examples/link-checker/contract.yaml \
  --task @examples/link-checker/task.md \
  --acceptance examples/link-checker/acceptance --budget 2
npx tsx src/cli.ts resume --id <build> --note "Use crypto.randomUUID for ids" --rounds 2 --budget 1
```

## The contract

A plain list of commands per stage. Exit code 0 means pass; nothing else counts. Unknown keys are rejected, so a typo cannot silently skip a check.

```yaml
setup: [npm install --no-audit --no-fund]
build: [node --check server.js]
checks: [npm test]                                            # the builder sees these
acceptance: ['node --test "$NIGHTSHIFT_ACCEPTANCE_DIR"/*.test.mjs']  # hidden from the builder
has_ui: true                                                  # turns on UI review
run: PORT=4173 npm start
url: http://localhost:4173
```

## Safety model

- Each run is its own git repo with no remote: pushing is impossible, not just discouraged.
- Agents may only edit files inside the run's repo. Their shell commands run in the macOS sandbox with network limited to package registries, and the run refuses to start if the sandbox cannot.
- Hidden tests and the run log are blocked twice: by file permission rules and by the OS sandbox (tested with indirect reads such as `find`, `cp` and Node one-liners).
- Your own Claude Code settings and instructions are not loaded into the agents.
- **Not yet isolated:** the harness runs agent-written code unsandboxed when it runs the checks and the app preview. A Docker sandbox is the next milestone.

## What building it taught me

1. **Test your tests.** A hidden test I wrote blocked a correct app. That is why Intake now checks every drafted test against a reference build and planted bugs.
2. **Hiding information is a trade-off.** A fixer told nothing about hidden failures guesses; told only the failing test names, it fixes the behaviour without gaming the test.
3. **The dangerous bugs were in the plumbing.** Truncated output hid the failing test names, and a nested test runner made every check silently pass. Neither was an AI problem.
4. **Autonomy needs a way back in.** A run stuck at 3am needs a human-sized way to steer it.

## Project layout

```
src/
  orchestrator.ts     the build loop, resume, reports
  roles/              builder, fixer, code + UI reviewer (Agent SDK sessions)
  intake/             drafter, planted-bug mutator, the intake pipeline
  verify/             command runner (hidden-test names), screenshots
  loop/guards.ts      budget, rounds, time, no-progress
  server.ts, preview.ts   dashboard API, app preview proxy
  cli.ts              run | resume | intake
ui/index.html         the dashboard (single file, no build step)
examples/             tasks, contracts and validated hidden tests
test/                 unit tests (node --test)
```

Builds go to `workspace/<name>-<id>/` and intake drafts to `drafts/`; both are git-ignored.

## Limitations

- Single user, single Mac. No accounts, billing or hosted version.
- Intake targets small Node.js projects (plain JavaScript, no runtime dependencies).
- UI review only screenshots the app's first screen.
- Planted bugs can be easier than real ones, so a "Trusted" verdict is strong evidence, not proof.
- The dashboard stops when its terminal closes; runs keep going.

## Roadmap

- [x] Build loop with hidden acceptance tests and stop conditions
- [x] Code and UI review, Continue with instructions, Why it stopped, Try the app
- [x] Intake: idea to task, contract and tested hidden tests
- [ ] Docker sandbox for agent-written code
- [ ] Unattended runs: start on boot, push notifications
- [ ] A scorecard across runs, and an app registry (owner, purpose, expiry)

## License

[MIT](LICENSE) © 2026 Alex Botzis. The dashboard loads the Satoshi typeface from [Fontshare](https://www.fontshare.com/fonts/satoshi) at runtime; it is not part of this repository.
