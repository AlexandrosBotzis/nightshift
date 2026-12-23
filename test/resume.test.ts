import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumeState, type Run } from "../src/orchestrator.js";
import { fixPrompt } from "../src/roles/builder.js";

const limits = { budgetUsd: 1, wallClockMs: 1, maxIterationsPerTask: 1 };
function runWithLog(events: object[]): Run {
  const dir = mkdtempSync(join(tmpdir(), "ns-resume-"));
  writeFileSync(join(dir, "log.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { id: "x", dir, repo: join(dir, "repo"), branch: "b", acceptanceDir: join(dir, "hidden"), acceptanceSha256: "", limits, startedAt: 0, spentUsd: 0 };
}
const verify = (passed: boolean, results: object[]) => ({ event: "verify", passed, results });

test("resume picks up the last failing checks and counts prior rounds", () => {
  const run = runWithLog([
    { event: "iteration", iteration: 1 },
    verify(false, [{ stage: "checks", command: "npm test", exitCode: 1, output: "old" }]),
    { event: "iteration", iteration: 2 },
    verify(false, [
      { stage: "build", command: "tsc", exitCode: 0, output: "" },
      { stage: "acceptance", command: "hidden", exitCode: 1, output: "not ok 3 - ids stay unique" },
    ]),
  ]);
  const r = resumeState(run, "use uuids");
  assert.equal(r.priorIterations, 2);
  assert.deepEqual(r.failures.map((f) => f.command), ["hidden"]);
  assert.deepEqual(r.findings, []);
});

test("resume after green checks carries the blocking review findings only", () => {
  const blocking = { severity: "blocking", file: "a.js", line: 1, problem: "p", fix: "f" };
  const minor = { ...blocking, severity: "minor", file: "b.js" };
  const run = runWithLog([
    { event: "iteration", iteration: 1 },
    verify(true, []),
    { event: "review", kind: "code", review: { summary: "s", findings: [blocking, minor] } },
  ]);
  const r = resumeState(run, "fix it");
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.findings.map((f) => f.file), ["a.js"]);
});

test("resume of a passed or never-checked run has nothing to carry but the note", () => {
  assert.deepEqual(resumeState(runWithLog([]), "add dark mode"), { note: "add dark mode", failures: [], findings: [], priorIterations: 0 });
});

test("the owner's note comes right after the task, and hidden test output still never leaks", () => {
  const acc = { stage: "acceptance" as const, command: "hidden", exitCode: 1, durationMs: 1, output: "not ok 1 - ids unique\nSECRET_ASSERTION" };
  const p = fixPrompt("TASK", [acc], [], "Use crypto.randomUUID");
  assert.ok(p.indexOf("Use crypto.randomUUID") > p.indexOf("TASK"));
  assert.ok(p.indexOf("Use crypto.randomUUID") < p.indexOf("ids unique"));
  assert.doesNotMatch(p, /SECRET_ASSERTION/);
});
