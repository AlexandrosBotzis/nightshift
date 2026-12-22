import { test } from "node:test";
import assert from "node:assert/strict";
import { blocking, parseReview } from "../src/roles/reviewer.js";
import { failedTestNames, fixPrompt } from "../src/roles/builder.js";
import type { CommandResult } from "../src/verify/runner.js";

const finding = (severity: "blocking" | "minor", file = "a.ts") => ({ severity, file, line: 3, problem: "p", fix: "f" });

test("parseReview rejects malformed output instead of guessing", () => {
  assert.equal(parseReview(undefined), null);
  assert.equal(parseReview({ summary: "x", findings: [{ severity: "critical" }] }), null);
  assert.ok(parseReview({ summary: "x", findings: [finding("minor")] }));
});

test("only blocking findings block; a failed review blocks nothing", () => {
  const r = parseReview({ summary: "x", findings: [finding("minor"), finding("blocking", "b.ts")] });
  assert.deepEqual(blocking(r).map((f) => f.file), ["b.ts"]);
  assert.deepEqual(blocking(null), []);
});

test("failedTestNames reads TAP, pytest and jest output", () => {
  assert.deepEqual(failedTestNames("ok 1 - fine\nnot ok 2 - handles refs\n"), ["handles refs"]);
  assert.deepEqual(failedTestNames("FAILED tests/test_a.py::test_refs - assert 1 == 0"), ["test_refs"]);
  assert.deepEqual(failedTestNames("  ✓ passes\n  ✕ ignores code blocks (4 ms)"), ["ignores code blocks"]);
});

test("fixPrompt never leaks hidden test output, only test names", () => {
  const secret = "AssertionError: expected exit 1, got 0 at links.acceptance.test.mjs:42 SECRET_FIXTURE";
  const acc: CommandResult = { stage: "acceptance", command: "node --test hidden", exitCode: 1, durationMs: 1, output: `not ok 4 - reference links are checked\n${secret}` };
  const p = fixPrompt("task", [acc]);
  assert.match(p, /reference links are checked/);
  assert.doesNotMatch(p, /SECRET_FIXTURE|AssertionError|links\.acceptance|node --test hidden/);
});

test("fixPrompt passes visible check output and review findings through", () => {
  const chk: CommandResult = { stage: "checks", command: "npm test", exitCode: 1, durationMs: 1, output: "boom" };
  const p = fixPrompt("task", [chk], [finding("blocking", "src/x.ts")]);
  assert.match(p, /npm test[\s\S]*boom/);
  assert.match(p, /src\/x\.ts:3/);
});
