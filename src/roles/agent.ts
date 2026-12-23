import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { agentEnv } from "../env.js";

export const MODEL = process.env.NIGHTSHIFT_MODEL ?? "claude-sonnet-5-5";

export interface RoleSpec {
  name: string;
  systemPrompt: string;
  // Permission rules, scoped to the run repo (cwd). Anything not listed is denied.
  allowedTools: string[];
  maxTurns: number;
  // JSON Schema for a structured final answer (reviewers). Omitted = free-text summary.
  outputSchema?: Record<string, unknown>;
}

export interface Isolation {
  // Absolute paths no agent may read: hidden tests, the run log with their output.
  hidden: string[];
  // Absolute directories this role may additionally read (e.g. screenshots).
  extraRead?: string[];
}

export interface RoleRun {
  ok: boolean;
  costUsd: number;
  turns: number;
  summary: string;
  output?: unknown; // structured output, when the role has an outputSchema
  stopReason: string; // "success" or the SDK error subtype
}

// Package registries the builder may reach from Bash. Everything else is blocked.
const NETWORK_ALLOW = ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "crates.io", "static.crates.io", "proxy.golang.org"];

// Permission rules use `//` for absolute paths.
const abs = (path: string) => `/${path}`;

// One role = one isolated Agent SDK session. No shared memory between roles:
// they talk only through the repo and the prompts the orchestrator builds.
export async function runRole(spec: RoleSpec, prompt: string, cwd: string, budgetUsd: number, isolation: Isolation): Promise<RoleRun> {
  const extraRead = (isolation.extraRead ?? []).map((dir) => `Read(${abs(dir)}/**)`);
  const options: Options = {
    cwd,
    model: MODEL,
    systemPrompt: spec.systemPrompt,
    allowedTools: [...spec.allowedTools, ...extraRead],
    permissionMode: "dontAsk", // never block waiting for a human at 3am; unlisted = denied
    maxTurns: spec.maxTurns,
    maxBudgetUsd: budgetUsd,
    settingSources: [], // do not inherit the owner's ~/.claude rules or project settings
    env: agentEnv(), // replaces the environment entirely: no owner secrets (T-08)
    // Two layers for hidden paths: Read deny rules cover Read/Grep/Glob,
    // sandbox denyRead covers anything a Bash command tries (cat, cp, node -e ...).
    settings: { permissions: { deny: isolation.hidden.flatMap((p) => [`Read(${abs(p)})`, `Read(${abs(p)}/**)`]) } },
    sandbox: {
      enabled: true,
      failIfUnavailable: true, // refuse to run Bash unsandboxed on the host
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: NETWORK_ALLOW },
      filesystem: { denyRead: isolation.hidden },
    },
    ...(spec.outputSchema ? { outputFormat: { type: "json_schema", schema: spec.outputSchema } } : {}),
  };

  for await (const message of query({ prompt, options })) {
    if (message.type !== "result") continue;
    const ok = message.subtype === "success";
    return {
      ok,
      costUsd: message.total_cost_usd,
      turns: message.num_turns,
      summary: ok ? message.result : "",
      output: ok ? message.structured_output : undefined,
      stopReason: message.subtype,
    };
  }
  throw new Error(`${spec.name}: session ended without a result message`);
}
