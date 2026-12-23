import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ZodError } from "zod";
import { parseContract } from "./contract.js";
import type { RunMeta } from "./orchestrator.js";
import { previewOf, proxy, startPreview, stopPreview } from "./preview.js";
import { TEST_FILE } from "./intake/drafter.js";
import { writeDraftMeta, type DraftMeta } from "./intake/intake.js";

const ROOT = resolve(import.meta.dirname, "..");
const WORKSPACE = join(ROOT, "workspace");
const CLI = join(ROOT, "src/cli.ts");
const UI = join(ROOT, "ui/index.html");
const PORT = Number(process.env.NIGHTSHIFT_PORT ?? 4400);
const REMOTE_PORT = Number(process.env.NIGHTSHIFT_REMOTE_PORT ?? 4410);
// Both listeners bind to localhost only: this server starts agents that run code.
// Phones reach it solely through Tailscale Serve, which proxies to REMOTE_PORT.
const HOST = "127.0.0.1";
const ID = /^[\w.-]+$/;
const MAX_BODY = 1_000_000;
// "Try the app": local proxy for this Mac, identity-checked proxy for the phone (Tailscale :8443).
const PREVIEW_PORT = Number(process.env.NIGHTSHIFT_PREVIEW_PORT ?? 4420);
const PREVIEW_REMOTE_PORT = Number(process.env.NIGHTSHIFT_PREVIEW_REMOTE_PORT ?? 4421);
const PREVIEW_TS_PORT = 8443;

// The link to show depends on where the dashboard is being viewed from.
function previewUrl(req: IncomingMessage): string {
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
  return /\.ts\.net$/i.test(host) ? `https://${host}:${PREVIEW_TS_PORT}/` : `http://127.0.0.1:${PREVIEW_PORT}/`;
}

async function startPreviewFor(id: string): Promise<void> {
  const meta = readMeta(id);
  if (meta.status !== "passed") throw new HttpError(409, "only a run that passed can be opened");
  const contract = parseContract(readText(join(WORKSPACE, id, "contract.yaml")) ?? "");
  if (!contract.has_ui || !contract.run || !contract.url) throw new HttpError(400, "this run has no app to open (no has_ui, run and url in its contract)");
  try {
    await startPreview(id, join(WORKSPACE, id, "repo"), contract.run, contract.url);
  } catch (err) {
    throw new HttpError(409, `could not start the app: ${err instanceof Error ? err.message : err}`);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

// A "running" run whose process is gone crashed without writing its outcome (e.g. machine slept, kill -9).
function readMeta(id: string): (RunMeta & { status: string }) | { id: string; status: "unknown" } {
  const text = readText(join(WORKSPACE, id, "meta.json"));
  if (!text) return { id, status: "unknown" };
  const meta = JSON.parse(text) as RunMeta;
  return meta.status === "running" && !alive(meta.pid) ? { ...meta, status: "crashed" } : meta;
}

function listRuns() {
  if (!existsSync(WORKSPACE)) return [];
  return readdirSync(WORKSPACE, { withFileTypes: true })
    .filter((d) => d.isDirectory() && ID.test(d.name))
    .map((d) => {
      const meta = readMeta(d.name);
      const task = readText(join(WORKSPACE, d.name, "task.md"));
      return {
        ...meta,
        title: task?.split("\n").find((l) => l.trim())?.slice(0, 160) ?? null,
        lastEvent: meta.status === "running" ? lastEvent(d.name) : null,
      };
    })
    // Folder names are not dates any more: newest first by the start time in meta.json.
    .sort((a, b) => ("startedAt" in b ? b.startedAt : 0) - ("startedAt" in a ? a.startedAt : 0));
}

// Just enough of the newest log event to show a live phase in the list. No agent text.
function lastEvent(id: string) {
  const lines = (readText(join(WORKSPACE, id, "log.jsonl")) ?? "").trimEnd().split("\n");
  try {
    const { event, role, kind, passed, iteration } = JSON.parse(lines[lines.length - 1]);
    return { event, role, kind, passed, iteration };
  } catch {
    return null;
  }
}

function runDetail(id: string) {
  const dir = join(WORKSPACE, id);
  if (!existsSync(dir)) return null;
  const log = readText(join(dir, "log.jsonl")) ?? "";
  return {
    meta: readMeta(id),
    task: readText(join(dir, "task.md")),
    contract: readText(join(dir, "contract.yaml")),
    report: readText(join(dir, "REPORT.md")),
    repo: join(dir, "repo"),
    events: log.split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    preview: previewOf(id),
  };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function positive(value: unknown, name: string): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${name} must be a positive number`);
  return String(n);
}

// Start the CLI detached so a run outlives the UI server. The CLI owns the run's state.
async function startRun(body: any): Promise<{ started: true }> {
  if (typeof body?.task !== "string" || !body.task.trim()) throw new HttpError(400, "task is required");
  if (typeof body?.contract !== "string") throw new HttpError(400, "contract is required");
  let contract;
  try {
    contract = parseContract(body.contract);
  } catch (err) {
    const issues = err instanceof ZodError ? err.issues.map((i) => `${i.path.join(".") || "contract"}: ${i.message}`).join("\n") : String(err);
    throw new HttpError(400, `invalid contract\n${issues}`);
  }
  // Hidden tests come only from an example folder; the browser never uploads test code.
  const acceptance = typeof body.example === "string" && ID.test(body.example) ? join(ROOT, "examples", body.example, "acceptance") : null;
  const hasHidden = !!acceptance && existsSync(acceptance);
  if (contract.acceptance.length > 0 && !hasHidden) {
    throw new HttpError(400, "contract has acceptance commands but no hidden tests: start from an example that has an acceptance/ folder, or remove `acceptance`");
  }
  const args = [
    "--budget", positive(body.budget ?? 10, "budget"),
    "--max-iterations", positive(body.maxIterations ?? 4, "maxIterations"),
    "--hours", positive(body.hours ?? 8, "hours"),
    ...(contract.acceptance.length > 0 ? ["--acceptance", acceptance!] : []),
    // Started from an example: name the folder after it (workspace/kanban-board-7f3a).
    ...(hasHidden || (typeof body.example === "string" && ID.test(body.example) && existsSync(join(ROOT, "examples", body.example)))
      ? ["--name", body.example] : []),
  ];
  const tmp = mkdtempSync(join(tmpdir(), "nightshift-"));
  writeFileSync(join(tmp, "task.md"), body.task);
  writeFileSync(join(tmp, "contract.yaml"), body.contract);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI, "run", "--contract", join(tmp, "contract.yaml"), "--task", `@${join(tmp, "task.md")}`, ...args],
    { cwd: ROOT, detached: true, stdio: "ignore" },
  );
  child.unref();
  return { started: true };
}

const MAX_NOTE = 4000;

// Continue a finished run with the owner's instructions. Same detached-CLI model as startRun.
function resumeRun(id: string, body: any): { resumed: true } {
  const meta = readMeta(id);
  if (meta.status === "unknown") throw new HttpError(404, "no such run, or it has no status record");
  if (meta.status === "running") throw new HttpError(409, "run is still running; stop it first");
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!note) throw new HttpError(400, "write what the fixer should do");
  if (note.length > MAX_NOTE) throw new HttpError(400, `instructions are too long (max ${MAX_NOTE} characters)`);
  const rounds = Number(positive(body.rounds ?? 2, "rounds"));
  const budget = Number(positive(body.budget ?? 1, "budget"));
  if (!Number.isInteger(rounds) || rounds > 10) throw new HttpError(400, "rounds must be a whole number from 1 to 10");
  if (budget > 50) throw new HttpError(400, "extra budget can be at most $50 per continue");

  const tmp = mkdtempSync(join(tmpdir(), "nightshift-"));
  writeFileSync(join(tmp, "note.md"), note);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI, "resume", "--id", id, "--note", `@${join(tmp, "note.md")}`, "--rounds", String(rounds), "--budget", String(budget)],
    { cwd: ROOT, detached: true, stdio: "ignore" },
  );
  child.unref();
  return { resumed: true };
}

// ---------- Intake drafts: idea -> drafted task, contract, hidden tests, tested tests ----------
const DRAFTS = join(ROOT, "drafts");
const MAX_IDEA = 4000;

const spawnCli = (args: string[]) =>
  spawn(process.execPath, ["--import", "tsx", CLI, ...args], { cwd: ROOT, detached: true, stdio: "ignore" }).unref();

function readDraft(id: string): (DraftMeta & { status: string }) | null {
  const text = readText(join(DRAFTS, id, "meta.json"));
  if (!text) return null;
  const meta = JSON.parse(text) as DraftMeta;
  const busy = meta.status === "drafting" || meta.status === "reference" || meta.status === "mutants";
  return busy && !alive(meta.pid) ? { ...meta, status: "failed", error: meta.error ?? "the intake process ended unexpectedly" } : meta;
}

function listDrafts() {
  if (!existsSync(DRAFTS)) return [];
  return readdirSync(DRAFTS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && ID.test(d.name))
    .map((d) => readDraft(d.name))
    .filter((m): m is NonNullable<typeof m> => !!m && m.status !== "approved")
    .map((m) => ({ ...m, idea: readText(join(DRAFTS, m.id, "idea.md"))?.trim().slice(0, 160) ?? "" }))
    .sort((a, b) => b.startedAt - a.startedAt);
}

function draftDetail(id: string) {
  const meta = readDraft(id);
  if (!meta) return null;
  const dir = join(DRAFTS, id);
  const accDir = join(dir, "acceptance");
  const report = readText(join(dir, "report.json"));
  const info = readText(join(dir, "draft.json"));
  return {
    meta,
    idea: readText(join(dir, "idea.md")),
    task: readText(join(dir, "task.md")),
    contract: readText(join(dir, "contract.yaml")),
    assumptions: info ? (JSON.parse(info).assumptions ?? []) : [],
    tests: existsSync(accDir) ? readdirSync(accDir).filter((f) => TEST_FILE.test(f)).map((file) => ({ file, content: readText(join(accDir, file)) })) : [],
    report: report ? JSON.parse(report) : null,
    events: (readText(join(dir, "log.jsonl")) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
  };
}

function startIntake(body: any): { started: true } {
  const idea = typeof body?.idea === "string" ? body.idea.trim() : "";
  if (idea.length < 10) throw new HttpError(400, "describe the idea in a sentence or two");
  if (idea.length > MAX_IDEA) throw new HttpError(400, `the idea is too long (max ${MAX_IDEA} characters)`);
  const budget = Number(positive(body.budget ?? 2, "budget"));
  if (budget > 10) throw new HttpError(400, "an intake can spend at most $10");
  const tmp = mkdtempSync(join(tmpdir(), "nightshift-"));
  writeFileSync(join(tmp, "idea.md"), idea);
  spawnCli(["intake", "--idea", `@${join(tmp, "idea.md")}`, "--budget", String(budget)]);
  return { started: true };
}

// Edits after the checks: the report may no longer apply, so the draft says so.
function editDraft(id: string, body: any): { saved: true } {
  const meta = readDraft(id);
  if (!meta) throw new HttpError(404, "no such draft");
  if (meta.status !== "ready") throw new HttpError(409, "only a finished draft can be edited");
  const dir = join(DRAFTS, id);
  if (typeof body?.task === "string") {
    if (body.task.trim().length < 40) throw new HttpError(400, "the task is too short");
    writeFileSync(join(dir, "task.md"), body.task.trim() + "\n");
  }
  if (typeof body?.contract === "string") {
    let contract;
    try {
      contract = parseContract(body.contract);
    } catch (err) {
      const issues = err instanceof ZodError ? err.issues.map((i) => `${i.path.join(".") || "contract"}: ${i.message}`).join("\n") : String(err);
      throw new HttpError(400, `invalid contract\n${issues}`);
    }
    if (contract.acceptance.length === 0) throw new HttpError(400, "the contract needs the acceptance command, or the hidden tests never run");
    writeFileSync(join(dir, "contract.yaml"), body.contract.trim() + "\n");
  }
  writeDraftMeta(dir, { edited: true } as Partial<DraftMeta>);
  return { saved: true };
}

function approveDraft(id: string, body: any): { started: true } {
  const meta = readDraft(id);
  if (!meta) throw new HttpError(404, "no such draft");
  if (meta.status !== "ready") throw new HttpError(409, "the draft is not ready to approve");
  const dir = join(DRAFTS, id);
  spawnCli([
    "run",
    "--contract", join(dir, "contract.yaml"),
    "--task", `@${join(dir, "task.md")}`,
    "--acceptance", join(dir, "acceptance"),
    "--name", meta.name ?? "idea",
    "--budget", positive(body?.budget ?? 3, "budget"),
    "--max-iterations", positive(body?.maxIterations ?? 4, "maxIterations"),
    "--hours", positive(body?.hours ?? 8, "hours"),
  ]);
  writeDraftMeta(dir, { status: "approved", endedAt: Date.now() });
  return { started: true };
}

function stopDraft(id: string): { stopped: true } {
  const meta = readDraft(id);
  if (!meta || !["drafting", "reference", "mutants"].includes(meta.status)) throw new HttpError(409, "this draft is not being worked on");
  process.kill(-meta.pid, "SIGTERM");
  return { stopped: true };
}

function stopRun(id: string): { stopped: boolean } {
  const meta = readMeta(id);
  if (meta.status !== "running" || !("pid" in meta)) throw new HttpError(409, "run is not running");
  // Negative pid = the whole process group, so the agent subprocess stops too.
  process.kill(-meta.pid, "SIGTERM");
  return { stopped: true };
}

function examples() {
  const dir = join(ROOT, "examples");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({
      name: d.name,
      task: readText(join(dir, d.name, "task.md")) ?? "",
      contract: readText(join(dir, d.name, "contract.yaml")) ?? "",
      hiddenTests: existsSync(join(dir, d.name, "acceptance")),
    }));
}

// Screenshots for the UI: workspace/<id>/screens/iter-<n>/<desktop|mobile>.png, nothing else.
const SCREEN = /^iter-\d+$/;
const SHOT = /^(desktop|mobile)\.png$/;
function screenshot(id: string, iter: string, file: string): Buffer {
  if (!SCREEN.test(iter) || !SHOT.test(file)) throw new HttpError(404, "not found");
  const path = join(WORKSPACE, id, "screens", iter, file);
  if (!existsSync(path)) throw new HttpError(404, "not found");
  return readFileSync(path);
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json"): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { pathname } = new URL(req.url ?? "/", "http://x");
  const parts = pathname.split("/").filter(Boolean);

  if (req.method === "GET" && pathname === "/") return send(res, 200, readFileSync(UI, "utf8"), "text/html; charset=utf-8");
  if (parts[0] !== "api") throw new HttpError(404, "not found");

  // Reject cross-site form posts: a page on another origin must not start agents.
  if (req.method === "POST" && req.headers["content-type"] !== "application/json") throw new HttpError(415, "JSON only");

  if (req.method === "GET" && pathname === "/api/runs") return send(res, 200, listRuns());
  if (req.method === "GET" && pathname === "/api/examples") return send(res, 200, examples());
  if (req.method === "GET" && pathname === "/api/drafts") return send(res, 200, listDrafts());
  if (req.method === "POST" && pathname === "/api/drafts") return send(res, 202, startIntake(await readBody(req)));
  if (parts[1] === "drafts" && parts[2] && ID.test(parts[2])) {
    const did = parts[2];
    if (req.method === "GET" && parts.length === 3) {
      const detail = draftDetail(did);
      return detail ? send(res, 200, detail) : send(res, 404, { error: "no such draft" });
    }
    if (req.method === "PUT" && parts.length === 3) return send(res, 200, editDraft(did, await readBody(req)));
    if (req.method === "POST" && parts[3] === "approve") return send(res, 202, approveDraft(did, await readBody(req)));
    if (req.method === "POST" && parts[3] === "stop") return send(res, 200, stopDraft(did));
  }
  if (req.method === "POST" && pathname === "/api/runs") return send(res, 202, await startRun(await readBody(req)));
  if (req.method === "POST" && pathname === "/api/preview/stop") {
    stopPreview();
    return send(res, 200, { running: false });
  }

  const id = parts[2];
  if (parts[1] === "runs" && id && ID.test(id)) {
    if (req.method === "GET" && parts.length === 3) {
      const detail = runDetail(id);
      return detail ? send(res, 200, { ...detail, previewUrl: previewUrl(req) }) : send(res, 404, { error: "no such run" });
    }
    if (req.method === "POST" && parts[3] === "preview") {
      await startPreviewFor(id);
      return send(res, 200, { running: true, url: previewUrl(req) });
    }
    if (req.method === "POST" && parts[3] === "stop") return send(res, 200, stopRun(id));
    if (req.method === "POST" && parts[3] === "resume") return send(res, 202, resumeRun(id, await readBody(req)));
    if (req.method === "GET" && parts[3] === "screens" && parts.length === 6) {
      return send(res, 200, screenshot(id, parts[4], parts[5]), "image/png");
    }
  }
  throw new HttpError(404, "not found");
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  route(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    send(res, status, { error: err instanceof Error ? err.message : String(err) });
  });
}

// Local listeners answer only to their own address. A web page that rebinds its domain to
// 127.0.0.1 (DNS rebinding) still sends its own Host header, so it gets 403 (threat model T-09).
const onlyLocalHost = (port: number, next: (req: IncomingMessage, res: ServerResponse) => void) => {
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  return (req: IncomingMessage, res: ServerResponse) => {
    if (!allowed.has(String(req.headers.host ?? "").toLowerCase())) return send(res, 403, { error: "forbidden host" });
    next(req, res);
  };
};

// Local listener: the browser on this Mac.
createServer(onlyLocalHost(PORT, handle)).listen(PORT, HOST, () => console.log(`nightshift ui: http://${HOST}:${PORT}`));

// Remote listener: the only port `tailscale serve` points at (see scripts/remote.sh).
// Tailscale Serve sets Tailscale-User-Login and strips client-sent copies; Funnel (public)
// requests carry no identity. So: no header, or someone else's login = 403. Fails closed.
const ALLOWED_USER = process.env.NIGHTSHIFT_ALLOWED_USER?.trim().toLowerCase();
const onlyOwner = (next: (req: IncomingMessage, res: ServerResponse) => void) => (req: IncomingMessage, res: ServerResponse) => {
  const login = String(req.headers["tailscale-user-login"] ?? "").toLowerCase();
  if (login !== ALLOWED_USER) return send(res, 403, { error: "forbidden" });
  next(req, res);
};
if (ALLOWED_USER) {
  createServer(onlyOwner(handle)).listen(REMOTE_PORT, HOST, () => console.log(`nightshift remote (tailscale only, ${ALLOWED_USER}): http://${HOST}:${REMOTE_PORT}`));
}

// "Try the app" proxies: same split as the dashboard. Local for this Mac; identity-checked for the phone.
createServer(onlyLocalHost(PREVIEW_PORT, proxy)).listen(PREVIEW_PORT, HOST, () => console.log(`app preview: http://${HOST}:${PREVIEW_PORT}`));
if (ALLOWED_USER) {
  createServer(onlyOwner(proxy)).listen(PREVIEW_REMOTE_PORT, HOST, () => console.log(`app preview remote (tailscale :${PREVIEW_TS_PORT}): http://${HOST}:${PREVIEW_REMOTE_PORT}`));
}
