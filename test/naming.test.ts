import { test } from "node:test";
import assert from "node:assert/strict";
import { buildId, slugify } from "../src/naming.js";

test("slugify takes the first words of the task, without filler or markdown", () => {
  assert.equal(slugify("Build a Node.js + TypeScript CLI, `mdlinks`, that checks links"), "node-js-typescript-cli");
  assert.equal(slugify("Build a small kanban board web app"), "small-kanban-board-web");
  assert.equal(slugify("\n\n  Fix the login bug\nmore text"), "fix-the-login-bug");
});

test("slugify falls back when nothing usable is left", () => {
  assert.equal(slugify(""), "build");
  assert.equal(slugify("!!! ???"), "build");
});

test("buildId uses the example name when given and adds a 4-char suffix", () => {
  const id = buildId({ name: "kanban-board", task: "anything" }, () => false);
  assert.match(id, /^kanban-board-[0-9a-f]{4}$/);
});

test("buildId never returns a name that is taken", () => {
  const taken = new Set<string>();
  for (let i = 0; i < 50; i++) taken.add(buildId({ task: "same task" }, (id) => taken.has(id)));
  assert.equal(taken.size, 50);
});
