import { failedTestNames, type CommandResult } from "../verify/runner.js";
import type { RoleSpec } from "./agent.js";
import type { Finding } from "./reviewer.js";

const WRITE_TOOLS = ["Read(./**)", "Edit(./**)", "Write(./**)", "Glob", "Grep", "Bash"];

const SHARED = `You work inside a git repository that is your current directory. Stay inside it.
Do not run git commit, git push or change git config: the orchestrator owns version control.
Do not edit the verification contract or weaken tests to make them pass.
When you finish, reply with a short summary of what you changed and anything left undone.`;

export const builder: RoleSpec = {
  name: "builder",
  systemPrompt: `You are the Builder in an autonomous build loop. Implement the task fully, with tests where it makes sense.
Your work is checked afterwards by commands you cannot see or change, so do not claim success; just do the work.
${SHARED}`,
  allowedTools: WRITE_TOOLS,
  maxTurns: 60,
};

export const fixer: RoleSpec = {
  name: "fixer",
  systemPrompt: `You are the Fixer in an autonomous build loop. Verification failed. Find the root cause and fix it.
Fix the code, not the checks. Prefer the smallest correct change.
${SHARED}`,
  allowedTools: WRITE_TOOLS,
  maxTurns: 40,
};

export function buildPrompt(task: string, visibleChecks: string[]): string {
  return `Task:\n${task}\n\nThe project must pass these commands:\n${visibleChecks.map((c) => `- ${c}`).join("\n") || "- (none listed)"}`;
}

// One implementation, in the runner (it scans full output while streaming); re-exported for callers.
export { failedTestNames };

// Hidden acceptance failures are reported by test NAME only, like a QA ticket title:
// it says which behaviour is wrong, never the test code or its output, so the fixer
// cannot overfit to the assertion.
// `note` is the owner's own instruction (from Continue on the dashboard). It comes right after the
// task and outranks the agent's own plan; it never relaxes the checks.
export function fixPrompt(task: string, failures: CommandResult[], findings: Finding[] = [], note?: string): string {
  const lines = failures.map((f) => {
    if (f.stage !== "acceptance") return `## \`${f.command}\` failed (exit ${f.exitCode})\n\`\`\`\n${f.output}\n\`\`\``;
    // Prefer names captured from the full stream; fall back to scanning the kept output (older logs).
    const names = f.failedTests?.length ? f.failedTests : failedTestNames(f.output);
    return names.length
      ? `## Hidden acceptance tests failed. Behaviour that is missing or wrong:\n${names.map((n) => `- ${n}`).join("\n")}`
      : `## Hidden acceptance check failed (exit ${f.exitCode}). Re-read the task: some required behaviour is missing or wrong.`;
  });
  const review = findings.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""}: ${f.problem}\n  Suggested fix: ${f.fix}`);
  return [
    `Task:\n${task}`,
    note?.trim()
      ? `Instructions from the project owner (follow these first; the checks below still have to pass):\n${note.trim()}`
      : "",
    lines.length ? `Verification failures:\n\n${lines.join("\n\n")}` : "",
    review.length ? `Blocking code review findings (all checks pass, but these must be fixed):\n${review.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}
