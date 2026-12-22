import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ONBOARDING_DIR, ONBOARDING_STATE_PATH } from "./state";

export interface ServerState {
  tempDir?: string;
  apiPid?: number;
  scriptPid?: number;
}

export interface OnboardingServer {
  baseURL: string;
  close(): Promise<void>;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverScript = path.join(repoRoot, "scripts", "e2e-server.mjs");

export function processAlive(pid: number | undefined): boolean {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

export function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });

    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

export async function waitForExit(pid: number | undefined, timeoutMs: number): Promise<void> {
  if (pid === undefined) return;

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!processAlive(pid)) return;

    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function readServerState(statePath: string): ServerState | null {
  try {
    const raw = fs.readFileSync(statePath, "utf8");

    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStringAddress(value: net.AddressInfo | string): value is string {
  return typeof value === "string";
}

async function reserveLoopbackPort(): Promise<number> {
  const server = net.createServer();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();

  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });

  if (address === null || isStringAddress(address)) {
    throw new Error("onboarding server: could not reserve a loopback TCP port");
  }

  return address.port;
}

/**
 * Starts a fresh Kinglet server with no admin env vars and a brand-new SQLite
 * database so each onboarding test attempt (including Playwright retries) gets
 * a clean first-run state.
 */
export async function startOnboardingServer(): Promise<OnboardingServer> {
  const port = await reserveLoopbackPort();
  const baseURL = `http://127.0.0.1:${port}`;
  let stderr = "";

  const child = spawn(process.execPath, [serverScript], {
    cwd: repoRoot,
    env: {
      ...process.env,
      KINGLET_E2E_PORT: String(port),
      KINGLET_E2E_STATE_DIR: ONBOARDING_DIR,
      KINGLET_E2E_ADMIN_EMAIL: "",
      KINGLET_E2E_ADMIN_PASSWORD: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  // Drain stdout so the child never blocks on a full pipe buffer.
  child.stdout?.resume();
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;

    if (stderr.length > 8_000) stderr = stderr.slice(-8_000);
  });

  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;

    closed = true;

    const state = readServerState(ONBOARDING_STATE_PATH);
    const rootPid = state?.scriptPid ?? child.pid;

    if (rootPid !== undefined) killProcessTree(rootPid);
    else if (state?.apiPid !== undefined) killProcessTree(state.apiPid);

    await waitForExit(child.pid, 5_000);
    await waitForExit(state?.scriptPid, 5_000);
    await waitForExit(state?.apiPid, 5_000);

    if (state?.tempDir !== undefined) {
      fs.rmSync(state.tempDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }

    fs.rmSync(ONBOARDING_DIR, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  };

  const deadline = Date.now() + 90_000;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      await close();
      throw new Error(`onboarding server exited early (code=${child.exitCode}):\n${stderr.trim()}`);
    }

    try {
      const response = await fetch(`${baseURL}/healthz`);

      if (response.ok) return { baseURL, close };
    } catch {
      // Still booting.
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  await close();
  throw new Error(`timed out waiting for onboarding server at ${baseURL}:\n${stderr.trim()}`);
}
