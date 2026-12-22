// Hidden acceptance tests: never shown to the builder.
// They check behaviour the task implies (standard Markdown links, resolution
// relative to the file) rather than restating the task's bullet points.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = process.cwd();

function check(files, target) {
  const dir = mkdtempSync(join(tmpdir(), "mdlinks-acc-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  // Run from the repo, so a checker that resolves against cwd instead of the file fails.
  const r = spawnSync("npx", ["tsx", join(repo, "src/cli.ts"), join(dir, target)], { cwd: repo, encoding: "utf8" });
  return { code: r.status, out: r.stdout };
}

test("link with a title is checked by its path only", () => {
  const r = check({ "a.md": '[x](b.md "The B file")\n', "b.md": "" }, "a.md");
  assert.equal(r.code, 0, r.out);
});

test("parent-relative links resolve against the file's directory", () => {
  const r = check({ "docs/a.md": "[up](../root.md)\n", "root.md": "" }, "docs/a.md");
  assert.equal(r.code, 0, r.out);
});

test("broken link is reported and exits 1", () => {
  const r = check({ "a.md": "[gone](nope.md) and [ok](https://example.com)\n" }, "a.md");
  assert.equal(r.code, 1);
  assert.match(r.out, /nope\.md/);
  assert.doesNotMatch(r.out, /example\.com/);
});

test("reference-style link definitions are checked", () => {
  const r = check({ "a.md": "See [the guide][g].\n\n[g]: missing-guide.md\n" }, "a.md");
  assert.equal(r.code, 1);
  assert.match(r.out, /missing-guide\.md/);
});

test("links inside code blocks and inline code are ignored", () => {
  const md = "Use `[x](inline.md)` like this:\n\n```md\n[y](fenced.md)\n```\n";
  const r = check({ "a.md": md }, "a.md");
  assert.equal(r.code, 0, r.out);
});
