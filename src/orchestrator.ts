import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Contract } from "./contract.js";
import { buildId } from "./naming.js";
import { runRole, type RoleRun, type RoleSpec } from "./roles/agent.js";
import { builder, buildPrompt, fixer, fixPrompt } from "./roles/builder.js";
import { blocking, parseReview, reviewer, reviewPrompt, uiReviewer, uiReviewPrompt, type Finding, type Review } from "./roles/reviewer.js";
import { remainingBudget, runStop, taskBlock, type Limits, type StopReason, type TaskBlock } from "./loop/guards.js";
import { failureSignature, hashDir, verify, type VerifyResult } from "./verify/runner.js";
import { captureScreens } from "./verify/screens.js";

export type TaskStatus = "passed" | "blocked" | "stopped";

export interface TaskOutcome {
  task: string;
  status: TaskStatus;
  reason: TaskBlock | StopReason;
  iterations: number;
  costUsd: number;
  commit?: string;
  // Non-blocking findings from the last review round, carried into the report.
  notes: Finding[];
}

// Build folder layout (workspace/<name>-<id>/):
//   repo/                  the project; the only place agents may write
//   hidden/acceptance/     hidden acceptance tests   (unreadable to agents)
//   log.jsonl              event log incl. acceptance output (unreadable to agents)
//   screens/iter-N/        screenshots for the UI reviewer
//   task.md, contract.yaml, meta.json, REPORT.md
export interface Run {
  id: string;
  dir: string;
  repo: string; // created by the harness, no git remote
  branch: string; // harness/<id>
  acceptanceDir: string;
  // Hash of the hidden tests as approved; every check verifies it (threat model T-06).
  acceptanceSha256: string;
  limits: Limits;
  startedAt: number;
  spentUsd: number;
}

// "crashed" is never written: readers derive it when meta says running but the pid is gone.
export type RunStatus = "running" | TaskStatus | "failed" | "crashed";

// meta.json is the run's status record; the UI reads it, the CLI owns writing it.
export interface RunMeta {
  id: string;
  status: RunStatus;
  pid: number;
  branch: string;
  limits: Limits;
  startedAt: number;
  endedAt?: number;
  spentUsd: number;
  reason?: string | null;
  acceptanceSha256?: string; // absent on runs created before the hash existed
}

export function writeMeta(run: Run, patch: Partial<RunMeta>): void {
  const path = join(run.dir, "meta.json");
  const base: RunMeta = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { id: run.id, status: "running", pid: process.pid, branch: run.branch, limits: run.limits, startedAt: run.startedAt, spentUsd: 0 };
  writeFileSync(path, JSON.stringify({ ...base, spentUsd: run.spentUsd, ...patch }, null, 2));
}

export function createRun(
  workspace: string,
  limits: Limits,
  inputs: { task: string; contractText: string; acceptanceFrom?: string; name?: string },
): Run {
  // workspace/<name>-<4 hex>, e.g. workspace/kanban-board-7f3a. The start time is in meta.json.
  const id = buildId({ name: inputs.name, task: inputs.task }, (candidate) => existsSync(join(workspace, candidate)));
  const dir = join(workspace, id);
  const repo = join(dir, "repo");
  const acceptanceDir = join(dir, "hidden", "acceptance");
  const branch = `harness/${id}`;
  mkdirSync(repo, { recursive: true });
  mkdirSync(acceptanceDir, { recursive: true });
  // Inputs live next to the repo, not in it.
  writeFileSync(join(dir, "task.md"), inputs.task);
  writeFileSync(join(dir, "contract.yaml"), inputs.contractText);
  if (inputs.acceptanceFrom) cpSync(inputs.acceptanceFrom, acceptanceDir, { recursive: true });
  // A fresh repo with no remote: pushing is impossible, not just discouraged.
  git(repo, "init", "-q", "-b", branch);
  // Commits use `add -A`, so dependency and build output must be ignored from the start.
  writeFileSync(join(repo, ".gitignore"), "node_modules/\ndist/\nbuild/\n.venv/\n__pycache__/\ntarget/\n.env\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-q", "-m", "nightshift: start run");
  const acceptanceSha256 = hashDir(acceptanceDir);
  const run = { id, dir, repo, branch, acceptanceDir, acceptanceSha256, limits, startedAt: Date.now(), spentUsd: 0 };
  writeMeta(run, { acceptanceSha256 });
  return run;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=nightshift", "-c", "user.email=nightshift@localhost", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function log(run: Run, event: Record<string, unknown>): void {
  appendFileSync(join(run.dir, "log.jsonl"), JSON.stringify({ t: new Date().toISOString(), ...event }) + "\n");
}

// Paths no agent may read, whatever its role.
const hiddenPaths = (run: Run) => [join(run.dir, "hidden"), join(run.dir, "log.jsonl")];

async function agentTurn(run: Run, role: RoleSpec, prompt: string, extraRead: string[] = []): Promise<RoleRun> {
  const result = await runRole(role, prompt, run.repo, remainingBudget(run.limits, run.spentUsd), { hidden: hiddenPaths(run), extraRead });
  run.spentUsd += result.costUsd;
  writeMeta(run, {});
  log(run, { event: "role", role: role.name, ok: result.ok, stop: result.stopReason, costUsd: result.costUsd, turns: result.turns, summary: result.summary });
  return result;
}

async function check(run: Run, contract: Contract): Promise<VerifyResult> {
  const result = await verify(contract, run.repo, {
    stages: ["setup", "build", "checks", "acceptance"],
    env: { NIGHTSHIFT_ACCEPTANCE_DIR: run.acceptanceDir },
    sealed: { dir: run.acceptanceDir, sha256: run.acceptanceSha256 },
  });
  log(run, {
    event: "verify",
    passed: result.passed,
    // Acceptance output is kept in the log for the owner, but never sent to an agent.
    results: result.results.map(({ stage, command, exitCode, durationMs, output, failedTests }) => ({ stage, command, exitCode, durationMs, output, failedTests })),
  });
  return result;
}

// The task's changes since the last commit, without lockfiles (noise for a reviewer).
function taskDiff(run: Run): string {
  git(run.repo, "add", "-A");
  return git(run.repo, "diff", "--cached", "--", ".", ":(exclude)package-lock.json", ":(exclude)*.lock", ":(exclude)pnpm-lock.yaml");
}

async function codeReview(run: Run, task: string): Promise<Review | null> {
  const result = await agentTurn(run, reviewer, reviewPrompt(task, taskDiff(run)));
  const review = parseReview(result.output);
  log(run, { event: "review", kind: "code", ok: review !== null, review });
  return review;
}

// Advisory: UI findings go into the report and never block the task (vision judgement is not reliable enough yet).
async function uiReview(run: Run, contract: Contract, task: string, iteration: number): Promise<Review | null> {
  const outDir = join(run.dir, "screens", `iter-${iteration}`);
  const screens = await captureScreens(contract.run!, contract.url!, run.repo, outDir);
  log(run, { event: "screens", ok: screens.ok, files: screens.files.map((f) => f.slice(run.dir.length + 1)), error: screens.error });
  if (!screens.ok) return null;
  const result = await agentTurn(run, uiReviewer, uiReviewPrompt(task, screens.files), [outDir]);
  const review = parseReview(result.output);
  log(run, { event: "review", kind: "ui", ok: review !== null, review });
  return review;
}

// Continuing a finished run with the owner's instructions ("request changes").
export interface Resume {
  note: string;
  failures: VerifyResult["failures"];
  findings: Finding[];
  priorIterations: number;
}

/** Load an existing build folder back into a Run (for resume). */
export function loadRun(workspace: string, id: string): Run {
  const dir = join(workspace, id);
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as RunMeta;
  const acceptanceDir = join(dir, "hidden", "acceptance");
  return {
    id,
    dir,
    repo: join(dir, "repo"),
    branch: meta.branch,
    acceptanceDir,
    // Older runs have no recorded hash: seal what is there now (no worse than before).
    acceptanceSha256: meta.acceptanceSha256 ?? hashDir(acceptanceDir),
    limits: meta.limits,
    startedAt: meta.startedAt,
    spentUsd: meta.spentUsd ?? 0,
  };
}

/**
 * What the run was stuck on, rebuilt from its log: the last failing checks, or else the last
 * blocking review findings. Only the orchestrator reads the log; fixPrompt still hides hidden-test output.
 */
export function resumeState(run: Run, note: string): Resume {
  const path = join(run.dir, "log.jsonl");
  const events = existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>)
    : [];
  const priorIterations = events.filter((e) => e.event === "iteration").length;
  const lastVerify = events.findLastIndex((e) => e.event === "verify");
  if (lastVerify >= 0 && !events[lastVerify].passed) {
    const failures = (events[lastVerify].results as VerifyResult["results"]).filter((r) => r.exitCode !== 0);
    return { note, failures, findings: [], priorIterations };
  }
  const lastReview = events.slice(lastVerify + 1).find((e) => e.event === "review" && e.kind === "code");
  const findings = ((lastReview?.review?.findings ?? []) as Finding[]).filter((f) => f.severity === "blocking");
  return { note, failures: [], findings, priorIterations };
}

// Build -> verify -> review, looping through the fixer until clean, blocked, or the run must stop.
// With `resume`, it continues an existing run: the fixer goes first, with the owner's note.
// options.review = false skips code and UI review (Intake's reference build only needs the checks).
export async function runTask(run: Run, contract: Contract, task: string, resume?: Resume, options: { review?: boolean } = {}): Promise<TaskOutcome> {
  const review = options.review !== false;
  const startSpend = run.spentUsd;
  const signatures: string[] = [];
  // The wall-clock limit counts from the start of this attempt, not from the original run.
  const clockStart = resume ? Date.now() : run.startedAt;
  if (resume) log(run, { event: "note", text: resume.note });
  const outcome = (status: TaskStatus, reason: TaskBlock | StopReason, iterations: number, notes: Finding[] = [], commit?: string): TaskOutcome => {
    const o = { task, status, reason, iterations, costUsd: run.spentUsd - startSpend, commit, notes };
    log(run, { event: "task", ...o });
    return o;
  };

  const visible = [...contract.setup, ...contract.build, ...contract.checks];
  let iteration = resume?.priorIterations ?? 0;
  let failures: VerifyResult["failures"] = resume?.failures ?? [];
  let findings: Finding[] = resume?.findings ?? [];

  while (true) {
    const stop = runStop(run.limits, run.spentUsd, clockStart);
    if (stop) return outcome("stopped", stop, iteration);

    iteration += 1;
    const role = iteration === 1 ? builder : fixer;
    log(run, { event: "iteration", iteration, role: role.name });
    // The owner's note stays in every fixer prompt of this attempt, not just the first.
    await agentTurn(run, role, iteration === 1 ? buildPrompt(task, visible) : fixPrompt(task, failures, findings, resume?.note));

    const verified = await check(run, contract);
    let signature: string;
    if (!verified.passed) {
      failures = verified.failures;
      findings = [];
      signature = failureSignature(verified);
    } else {
      // Checks pass: now the reviewers. Only blocking code-review findings send it back.
      const code = review ? await codeReview(run, task) : null;
      const ui = review && contract.has_ui ? await uiReview(run, contract, task, iteration) : null;
      const blockers = blocking(code);
      const notes = [...(code?.findings ?? []), ...(ui?.findings ?? [])].filter((f) => !blockers.includes(f));
      if (blockers.length === 0) {
        git(run.repo, "add", "-A");
        git(run.repo, "commit", "-q", "--allow-empty", "-m", `nightshift: ${task.split("\n")[0].slice(0, 72)}`);
        return outcome("passed", null, iteration, notes, git(run.repo, "rev-parse", "--short", "HEAD"));
      }
      failures = [];
      findings = blockers;
      // Same files flagged again = the fixer is not resolving the review.
      signature = `review:${blockers.map((f) => f.file).sort().join(",")}`;
    }

    signatures.push(signature);
    const block = taskBlock(run.limits, iteration, signatures);
    if (block) return outcome("blocked", block, iteration, findings);
  }
}

export function writeReport(run: Run, outcomes: TaskOutcome[]): string {
  const rows = outcomes.map((o) => `| ${o.task.split("\n")[0].slice(0, 60)} | ${o.status}${o.reason ? ` (${o.reason})` : ""} | ${o.iterations} | $${o.costUsd.toFixed(2)} | ${o.commit ?? ""} |`);
  const notes = outcomes.flatMap((o) => o.notes).map((f) => `- **${f.severity}** \`${f.file}${f.line ? `:${f.line}` : ""}\`: ${f.problem}`);
  const report = `# Nightshift run ${run.id}

- Branch: \`${run.branch}\` in \`${run.repo}\` (no remote)
- Spent: $${run.spentUsd.toFixed(2)} of $${run.limits.budgetUsd.toFixed(2)}
- Duration: ${Math.round((Date.now() - run.startedAt) / 60_000)} min

| Task | Status | Iterations | Cost | Commit |
|---|---|---|---|---|
${rows.join("\n")}

## Review notes
${notes.join("\n") || "None."}

Full event log: \`log.jsonl\`
`;
  const path = join(run.dir, "REPORT.md");
  writeFileSync(path, report);
  return path;
}
