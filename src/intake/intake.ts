import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseContract } from "../contract.js";
import { buildId } from "../naming.js";
import { createRun, resumeState, runTask, writeMeta } from "../orchestrator.js";
import { runRole } from "../roles/agent.js";
import { failedTestNames } from "../verify/runner.js";
import { checkDraft, drafter, draftPrompt, type Draft } from "./drafter.js";
import { mutator, mutantPrompt, parseMutants, runMutant, type MutantResult } from "./mutants.js";

// Intake: idea -> drafted task, contract and hidden tests -> the tests are themselves tested
// (must pass on a reference build, must catch planted bugs) -> the owner approves in the dashboard.
//
// drafts/<name>-<id>/
//   idea.md, task.md, contract.yaml, draft.json (title, assumptions), acceptance/*.test.mjs
//   reference-<id>/      a normal Nightshift run (reviews off) that builds a reference version
//   report.json          reference result + planted-bug results + verdict
//   meta.json, log.jsonl

export type DraftStatus = "drafting" | "reference" | "mutants" | "ready" | "failed" | "approved";
export type Verdict = "trusted" | "weak" | "disputed";

export interface DraftMeta {
  id: string;
  status: DraftStatus;
  pid: number;
  startedAt: number;
  endedAt?: number;
  spentUsd: number;
  budgetUsd: number;
  name?: string;
  title?: string;
  error?: string;
  edited?: boolean; // task or contract changed after the checks, so the report may no longer apply
}

export interface IntakeReport {
  reference: { status: string; runId: string; iterations: number; failingChecks: string[]; failingTests: string[] };
  mutants: MutantResult[];
  caught: number;
  applied: number;
  verdict: Verdict;
}

// A suite is "trusted" when it passes a reference build and catches most planted bugs.
const TRUST_MIN_APPLIED = 3;
const TRUST_MIN_RATIO = 0.7;

export function verdictOf(referencePassed: boolean, caught: number, applied: number): Verdict {
  if (!referencePassed) return "disputed";
  return applied >= TRUST_MIN_APPLIED && caught / applied >= TRUST_MIN_RATIO ? "trusted" : "weak";
}

export interface DraftFolder {
  id: string;
  dir: string;
}

export function readDraftMeta(dir: string): DraftMeta {
  return JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
}

export function writeDraftMeta(dir: string, patch: Partial<DraftMeta>): DraftMeta {
  const path = join(dir, "meta.json");
  const base = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as DraftMeta) : ({} as DraftMeta);
  const next = { ...base, ...patch };
  writeFileSync(path, JSON.stringify(next, null, 2));
  return next;
}

function log(dir: string, event: Record<string, unknown>): void {
  appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ t: new Date().toISOString(), ...event }) + "\n");
}

export function createDraft(draftsRoot: string, idea: string, budgetUsd: number): DraftFolder {
  const id = buildId({ task: idea }, (c) => existsSync(join(draftsRoot, c)));
  const dir = join(draftsRoot, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "idea.md"), idea.trim() + "\n");
  writeDraftMeta(dir, { id, status: "drafting", pid: process.pid, startedAt: Date.now(), spentUsd: 0, budgetUsd });
  return { id, dir };
}

class OverBudget extends Error {}

export async function runIntake(folder: DraftFolder, idea: string): Promise<IntakeReport> {
  const { dir } = folder;
  let meta = readDraftMeta(dir);
  const remaining = () => Math.max(0, meta.budgetUsd - meta.spentUsd);
  const spend = (usd: number) => (meta = writeDraftMeta(dir, { spentUsd: meta.spentUsd + usd }));
  const stage = (status: DraftStatus) => {
    meta = writeDraftMeta(dir, { status });
    log(dir, { event: "stage", stage: status });
  };
  const guard = () => {
    if (remaining() <= 0.01) throw new OverBudget(`intake budget of $${meta.budgetUsd} used up`);
  };

  // 1. Draft, with one retry that feeds the problems back.
  let draft: Draft | undefined;
  let problems: string[] = [];
  for (let attempt = 1; attempt <= 2 && !draft; attempt++) {
    guard();
    const prompt = attempt === 1 ? draftPrompt(idea) : `${draftPrompt(idea)}\n\nYour previous draft had these problems; fix them:\n${problems.map((p) => `- ${p}`).join("\n")}`;
    const r = await runRole(drafter, prompt, dir, remaining(), { hidden: [] });
    spend(r.costUsd);
    const checked = checkDraft(r.output);
    problems = checked.problems;
    log(dir, { event: "draft", attempt, ok: !!checked.draft && problems.length === 0, problems, costUsd: r.costUsd });
    if (checked.draft && problems.length === 0) draft = checked.draft;
  }
  if (!draft) throw new Error(`could not draft a valid task: ${problems.join("; ")}`);

  writeFileSync(join(dir, "task.md"), draft.task.trim() + "\n");
  writeFileSync(join(dir, "contract.yaml"), draft.contract.trim() + "\n");
  writeFileSync(join(dir, "draft.json"), JSON.stringify({ title: draft.title, name: draft.name, assumptions: draft.assumptions }, null, 2));
  mkdirSync(join(dir, "acceptance"), { recursive: true });
  for (const t of draft.tests) writeFileSync(join(dir, "acceptance", t.file), t.content);
  meta = writeDraftMeta(dir, { name: draft.name, title: draft.title });
  const contract = parseContract(draft.contract);

  // 2. Reference build: a normal run, reviews off, two rounds at most. The tests must pass on it.
  stage("reference");
  guard();
  const run = createRun(dir, { budgetUsd: remaining(), maxIterationsPerTask: 2, wallClockMs: 30 * 60_000 }, {
    task: draft.task,
    contractText: draft.contract,
    acceptanceFrom: join(dir, "acceptance"),
    name: "reference",
  });
  const outcome = await runTask(run, contract, draft.task, undefined, { review: false });
  writeMeta(run, { status: outcome.status, reason: outcome.reason, endedAt: Date.now() });
  spend(outcome.costUsd);
  const passed = outcome.status === "passed";
  const last = resumeState(run, "");
  const reference = {
    status: outcome.status,
    runId: run.id,
    iterations: outcome.iterations,
    failingChecks: last.failures.filter((f) => f.stage !== "acceptance").map((f) => f.command),
    failingTests: passed ? [] : last.failures.filter((f) => f.stage === "acceptance").flatMap((f) => f.failedTests ?? failedTestNames(f.output)),
  };
  log(dir, { event: "reference", ...reference, costUsd: outcome.costUsd });

  // 3. Planted bugs, only meaningful on a reference the tests accept.
  let mutants: MutantResult[] = [];
  if (passed && remaining() > 0.05) {
    stage("mutants");
    const r = await runRole(mutator, mutantPrompt(draft.task), run.repo, remaining(), {
      // The mutator must not tune its bugs to the tests.
      hidden: [join(dir, "acceptance"), join(run.dir, "hidden"), join(run.dir, "log.jsonl")],
    });
    spend(r.costUsd);
    const proposed = parseMutants(r.output);
    log(dir, { event: "mutants-proposed", count: proposed.length, costUsd: r.costUsd });
    for (const m of proposed) {
      const result = await runMutant(m, run.repo, contract, join(dir, "acceptance"));
      mutants.push(result);
      log(dir, { event: "mutant", ...result });
    }
  }

  const applied = mutants.filter((m) => m.outcome !== "skipped").length;
  const caught = mutants.filter((m) => m.outcome === "caught").length;
  const report: IntakeReport = { reference, mutants, caught, applied, verdict: verdictOf(passed, caught, applied) };
  writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
  meta = writeDraftMeta(dir, { status: "ready", endedAt: Date.now() });
  log(dir, { event: "ready", verdict: report.verdict, caught, applied });
  return report;
}

export function failDraft(dir: string, error: string): void {
  writeDraftMeta(dir, { status: "failed", error, endedAt: Date.now() });
  log(dir, { event: "failed", error });
}
