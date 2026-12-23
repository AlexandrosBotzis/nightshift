# Threat model (STRIDE, draft)

**Question:** what can agent-written code, or anyone reaching the dashboard, do that the owner didn't approve?

**Biggest risk:** agent-written code runs as the owner, unsandboxed, during checks and previews (TB5 below, the "UNSANDBOXED" box).

## How to read it

- **Boxes (TB1-TB6)** are trust boundaries. Risk lives where an arrow crosses into a more trusted box.
- **Arrows (F1-F15)** are data flows. Each threat below points at one.
- **The core problem:** agents are sandboxed while writing code (TB4), but the harness runs that code unsandboxed to test it (TB5).

| Zone | What it is | Trust |
|---|---|---|
| TB1 | Owner's Mac browser and phone | Owner |
| TB2 | Dashboard | Owner's, but reachable by other local programs |
| TB3 | Harness (Nightshift's code) | Trusted, runs as the owner |
| TB4 | Agents writing code | Sandboxed: repo only, network allowlist |
| TB5 | Agent-written code being run | **Untrusted, yet runs as the owner** |
| TB6 | Anthropic, package registries | Trusted for their job only |

## Data flow

```mermaid
flowchart TD
  subgraph TB1["TB1: Owner devices"]
    MAC[Browser on the Mac]
    PHONE[Phone]
  end

  TS[Tailscale Serve]

  subgraph TB2["TB2: Dashboard, localhost"]
    API["Dashboard API<br/>:4400 local, no auth<br/>:4410 owner login only"]
    PROXY["App preview proxy<br/>:4420 local, :4421 owner only"]
  end

  subgraph TB3["TB3: Harness, runs as the owner"]
    CLI[CLI: run, resume, intake]
    VERIFY[Verifier: runs contract commands]
    FILES[("workspace/ and drafts/<br/>logs, meta, hidden tests")]
  end

  subgraph TB4["TB4: Agent sandbox"]
    AGENT["Agent sessions<br/>edit repo only, network allowlist"]
  end

  subgraph TB5["TB5: UNSANDBOXED"]
    CODE["Agent-written code:<br/>checks, npm install,<br/>screenshots, preview app"]
  end

  subgraph TB6["TB6: Third parties"]
    LLM[Anthropic API]
    REG[Package registries]
  end

  MAC -- F1 --> API
  PHONE -- F2 --> TS --> API
  PHONE -- "F13: :8443" --> TS --> PROXY --> CODE
  API -- "F3, F15: start, approve, continue" --> CLI
  API -- "F12: read" --> FILES
  CLI -- "F4: prompts, code" --> LLM
  CLI -- F5 --> AGENT
  AGENT -- F6 --> REG
  AGENT -- "F7: writes repo" --> FILES
  CLI -- F8 --> VERIFY --> CODE
  CODE -- "F9: reads hidden tests" --> FILES
  CODE -- "F10: npm install" --> REG
  VERIFY -- "F11: exit codes" --> FILES
  CLI -- "F14: commit" --> FILES
```

## Threats

Score = impact x likelihood (1-25). STRIDE: **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege.

| ID | Threat | STRIDE | Score | Status |
|---|---|---|---|---|
| T-01 | Agent code runs as the owner during checks and previews | E | 15 | Open |
| T-02 | Package install scripts run on the host | E | 10 | Partial: scripts off; package code still runs when imported |
| T-03 | Task and code sent to the model provider | I | 10 | Accepted |
| T-04 | No record of who approved what | R | 9 | Open |
| T-05 | Weak hidden tests give a false "Trusted" | T | 9 | Partial |
| T-06 | Code under test edits the hidden tests | T | 8 | Mitigated: hashed at creation, checked before and after every check |
| T-07 | Prompt injection via repo content | T, E | 8 | Partial |
| T-08 | Agents inherit the owner's secrets | I | 8 | Mitigated: allowlisted environment; the agent's own login is the only credential passed |
| T-09 | DNS rebinding or local process hits :4400 | S, D | 6 | Partial: rebinding blocked by Host check; a local process still needs a token |
| T-10 | Runaway spend across many runs | D | 6 | Partial |
| T-11 | Agent code exhausts CPU, memory or disk | D | 6 | Partial |
| T-12 | A stranger reaches the dashboard or preview | S | 4 | Mitigated |
| T-13 | Code under test fakes the log or report | T, R | 4 | Partial |
| T-14 | Reference build edits a draft before approval | T | 3 | Partial |
| T-15 | Agent work pushed or published | I | 3 | Mitigated |
| T-16 | Preview app reads the owner's identity | I | 2 | Mitigated |

## Fixes

Done (2026-12-23): T-02 install scripts off, T-06 hidden-test hashes, T-08 clean environment, T-09 Host check. Tests in `test/security.test.ts`.

Next, in order:
1. **T-01** Run checks and previews in a container (milestone 4).
2. **T-04** Record approver, time and file hashes; verify at run start.
3. **T-09** A local API token, for other processes on the Mac.

## Assumptions

- One owner, on a Mac not otherwise compromised.
- The owner's Tailscale account is secure.
- The model provider's data terms are checked, not assumed.
- The agent sandbox blocks reads of hidden tests (tested 2026-12-22).
