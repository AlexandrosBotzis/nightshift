# Nightshift

**From an idea to a working tool, verified by tests the AI never saw.**

AI agents usually write their own tests, so they pass. Nightshift tests their code with hidden tests instead, and you approve and steer from your phone.

## How it works

```mermaid
flowchart TD
  idea[Your idea] --> intake[Intake drafts<br/>task + hidden tests]
  intake --> tested[Tests are tested:<br/>reference passes,<br/>planted bugs caught]
  tested --> approve{You approve}
  approve --> builder[Builder]
  builder --> checks{Hidden tests}
  checks -- fail --> fixer[Fixer<br/>gets test names only] --> checks
  checks -- pass --> review[Review] --> tool[Working tool<br/>try it on your phone]
  checks -- stuck --> you[You add instructions] --> fixer
```

- The agents never see the hidden tests; a fix only learns which test failed.
- Limits per run: budget, fix rounds and time. Nothing is ever pushed.

## Results

| Run | Outcome | Cost |
|---|---|---|
| URL shortener (from an idea) | Trusted: 10/10 planted bugs caught | $0.90 |
| Kanban board | Stuck, steered from phone, passed | $0.50 |
| Link checker | Passed after one fix round | $0.59 |

## Quick start

Needs macOS, Node 22+, Chrome, and Claude Code signed in (or `ANTHROPIC_API_KEY`).

```bash
npm install
npm run ui        # http://127.0.0.1:4400
```

From your phone: set `NIGHTSHIFT_ALLOWED_USER=<your Tailscale login>` in `.env`, then `npm run remote`.

## Safety

Agents run in a sandbox and can't read the hidden tests. Their code still runs unsandboxed during checks; a container is next. See the [threat model](docs/threat-model.md).

## Lessons

1. Test your tests: a wrong one blocked a correct app.
2. Tell the fixer *what* failed, never *how* it's tested.
3. The worst bugs were in the plumbing, not the AI.
4. Autonomy needs a way for the human back in.

## Roadmap

- [x] Build loop, hidden tests, reviews, phone dashboard
- [x] Intake with tested tests
- [ ] Container sandbox
- [ ] Unattended runs and notifications

## License

[MIT](LICENSE) © 2026 Alex Botzis
