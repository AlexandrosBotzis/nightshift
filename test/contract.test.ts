import { test } from "node:test";
import assert from "node:assert/strict";
import { parseContract } from "../src/contract.js";

test("parses a minimal contract with defaults", () => {
  const c = parseContract("checks: [npm test]");
  assert.deepEqual(c.checks, ["npm test"]);
  assert.deepEqual(c.setup, []);
  assert.equal(c.has_ui, false);
});

test("rejects a contract with nothing to verify", () => {
  assert.throws(() => parseContract("setup: [npm ci]"));
  assert.throws(() => parseContract(""));
});

test("has_ui requires a run command", () => {
  assert.throws(() => parseContract("checks: [x]\nhas_ui: true"));
  assert.throws(() => parseContract("checks: [x]\nhas_ui: true\nrun: npm start"));
  assert.doesNotThrow(() => parseContract("checks: [x]\nhas_ui: true\nrun: npm start\nurl: http://localhost:4173"));
});

test("rejects unknown keys (typos must not silently skip checks)", () => {
  assert.throws(() => parseContract("chekcs: [npm test]\nbuild: [x]"));
});
