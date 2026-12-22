// Stop conditions. Pure functions over run state so they are unit-testable
// and so the reason a run stopped is always explicit in the report.

export interface Limits {
  budgetUsd: number;
  wallClockMs: number;
  maxIterationsPerTask: number;
}

export const DEFAULT_LIMITS: Limits = {
  budgetUsd: 10,
  wallClockMs: 8 * 60 * 60_000,
  maxIterationsPerTask: 4,
};

export type StopReason = "budget" | "wall_clock" | null;

export function runStop(limits: Limits, spentUsd: number, startedAt: number, now = Date.now()): StopReason {
  if (spentUsd >= limits.budgetUsd) return "budget";
  if (now - startedAt >= limits.wallClockMs) return "wall_clock";
  return null;
}

export function remainingBudget(limits: Limits, spentUsd: number): number {
  return Math.max(0, limits.budgetUsd - spentUsd);
}

export type TaskBlock = "max_iterations" | "no_progress" | null;

// signatures: failure signature per verify attempt for this task, oldest first.
// Same failures twice in a row means the fixer is not moving the needle.
export function taskBlock(limits: Limits, iteration: number, signatures: string[]): TaskBlock {
  const n = signatures.length;
  if (n >= 2 && signatures[n - 1] !== "" && signatures[n - 1] === signatures[n - 2]) return "no_progress";
  if (iteration >= limits.maxIterationsPerTask) return "max_iterations";
  return null;
}
