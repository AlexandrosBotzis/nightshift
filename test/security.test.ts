import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseContract } from "../src/contract.js";
import { childEnv } from "../src/env.js";
import { hashDir, TamperError, verify } from "../src/verify/runner.js";

function hiddenTests(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-sealed-"));
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "a.test.mjs"), "test 1");
  writeFileSync(join(dir, "sub", "b.test.mjs"), "test 2");
  return dir;
}

test("hashDir changes when any file's content or name changes", () => {
  const dir = hiddenTests();
  const before = hashDir(dir);
  assert.equal(hashDir(dir), before);
  writeFileSync(join(dir, "sub", "b.test.mjs"), "test 2 weakened");
  assert.notEqual(hashDir(dir), before);
});

test("a check that leaves the hidden tests alone passes", async () => {
  const dir = hiddenTests();
  const v = await verify(parseContract("checks: ['true']"), tmpdir(), { stages: ["checks"], sealed: { dir, sha256: hashDir(dir) } });
  assert.equal(v.passed, true);
});

test("code under test that rewrites a hidden test stops the run", async () => {
  const dir = hiddenTests();
  const sealed = { dir, sha256: hashDir(dir) };
  const contract = parseContract(`checks: ['echo "test.skip()" > ${join(dir, "a.test.mjs")}']`);
  await assert.rejects(verify(contract, tmpdir(), { stages: ["checks"], sealed }), TamperError);
});

test("hidden tests changed between checks are caught before the next one runs", async () => {
  const dir = hiddenTests();
  const sealed = { dir, sha256: hashDir(dir) };
  writeFileSync(join(dir, "extra.test.mjs"), "planted");
  await assert.rejects(verify(parseContract("checks: ['true']"), tmpdir(), { stages: ["checks"], sealed }), /changed before/);
});

test("checks run without the owner's secrets, with install scripts off", async () => {
  process.env.NIGHTSHIFT_TEST_SECRET = "s3cret";
  try {
    const v = await verify(parseContract(`checks: ['env']`), tmpdir(), { stages: ["checks"] });
    const out = v.results[0].output;
    assert.doesNotMatch(out, /s3cret/);
    assert.match(out, /npm_config_ignore_scripts=true/);
    assert.match(out, /^PATH=/m);
  } finally {
    delete process.env.NIGHTSHIFT_TEST_SECRET;
  }
});

test("childEnv passes only the allowlist plus explicit extras", () => {
  process.env.GITHUB_TOKEN_FOR_TEST = "ghp_x";
  try {
    const env = childEnv({ NIGHTSHIFT_ACCEPTANCE_DIR: "/x" });
    assert.equal(env.GITHUB_TOKEN_FOR_TEST, undefined);
    assert.equal(env.NIGHTSHIFT_ACCEPTANCE_DIR, "/x");
    assert.equal(env.CI, "1");
  } finally {
    delete process.env.GITHUB_TOKEN_FOR_TEST;
  }
});
