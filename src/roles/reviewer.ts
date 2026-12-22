import { z } from "zod";
import type { RoleSpec } from "./agent.js";

export const FindingSchema = z.object({
  severity: z.enum(["blocking", "minor"]),
  file: z.string(),
  line: z.number().int().nullable(),
  problem: z.string(),
  fix: z.string(),
});
export const ReviewSchema = z.object({
  summary: z.string(),
  findings: z.array(FindingSchema),
});
export type Finding = z.infer<typeof FindingSchema>;
export type Review = z.infer<typeof ReviewSchema>;

// Hand-written JSON Schema (sent to the model) mirroring ReviewSchema (used to validate).
const REVIEW_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "findings"],
  properties: {
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "file", "line", "problem", "fix"],
        properties: {
          severity: { type: "string", enum: ["blocking", "minor"] },
          file: { type: "string" },
          line: { type: ["integer", "null"] },
          problem: { type: "string" },
          fix: { type: "string" },
        },
      },
    },
  },
};

const SEVERITY_RULES = `Severity rules (strict, this decides whether the build loops again):
- "blocking": the code is wrong for the task, crashes, loses data, has a security hole, or a test is fake or skipped.
- "minor": style, naming, structure, nice-to-have improvements, anything you would merely mention in a review.
If unsure, it is minor. An empty findings list is a valid and good answer.`;

export const reviewer: RoleSpec = {
  name: "reviewer",
  systemPrompt: `You are the Code Reviewer in an autonomous build loop. You cannot edit files.
Review the diff against the task. Read surrounding files when the diff alone is not enough.
Check: does it do what the task asks, edge cases, error handling, security, and whether the tests really test the behaviour.
${SEVERITY_RULES}`,
  allowedTools: ["Read(./**)", "Glob", "Grep"],
  maxTurns: 20,
  outputSchema: REVIEW_JSON_SCHEMA,
};

export const uiReviewer: RoleSpec = {
  name: "ui-reviewer",
  systemPrompt: `You are the UI Reviewer in an autonomous build loop. You cannot edit files.
Look at the screenshots (desktop and mobile) with the Read tool and judge them against the task.
Check: broken or empty states, overflow and clipping at mobile width, unreadable contrast, misalignment, missing required UI.
Use "file" for the screenshot name or the source file you suspect.
${SEVERITY_RULES}`,
  allowedTools: ["Read(./**)", "Glob", "Grep"],
  maxTurns: 12,
  outputSchema: REVIEW_JSON_SCHEMA,
};

const MAX_DIFF_CHARS = 60_000;

export function reviewPrompt(task: string, diff: string): string {
  const clipped = diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n\n[diff truncated: read the files directly]` : diff;
  return `Task:\n${task}\n\nDiff of this task's changes:\n\`\`\`diff\n${clipped || "(empty diff)"}\n\`\`\``;
}

export function uiReviewPrompt(task: string, screenshots: string[]): string {
  return `Task:\n${task}\n\nScreenshots of the running app:\n${screenshots.map((s) => `- ${s}`).join("\n")}`;
}

// A reviewer that crashed or returned malformed JSON must not pass or fail the build
// silently: the orchestrator logs it as a review error and moves on (non-blocking).
export function parseReview(output: unknown): Review | null {
  const parsed = ReviewSchema.safeParse(output);
  return parsed.success ? parsed.data : null;
}

export const blocking = (r: Review | null): Finding[] => r?.findings.filter((f) => f.severity === "blocking") ?? [];
