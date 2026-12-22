import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContract } from "../src/contract.js";
import { checkDraft } from "../src/intake/drafter.js";
import { verdictOf } from "../src/intake/intake.js";
import { parseMutants, runMutant, type Mutant } from "../src/intake/mutants.js";

const goodDraft = {
  name: "word-counter",
  title: "Count words in a file",
  task: "Build a CLI that counts words. ".repeat(5),
  contract: "checks: [npm test]\nacceptance: ['node --test \"$NIGHTSHIFT_ACCEPTANCE_DIR\"/*.test.mjs']",
  tests: [{ file: "count.test.mjs", content: "import { test } from 'node:test'; test('x', () => {});" }],
  assumptions: [],
};

test("checkDraft accepts a valid draft", () => {
  const r = checkDraft(goodDraft);
  assert.deepEqual(r.problems, []);
  assert.equal(r.draft?.name, "word-counter");
});

test("checkDraft rejects a contract that would never run the hidden tests", () => {
  const r = checkDraft({ ...goodDraft, contract: "checks: [npm test]" });
  assert.match(r.problems.join(), /no acceptance command/);
});

test("checkDraft rejects bad names, unsafe test file names and broken contracts", () => {
  assert.ok(checkDraft({ ...goodDraft, name: "Word Counter!" }).problems.length);
  assert.ok(checkDraft({ ...goodDraft, tests: [{ file: "../escape.test.mjs", content: goodDraft.tests[0].content }] }).problems.length);
  assert.ok(checkDraft({ ...goodDraft, contract: "chekcs: [x]" }).problems.length);
});

test("verdict: disputed if the reference fails, trusted only with enough bugs caught", () => {
  assert.equal(verdictOf(false, 9, 9), "disputed");
  assert.equal(verdictOf(true, 7, 10), "trusted");
  assert.equal(verdictOf(true, 6, 10), "weak");
  assert.equal(verdictOf(true, 2, 2), "weak"); // too few applied to judge
});

test("parseMutants drops malformed output and duplicate ids", () => {
  assert.deepEqual(parseMutants({ nope: 1 }), []);
  const m = { id: "a-bug", description: "breaks a thing", file: "src/x.js", find: "a", replace: "b" };
  assert.equal(parseMutants({ mutants: [m, m] }).length, 1);
});

// A tiny real project: add() and a hidden test that only checks positive numbers.
function project() {
  const repo = mkdtempSync(join(tmpdir(), "ns-ref-"));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "package.json"), '{"type":"module"}');
  writeFileSync(join(repo, "src/math.js"), "export const add = (a, b) => a + b;\nexport const isEven = (n) => n % 2 === 0;\n");
  const hidden = mkdtempSync(join(tmpdir(), "ns-acc-"));
  writeFileSync(
    join(hidden, "math.test.mjs"),
    `import { test } from "node:test"; import assert from "node:assert/strict";
import { join } from "node:path"; import { pathToFileURL } from "node:url";
const m = await import(pathToFileURL(join(process.cwd(), "src/math.js")).href);
test("adds two numbers", () => assert.equal(m.add(2, 3), 5));\n`,
  );
  return { repo, hidden, contract: parseContract(`acceptance: ['node --test "$NIGHTSHIFT_ACCEPTANCE_DIR"/*.test.mjs']`) };
}
const mutant = (over: Partial<Mutant>): Mutant => ({ id: "m", description: "a planted bug", file: "src/math.js", find: "a + b", replace: "a - b", ...over });

test("a planted bug the tests check is caught, with the failing test named", async () => {
  const { repo, hidden, contract } = project();
  const r = await runMutant(mutant({}), repo, contract, hidden);
  assert.equal(r.outcome, "caught");
  assert.deepEqual(r.failedTests, ["adds two numbers"]);
  assert.match(readFileSync(join(repo, "src/math.js"), "utf8"), /a \+ b/, "the reference itself must stay untouched");
});

test("a planted bug the tests do not check is reported as missed", async () => {
  const { repo, hidden, contract } = project();
  const r = await runMutant(mutant({ find: "n % 2 === 0", replace: "n % 2 === 1" }), repo, contract, hidden);
  assert.equal(r.outcome, "missed");
});

test("unsafe or impossible edits are skipped, never applied", async () => {
  const { repo, hidden, contract } = project();
  const cases: Partial<Mutant>[] = [
    { find: "not in the file" },
    { find: "export const" }, // appears twice
    { file: "../outside.js" },
    { file: "test/math.test.js" },
    { file: "package.json", find: "module" },
    { replace: "a + b" }, // no change
  ];
  for (const c of cases) assert.equal((await runMutant(mutant(c), repo, contract, hidden)).outcome, "skipped", JSON.stringify(c));
});
