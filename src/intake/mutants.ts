import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import { z } from "zod";
import type { Contract } from "../contract.js";
import type { RoleSpec } from "../roles/agent.js";
import { hashDir, verify } from "../verify/runner.js";

// Intake, stage 3: plant realistic bugs in the reference build and see whether the hidden tests
// catch them. A test suite that passes a correct build AND catches planted bugs is worth trusting.

export const MutantSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  description: z.string().min(8).max(200),
  file: z.string().min(1),
  find: z.string().min(1),
  replace: z.string(),
});
export type Mutant = z.infer<typeof MutantSchema>;
const MutantsSchema = z.object({ mutants: z.array(MutantSchema).min(1).max(12) });

const MUTANTS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["mutants"],
  properties: {
    mutants: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "description", "file", "find", "replace"],
        properties: {
          id: { type: "string", description: "kebab-case, e.g. allow-blank-title" },
          description: { type: "string", description: "the behaviour this bug breaks, in plain words" },
          file: { type: "string", description: "path relative to the project root" },
          find: { type: "string", description: "exact text that appears in the file once" },
          replace: { type: "string", description: "the buggy replacement" },
        },
      },
    },
  },
};

export const mutator: RoleSpec = {
  name: "mutator",
  systemPrompt: `You plant bugs to test a test suite. You cannot edit files: you only propose edits.
Read the project and the task, then propose 6-10 realistic bugs a hurried developer could write, each one breaking a behaviour the TASK requires.
Rules:
- Each bug is ONE exact text replacement: "find" must be copied exactly from the file and appear in it once; "replace" is the buggy version.
- Break behaviour, not syntax: the code must still load and run. No deleting whole files, no crashes on import.
- Cover different behaviours from the task (validation, edge cases, persistence, error handling, HTTP status codes), not ten variations of one.
- Only touch source files of the project, never tests, package.json or lockfiles.
- Describe each bug as the behaviour it breaks, in plain words.`,
  allowedTools: ["Read(./**)", "Glob", "Grep"],
  maxTurns: 16,
  outputSchema: MUTANTS_JSON_SCHEMA,
};

export const mutantPrompt = (task: string) => `Task the project implements:\n${task}\n\nPropose the bugs.`;

export function parseMutants(output: unknown): Mutant[] {
  const parsed = MutantsSchema.safeParse(output);
  if (!parsed.success) return [];
  const seen = new Set<string>();
  return parsed.data.mutants.filter((m) => !seen.has(m.id) && seen.add(m.id));
}

export interface MutantResult {
  id: string;
  description: string;
  /** caught = hidden tests failed on the bug; missed = they all passed; skipped = could not apply. */
  outcome: "caught" | "missed" | "skipped";
  failedTests?: string[];
  reason?: string;
}

const isTestOrMeta = (file: string) => /(^|\/)(test|tests|__tests__)\//.test(file) || /\.test\.[cm]?[jt]s$/.test(file) || /(^|\/)(package(-lock)?\.json|\.gitignore)$/.test(file);

/** Apply one mutant to a throwaway copy of the reference and run only the acceptance stage. */
export async function runMutant(m: Mutant, referenceRepo: string, contract: Contract, acceptanceDir: string): Promise<MutantResult> {
  const base = { id: m.id, description: m.description };
  const rel = normalize(m.file).replace(/^(\.\/)+/, "");
  if (rel.startsWith("..") || rel.startsWith(sep) || isTestOrMeta(rel)) return { ...base, outcome: "skipped", reason: "not a project source file" };
  const source = join(referenceRepo, rel);
  if (!existsSync(source)) return { ...base, outcome: "skipped", reason: `no file ${rel}` };
  const text = readFileSync(source, "utf8");
  const at = text.indexOf(m.find);
  if (at < 0) return { ...base, outcome: "skipped", reason: "the text to change was not found" };
  if (text.indexOf(m.find, at + 1) >= 0) return { ...base, outcome: "skipped", reason: "the text to change appears more than once" };
  if (m.find === m.replace) return { ...base, outcome: "skipped", reason: "the change does nothing" };

  const copy = mkdtempSync(join(tmpdir(), "nightshift-mutant-"));
  try {
    cpSync(referenceRepo, copy, { recursive: true });
    writeFileSync(join(copy, rel), text.slice(0, at) + m.replace + text.slice(at + m.find.length));
    const v = await verify(contract, copy, {
      stages: ["acceptance"],
      timeoutMs: 3 * 60_000,
      env: { NIGHTSHIFT_ACCEPTANCE_DIR: acceptanceDir },
      sealed: { dir: acceptanceDir, sha256: hashDir(acceptanceDir) },
    });
    const failed = v.failures.flatMap((f) => f.failedTests ?? []);
    return v.passed ? { ...base, outcome: "missed" } : { ...base, outcome: "caught", failedTests: failed };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
