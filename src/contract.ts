import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";

// The verification contract: the commands that decide pass/fail for a run.
// Plain command lists (not plugins) are what let one harness handle any stack.
const Commands = z.array(z.string().min(1)).default([]);

export const ContractSchema = z.object({
  setup: Commands,
  build: Commands,
  checks: Commands,
  // Run by the orchestrator only. The hidden test files are exposed to these commands
  // as $NIGHTSHIFT_ACCEPTANCE_DIR; the builder can neither read them nor see this output.
  acceptance: Commands,
  // UI review: the orchestrator starts `run`, waits for `url`, and screenshots it.
  has_ui: z.boolean().default(false),
  run: z.string().optional(),
  url: z.string().url().optional(),
}).strict().refine(
  (c) => c.build.length + c.checks.length + c.acceptance.length > 0,
  { message: "contract needs at least one build, checks or acceptance command" },
).refine(
  (c) => !c.has_ui || (!!c.run && !!c.url),
  { message: "has_ui: true requires `run` (start command) and `url` (page to screenshot)" },
);

export type Contract = z.infer<typeof ContractSchema>;

export function parseContract(text: string): Contract {
  return ContractSchema.parse(parse(text) ?? {});
}

export async function loadContract(path: string): Promise<Contract> {
  return parseContract(await readFile(path, "utf8"));
}
