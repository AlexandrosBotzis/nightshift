import { z } from "zod";
import { parseContract } from "../contract.js";
import type { RoleSpec } from "../roles/agent.js";

// Intake, stage 1: turn a one-line idea into a buildable task, a contract and hidden tests.
// v1 scope: Node.js projects (plain JS/ESM, no runtime dependencies), hidden tests on node:test.

export const TEST_FILE = /^[a-z0-9][\w-]*\.test\.mjs$/;

export const DraftSchema = z.object({
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+){0,4}$/, "kebab-case, 1-5 words"),
  title: z.string().min(3).max(120),
  task: z.string().min(80),
  contract: z.string().min(10),
  tests: z
    .array(z.object({ file: z.string().regex(TEST_FILE, "a name like behaviour.test.mjs"), content: z.string().min(40) }))
    .min(1)
    .max(3),
  assumptions: z.array(z.string()).max(8),
});
export type Draft = z.infer<typeof DraftSchema>;

const DRAFT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "title", "task", "contract", "tests", "assumptions"],
  properties: {
    name: { type: "string", description: "kebab-case folder name, 1-5 words, e.g. habit-tracker" },
    title: { type: "string", description: "one-line title" },
    task: { type: "string", description: "the full task for the builder, in Markdown" },
    contract: { type: "string", description: "contract.yaml content" },
    tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["file", "content"],
        properties: { file: { type: "string" }, content: { type: "string" } },
      },
    },
    assumptions: { type: "array", items: { type: "string" }, description: "decisions you made that the idea did not specify" },
  },
};

export const drafter: RoleSpec = {
  name: "intake",
  systemPrompt: `You are the Intake agent of an autonomous build harness. You turn a short product idea into three things:
1. A precise TASK for a builder agent (Markdown).
2. A CONTRACT (YAML) of shell commands that decide pass/fail.
3. HIDDEN ACCEPTANCE TESTS the builder will never see.

Scope (v1): a small Node.js project, plain JavaScript ES modules, no runtime dependencies (Node standard library only). Web apps are allowed: static HTML/CSS/JS served by a tiny node:http server.

THE TASK must:
- Say what it does in plain words, then a "Structure" section naming the exact files, exports, function signatures, CLI usage or HTTP routes the tests will use. Tests may only rely on what the task names.
- Require package.json with "type": "module", a "test" script running node --test, and unit tests in test/.
- For web apps: server.js using node:http, listening on the PORT env var (default 4173), serving index.html and the JS files with correct content types.

THE CONTRACT must be YAML with exactly these keys as relevant:
setup: [npm install --no-audit --no-fund --ignore-scripts]
build: [node --check <each JS file the task names>]
checks: [npm test]
acceptance: ['node --test "$NIGHTSHIFT_ACCEPTANCE_DIR"/*.test.mjs']
and for web apps also: has_ui: true, run: PORT=4173 npm start, url: http://localhost:4173

THE HIDDEN TESTS (1-3 files, 6-12 tests in total):
- Use node:test and node:assert/strict. They run with the project folder as the working directory (process.cwd()); import project modules via pathToFileURL(join(process.cwd(), "<file>")).href.
- Test OBSERVABLE BEHAVIOUR through the interfaces the task names. NEVER assume how something is implemented: not whether HTML is static or rendered by JavaScript, not exact error message wording, not internal data layout, not ordering unless the task states it.
- Check behaviour a careful reader of the task would agree is required, including edge cases the idea implies (empty input, duplicates, limits, invalid data). If you test an edge case, the task must make it reasonable; do not invent hidden requirements.
- Give every test a name that describes the behaviour in plain words: the fixer only ever sees failing test NAMES.
- For servers: start server.js with child_process on a free port (e.g. 4199) via the PORT env var, wait until it responds, stop it in after().
- No network access beyond localhost. No timing-sensitive assertions.

Also list the assumptions you made where the idea was vague (e.g. "cards are saved in localStorage").
Keep the project small: something one builder can finish in one sitting.`,
  allowedTools: [],
  maxTurns: 4,
  outputSchema: DRAFT_JSON_SCHEMA,
};

export const draftPrompt = (idea: string) => `Idea:\n${idea.trim()}`;

/** Validate the agent's draft; returns problems a human can read, or none. */
export function checkDraft(output: unknown): { draft?: Draft; problems: string[] } {
  const parsed = DraftSchema.safeParse(output);
  if (!parsed.success) return { problems: parsed.error.issues.map((i) => `${i.path.join(".") || "draft"}: ${i.message}`) };
  const draft = parsed.data;
  const problems: string[] = [];
  try {
    const c = parseContract(draft.contract);
    if (c.acceptance.length === 0) problems.push("contract: no acceptance command, so the hidden tests would never run");
  } catch (err) {
    problems.push(`contract: ${err instanceof Error ? err.message : String(err)}`);
  }
  const files = draft.tests.map((t) => t.file);
  if (new Set(files).size !== files.length) problems.push("tests: two files with the same name");
  return { draft, problems };
}
