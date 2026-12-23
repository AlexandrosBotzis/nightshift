#!/usr/bin/env -S npx tsx
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseContract, type Contract } from "./contract.js";
import { DEFAULT_LIMITS } from "./loop/guards.js";
import { createRun, loadRun, resumeState, runTask, writeMeta, writeReport, type Resume, type Run, type RunMeta } from "./orchestrator.js";
import { createDraft, failDraft, runIntake } from "./intake/intake.js";

const USAGE = `Usage:
  nightshift run --contract <contract.yaml> --task <text | @file> [--budget 10] [--max-iterations 4] [--hours 8]
                 [--acceptance <dir of hidden tests>] [--name <folder name, e.g. kanban-board>]
  nightshift resume --id <build folder> --note <text | @file> [--rounds 2] [--budget 1] [--hours 2]
  nightshift intake --idea <text | @file> [--budget 2]

intake: draft task, contract and hidden tests from an idea, then test the tests (reference build + planted bugs) into drafts/.

run:    one task: build -> checks -> review -> fix, in a fresh repo at workspace/<name>-<id>/repo.
resume: continue a finished build with your instructions; --budget is extra spend on top of what it used.`;

const WORKSPACE = resolve(import.meta.dirname, "../workspace");
const DRAFTS = resolve(import.meta.dirname, "../drafts");
const ID = /^[\w.-]+$/;
const text = (v: string) => (v.startsWith("@") ? readFileSync(v.slice(1), "utf8") : v);
const positive = (...ns: number[]) => ns.every((n) => Number.isFinite(n) && n > 0);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Shared by run and resume: keep the Mac awake, record Stop/Ctrl-C, write the outcome.
async function execute(run: Run, contract: Contract, task: string, resume?: Resume): Promise<number> {
  if (process.platform === "darwin") {
    spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
  }
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      writeMeta(run, { status: "stopped", reason: "manual", endedAt: Date.now() });
      process.exit(130);
    });
  }
  try {
    const outcome = await runTask(run, contract, task, resume);
    writeReport(run, [outcome]);
    writeMeta(run, { status: outcome.status, reason: outcome.reason, endedAt: Date.now() });
    console.log(`${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""} after ${outcome.iterations} iteration(s), $${outcome.costUsd.toFixed(2)}`);
    return outcome.status === "passed" ? 0 : 1;
  } catch (err) {
    writeMeta(run, { status: "failed", reason: err instanceof Error ? err.message : String(err), endedAt: Date.now() });
    throw err;
  }
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      contract: { type: "string" },
      task: { type: "string" },
      budget: { type: "string" },
      "max-iterations": { type: "string" },
      hours: { type: "string" },
      acceptance: { type: "string" },
      name: { type: "string" },
      id: { type: "string" },
      note: { type: "string" },
      rounds: { type: "string" },
      idea: { type: "string" },
    },
  });

  if (positionals[0] === "resume") return resumeCmd(values);
  if (positionals[0] === "intake") return intakeCmd(values);
  if (positionals[0] !== "run" || !values.contract || !values.task) {
    console.error(USAGE);
    return 2;
  }

  const contractText = readFileSync(values.contract, "utf8");
  const contract = parseContract(contractText);
  const task = text(values.task);
  const limits = {
    budgetUsd: Number(values.budget ?? DEFAULT_LIMITS.budgetUsd),
    maxIterationsPerTask: Number(values["max-iterations"] ?? DEFAULT_LIMITS.maxIterationsPerTask),
    wallClockMs: values.hours ? Number(values.hours) * 3_600_000 : DEFAULT_LIMITS.wallClockMs,
  };
  if (!positive(limits.budgetUsd, limits.maxIterationsPerTask, limits.wallClockMs)) {
    console.error("budget, max-iterations and hours must be positive numbers");
    return 2;
  }

  // Hidden tests without acceptance commands (or the reverse) is a contract mistake, not a run to start.
  if (!!values.acceptance !== contract.acceptance.length > 0) {
    console.error("--acceptance and the contract's `acceptance` commands must be given together");
    return 2;
  }
  if (values.acceptance && !existsSync(values.acceptance)) {
    console.error(`acceptance dir not found: ${values.acceptance}`);
    return 2;
  }

  const run = createRun(WORKSPACE, limits, {
    task,
    contractText,
    acceptanceFrom: values.acceptance && resolve(values.acceptance),
    name: values.name,
  });
  console.log(`run ${run.id}: ${run.repo} (budget $${limits.budgetUsd})`);
  return execute(run, contract, task);
}

async function resumeCmd(values: Record<string, string | undefined>): Promise<number> {
  const id = values.id ?? "";
  if (!ID.test(id) || !existsSync(join(WORKSPACE, id, "meta.json"))) {
    console.error(`no build named "${id}" in workspace/`);
    return 2;
  }
  const note = values.note ? text(values.note).trim() : "";
  if (!note) {
    console.error("--note is required: tell the fixer what to do");
    return 2;
  }
  const rounds = Number(values.rounds ?? 2);
  const extraBudget = Number(values.budget ?? 1);
  const hours = Number(values.hours ?? 2);
  if (!positive(rounds, extraBudget, hours)) {
    console.error("rounds, budget and hours must be positive numbers");
    return 2;
  }

  const meta = JSON.parse(readFileSync(join(WORKSPACE, id, "meta.json"), "utf8")) as RunMeta;
  if (meta.status === "running" && alive(meta.pid)) {
    console.error(`${id} is still running; stop it first`);
    return 2;
  }

  const run = loadRun(WORKSPACE, id);
  const contract = parseContract(readFileSync(join(run.dir, "contract.yaml"), "utf8"));
  const task = readFileSync(join(run.dir, "task.md"), "utf8");
  const resume = resumeState(run, note);
  // New limits for this attempt: N more fix rounds, $X more on top of what was already spent.
  run.limits = {
    budgetUsd: run.spentUsd + extraBudget,
    maxIterationsPerTask: resume.priorIterations + rounds,
    wallClockMs: hours * 3_600_000,
  };
  writeMeta(run, { status: "running", pid: process.pid, reason: null, endedAt: undefined, limits: run.limits, acceptanceSha256: run.acceptanceSha256 });
  console.log(`resume ${id}: +${rounds} rounds, +$${extraBudget}`);
  return execute(run, contract, task, resume);
}

async function intakeCmd(values: Record<string, string | undefined>): Promise<number> {
  const idea = values.idea ? text(values.idea).trim() : "";
  if (idea.length < 10) {
    console.error("--idea is required: describe what to build in a sentence or two");
    return 2;
  }
  const budget = Number(values.budget ?? 2);
  if (!positive(budget)) {
    console.error("budget must be a positive number");
    return 2;
  }
  const folder = createDraft(DRAFTS, idea, budget);
  console.log(`draft ${folder.id}: ${folder.dir} (budget $${budget})`);
  if (process.platform === "darwin") {
    spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
  }
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      failDraft(folder.dir, "stopped");
      process.exit(130);
    });
  }
  try {
    const report = await runIntake(folder, idea);
    console.log(`ready: ${report.verdict}; reference ${report.reference.status}; planted bugs caught ${report.caught}/${report.applied}`);
    return 0;
  } catch (err) {
    failDraft(folder.dir, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
