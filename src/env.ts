// The environment for everything Nightshift spawns: agents, checks, screenshots, previews.
// An allowlist, not the owner's environment: tokens and keys in the owner's shell never
// reach agent-written code (threat model T-08).
const PASS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ"];

export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    CI: "1",
    // Package install scripts never run (T-02). `npm test` and `npm start` still run their own
    // script; only pre/post and dependency lifecycle scripts are skipped.
    npm_config_ignore_scripts: "true",
    ...extra,
  };
}

// The agent session itself must authenticate; nothing else is passed through.
// Note: its own sandboxed commands can still see this credential (residual risk, T-08).
const AGENT_AUTH = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

export function agentEnv(): Record<string, string> {
  const auth: Record<string, string> = {};
  for (const key of AGENT_AUTH) {
    const value = process.env[key];
    if (value) auth[key] = value;
  }
  return childEnv(auth);
}
