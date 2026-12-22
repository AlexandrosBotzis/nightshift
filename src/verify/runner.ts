import { spawn } from "node:child_process";
import type { Contract } from "../contract.js";

export type Stage = "setup" | "build" | "checks" | "acceptance";

export interface CommandResult {
  stage: Stage;
  command: string;
  exitCode: number | null; // null = killed by timeout
  output: string; // head + tail, so it fits in a fixer prompt and the log
  durationMs: number;
  // Names of failing tests, read from the FULL output while it streams, so a long
  // assertion dump can never push them out of the kept head/tail.
  failedTests?: string[];
}

export interface VerifyResult {
  passed: boolean;
  results: CommandResult[];
  failures: CommandResult[];
}

// Keep the start (where most runners print the first error) and the end (summary).
const HEAD_CHARS = 2000;
const TAIL_CHARS = 4000;

// Failing-test lines from common runners: TAP / node --test, pytest, jest/vitest.
const FAILED_TEST_PATTERNS = [/^\s*not ok \d+ - (.+)$/, /^FAILED \S+::(\S+)/, /^\s*[✕×] (.+?)(?: \(\d+ ?ms\))?$/];
const MAX_FAILED_TESTS = 20;

export function failedTestNames(output: string): string[] {
  const names = new Set<string>();
  for (const line of output.split("\n")) {
    for (const re of FAILED_TEST_PATTERNS) {
      const m = line.match(re);
      if (m) names.add(m[1].trim());
    }
    if (names.size >= MAX_FAILED_TESTS) break;
  }
  return [...names];
}

/** Collects command output: full-stream test-name scan, plus a bounded head and tail. */
export class OutputCapture {
  private head = "";
  private tail = "";
  private total = 0;
  private partial = "";
  private names = new Set<string>();

  push(chunk: string): void {
    this.total += chunk.length;
    if (this.head.length < HEAD_CHARS) this.head += chunk.slice(0, HEAD_CHARS - this.head.length);
    this.tail = (this.tail + chunk).slice(-TAIL_CHARS);
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop() ?? "";
    for (const line of lines) this.scan(line);
  }

  private scan(line: string): void {
    if (this.names.size >= MAX_FAILED_TESTS) return;
    for (const name of failedTestNames(line)) this.names.add(name);
  }

  text(): string {
    if (this.total <= HEAD_CHARS + TAIL_CHARS) return this.head + this.tail.slice(-(this.total - this.head.length));
    return `${this.head}\n\n[… ${this.total - HEAD_CHARS - TAIL_CHARS} characters omitted …]\n\n${this.tail}`;
  }

  failedTests(): string[] {
    if (this.partial) this.scan(this.partial), (this.partial = "");
    return [...this.names];
  }
}

function runCommand(stage: Stage, command: string, cwd: string, timeoutMs: number, env: Record<string, string>): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    // NODE_TEST_CONTEXT leaks in when the harness itself runs under `node --test`; a nested
    // `node --test` then reports to that parent and exits 0, so every check would silently pass.
    const { NODE_TEST_CONTEXT: _leak, ...clean } = process.env;
    const child = spawn(command, { cwd, shell: true, env: { ...clean, CI: "1", ...env } });
    const out = new OutputCapture();
    child.stdout.on("data", (c: Buffer) => out.push(c.toString()));
    child.stderr.on("data", (c: Buffer) => out.push(c.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const failedTests = out.failedTests();
      resolve({
        stage,
        command,
        exitCode: signal ? null : code,
        output: signal ? `${out.text()}\n[killed after ${timeoutMs}ms]` : out.text(),
        durationMs: Date.now() - started,
        ...(failedTests.length ? { failedTests } : {}),
      });
    });
  });
}

// Deterministic verification. Exit codes decide; no agent is asked whether it is done.
// Stops at the first failing stage: later stages are meaningless if the build is broken.
export async function verify(
  contract: Contract,
  cwd: string,
  stages: Stage[] = ["build", "checks", "acceptance"],
  timeoutMs = 10 * 60_000,
  env: Record<string, string> = {},
): Promise<VerifyResult> {
  const results: CommandResult[] = [];
  for (const stage of stages) {
    for (const command of contract[stage]) {
      results.push(await runCommand(stage, command, cwd, timeoutMs, env));
    }
    if (results.some((r) => r.exitCode !== 0)) break;
  }
  const failures = results.filter((r) => r.exitCode !== 0);
  return { passed: failures.length === 0, results, failures };
}

// Stable identity of a failure set, used by the no-progress guard. Includes WHICH tests fail:
// fixing one test while another starts failing is progress, not the same failure twice.
export function failureSignature(v: VerifyResult): string {
  return v.failures
    .map((f) => `${f.stage}:${f.command}:${f.exitCode}:${(f.failedTests ?? []).slice().sort().join(",")}`)
    .sort()
    .join("|");
}
