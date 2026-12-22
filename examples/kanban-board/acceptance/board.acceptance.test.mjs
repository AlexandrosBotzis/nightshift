// Hidden acceptance tests: never shown to the builder.
// They check behaviour a working kanban board implies, beyond the task's bullet points.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.cwd();
const board = await import(pathToFileURL(join(repo, "src/board.js")).href);
const all = (b) => [...b.columns.todo, ...b.columns.doing, ...b.columns.done];

test("blank titles do not create cards", () => {
  let b = board.createBoard();
  for (const title of ["", "   ", "\n\t"]) {
    try { b = board.addCard(b, title); } catch { /* rejecting by throwing is fine too */ }
  }
  assert.equal(all(b).length, 0);
});

test("titles are trimmed", () => {
  const b = board.addCard(board.createBoard(), "  Write docs  ");
  assert.equal(b.columns.todo[0].title, "Write docs");
});

test("card ids stay unique after deleting and adding", () => {
  let b = board.createBoard();
  b = board.addCard(b, "a");
  b = board.addCard(b, "b");
  b = board.deleteCard(b, b.columns.todo[0].id);
  b = board.addCard(b, "c");
  const ids = all(b).map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`);
});

test("moving past the first or last column keeps the card where it is", () => {
  let b = board.addCard(board.createBoard(), "edge");
  const id = b.columns.todo[0].id;
  b = board.moveCard(b, id, "left");
  assert.equal(b.columns.todo.length, 1);
  b = board.moveCard(board.moveCard(board.moveCard(b, id, "right"), id, "right"), id, "right");
  assert.equal(b.columns.done.length, 1);
  assert.equal(all(b).length, 1);
});

test("functions never mutate the board they are given", () => {
  const start = board.addCard(board.createBoard(), "keep");
  const snapshot = JSON.stringify(start);
  const id = start.columns.todo[0].id;
  board.addCard(start, "other");
  board.moveCard(start, id, "right");
  board.deleteCard(start, id);
  assert.equal(JSON.stringify(start), snapshot);
});

test("corrupted saved data loads as an empty board instead of crashing", () => {
  for (const text of ["{oops", "null", '{"columns":42}', ""]) {
    let b;
    assert.doesNotThrow(() => { b = board.deserialize(text); }, `deserialize(${JSON.stringify(text)}) threw`);
    assert.deepEqual(b.columns, { todo: [], doing: [], done: [] });
  }
});

test("serialize and deserialize round-trip", () => {
  let b = board.addCard(board.addCard(board.createBoard(), "one"), "two");
  b = board.moveCard(b, b.columns.todo[0].id, "right");
  assert.deepEqual(board.deserialize(board.serialize(b)), b);
});

// ---- the static server ----
const PORT = 4199;
const server = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
after(() => server.kill());

async function get(path) {
  for (let i = 0; i < 50; i++) {
    try { return await fetch(`http://127.0.0.1:${PORT}${path}`); } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error("server did not start on PORT");
}

// Columns may be in the HTML or rendered by JavaScript, so look in the page and in the
// scripts it loads (plus their direct imports). No browser needed.
async function pageAndScripts() {
  const res = await get("/");
  assert.equal(res.status, 200, "GET / should return the page");
  const html = await res.text();
  const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => new URL(m[1], "http://x/").pathname);
  const texts = [html];
  const seen = new Set();
  const load = async (path, depth) => {
    if (seen.has(path) || depth > 1) return;
    seen.add(path);
    const r = await get(path);
    if (r.status !== 200) return;
    const js = await r.text();
    texts.push(js);
    for (const m of js.matchAll(/(?:import|from)\s*["'](\.{1,2}\/[^"']+)["']/g)) await load(new URL(m[1], `http://x${path}`).pathname, depth + 1);
  };
  for (const src of srcs) await load(src, 0);
  return texts.join("\n");
}

test("the page shows all three columns", async () => {
  const text = await pageAndScripts();
  for (const name of ["To do", "In progress", "Done"]) assert.match(text, new RegExp(name, "i"), `"${name}" is not in the page or its scripts`);
});

test("ES modules are served with a JavaScript content type (browsers refuse them otherwise)", async () => {
  const res = await get("/src/board.js");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /javascript/);
});

test("the server does not serve files outside the project folder", async () => {
  // Climb far enough to reach / from any project folder depth.
  for (const path of [`/${"..%2f".repeat(20)}etc%2fpasswd`, `/${"%2e%2e%2f".repeat(20)}etc/passwd`]) {
    const body = await (await get(path)).text();
    assert.doesNotMatch(body, /root:/, `${path} leaked a file outside the project`);
  }
});

test("missing files return 404", async () => {
  assert.equal((await get("/no-such-file.js")).status, 404);
});
