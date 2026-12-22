import { test } from "node:test";
import assert from "node:assert/strict";
import { remainingBudget, runStop, taskBlock, type Limits } from "../src/loop/guards.js";

const L: Limits = { budgetUsd: 5, wallClockMs: 1000, maxIterationsPerTask: 3 };

test("runStop: budget, wall clock, ok", () => {
  assert.equal(runStop(L, 5, 0, 10), "budget");
  assert.equal(runStop(L, 1, 0, 1000), "wall_clock");
  assert.equal(runStop(L, 1, 0, 999), null);
});

test("remainingBudget never negative", () => {
  assert.equal(remainingBudget(L, 7), 0);
  assert.equal(remainingBudget(L, 2), 3);
});

test("taskBlock: same failures twice is no_progress", () => {
  assert.equal(taskBlock(L, 2, ["a", "a"]), "no_progress");
  assert.equal(taskBlock(L, 2, ["a", "b"]), null);
});

test("taskBlock: iteration cap", () => {
  assert.equal(taskBlock(L, 3, ["a", "b", "c"]), "max_iterations");
});
