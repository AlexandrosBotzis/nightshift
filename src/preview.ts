import { childEnv } from "./env.js";
import { spawn, type ChildProcess } from "node:child_process";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { waitForUrl } from "./verify/screens.js";

// "Try the app": run one finished build's app and reverse-proxy it, so a phone can open it over
// Tailscale. One preview at a time; it stops when replaced, when idle, or when the dashboard exits.
// Note: this runs agent-written code on the host, unsandboxed, exactly like the checks do.

export const PREVIEW_IDLE_MS = 30 * 60_000;
const START_TIMEOUT_MS = 30_000;

interface Preview {
  id: string;
  child: ChildProcess;
  target: URL;
  startedAt: number;
  lastHit: number;
}

let current: Preview | null = null;

export function previewOf(id: string) {
  return current?.id === id ? { running: true, startedAt: current.startedAt, idleStopMs: PREVIEW_IDLE_MS } : null;
}

const kill = (child: ChildProcess) => {
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM"); // whole group: npm, node, whatever it spawned
  } catch {
    // already gone
  }
};

export function stopPreview(): void {
  if (current) kill(current.child);
  current = null;
}

async function responds(url: URL): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

export async function startPreview(id: string, repo: string, runCommand: string, url: string): Promise<void> {
  stopPreview();
  const target = new URL(url);
  // If something already answers there (say, the app started by hand), the link would show the wrong app.
  if (await responds(target)) throw new Error(`port ${target.port || 80} is already in use: stop whatever runs there, then try again`);
  const child = spawn(runCommand, { cwd: repo, shell: true, detached: true, stdio: "ignore", env: childEnv() });
  try {
    await waitForUrl(url, child, START_TIMEOUT_MS);
  } catch (err) {
    kill(child);
    throw err;
  }
  current = { id, child, target, startedAt: Date.now(), lastHit: Date.now() };
  child.on("exit", () => {
    if (current?.child === child) current = null;
  });
}

// Same method, path and query, so absolute asset paths (/src/app.js) keep working.
export function proxy(req: IncomingMessage, res: ServerResponse): void {
  if (!current) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" }).end("No app is running. Start it from the Nightshift dashboard.");
    return;
  }
  current.lastHit = Date.now();
  const t = current.target;
  // Don't pass the viewer's Tailscale identity on to agent-written code.
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith("tailscale-")));
  const upstream = request(
    { host: t.hostname === "localhost" ? "127.0.0.1" : t.hostname, port: t.port || 80, method: req.method, path: req.url, headers: { ...headers, host: t.host } },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("The app is not responding. Restart it from the Nightshift dashboard.");
  });
  req.pipe(upstream);
}

setInterval(() => {
  if (current && Date.now() - current.lastHit > PREVIEW_IDLE_MS) stopPreview();
}, 60_000).unref();

// Never leave an orphaned app running after the dashboard stops.
process.on("exit", stopPreview);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopPreview();
    process.exit(0);
  });
}
