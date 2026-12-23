import { childEnv } from "../env.js";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Uses the installed Chrome instead of downloading a Playwright browser.
const CHROME = process.env.NIGHTSHIFT_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, isMobile: false },
  { name: "mobile", width: 390, height: 844, isMobile: true },
] as const;

export interface Screens {
  ok: boolean;
  files: string[];
  error?: string;
}

export async function waitForUrl(url: string, app: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) throw new Error(`app exited with code ${app.exitCode} before ${url} came up`);
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not respond within ${timeoutMs / 1000}s`);
}

// Start the app, screenshot it at desktop and mobile width, always stop it again.
export async function captureScreens(runCommand: string, url: string, cwd: string, outDir: string): Promise<Screens> {
  if (!existsSync(CHROME)) return { ok: false, files: [], error: `Chrome not found at ${CHROME} (set NIGHTSHIFT_CHROME)` };
  mkdirSync(outDir, { recursive: true });

  // Own process group, so stopping it also stops whatever the run script spawns (vite, next, ...).
  const app = spawn(runCommand, { cwd, shell: true, detached: true, stdio: "ignore", env: childEnv() });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true }).catch((err) => err as Error);
  try {
    if (browser instanceof Error) throw browser;
    await waitForUrl(url, app, 60_000);
    const files: string[] = [];
    for (const vp of VIEWPORTS) {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, deviceScaleFactor: 1 });
      await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
      const file = join(outDir, `${vp.name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      files.push(file);
      await page.close();
    }
    return { ok: true, files };
  } catch (err) {
    return { ok: false, files: [], error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (!(browser instanceof Error)) await browser.close();
    try {
      if (app.pid) process.kill(-app.pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
}
