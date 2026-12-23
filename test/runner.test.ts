import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { parseContract } from "../src/contract.js";
import { failureSignature, verify } from "../src/verify/runner.js";

test("stops at first failing stage and signs failures", async () => {
  const c = parseContract("build: ['exit 3']\nchecks: ['echo never']");
  const v = await verify(c, tmpdir());
  assert.equal(v.passed, false);
  assert.equal(v.results.length, 1);
  assert.equal(failureSignature(v), "build:exit 3:3:");
});

test("passes when all commands exit 0", async () => {
  const v = await verify(parseContract("build: ['true']\nchecks: ['echo ok']"), tmpdir());
  assert.equal(v.passed, true);
  assert.equal(failureSignature(v), "");
});

test("kills commands that exceed the timeout", async () => {
  const v = await verify(parseContract("checks: ['sleep 5']"), tmpdir(), { stages: ["checks"], timeoutMs: 200 });
  assert.equal(v.failures[0].exitCode, null);
});

test("failing test names survive a long assertion dump that the kept output cuts", async () => {
  // Reproduces the kanban run: one `not ok` line, then a huge dump pushes it out of the tail.
  const script = `console.log("ok 1 - fine"); console.log("not ok 2 - the page loads with all three columns"); console.log("x".repeat(20000)); console.log("# fail 1"); process.exitCode = 1`;
  const v = await verify(parseContract(`checks: ['node -e ${JSON.stringify(script)}']`), tmpdir(), { stages: ["checks"] });
  const f = v.failures[0];
  assert.deepEqual(f.failedTests, ["the page loads with all three columns"]);
  assert.match(f.output, /characters omitted/);
  assert.match(f.output, /# fail 1/);
  assert.ok(f.output.length < 6500);
});

test("the no-progress signature changes when different tests fail", () => {
  const sig = (names: string[]) =>
    failureSignature({ passed: false, results: [], failures: [{ stage: "acceptance", command: "t", exitCode: 1, output: "", durationMs: 0, failedTests: names }] });
  assert.notEqual(sig(["a"]), sig(["b"]));
  assert.equal(sig(["a", "b"]), sig(["b", "a"]));
});
