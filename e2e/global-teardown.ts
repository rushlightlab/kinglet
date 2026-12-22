import fs from "node:fs";
import { killProcessTree, readServerState, waitForExit } from "./support/onboarding-server";
import type { ServerState } from "./support/onboarding-server";
import { E2E_DIR, ONBOARDING_STATE_PATH, SEED_PATH, SERVER_STATE_PATH } from "./support/state";

/**
 * Playwright force-kills the webServer process on Windows, so the server
 * script cannot always run its own cleanup. Global teardown stops the API and
 * removes the temporary database directories instead.
 */
export default async function globalTeardown(): Promise<void> {
  const states: ServerState[] = [];

  for (const statePath of [SERVER_STATE_PATH, ONBOARDING_STATE_PATH]) {
    const state = readServerState(statePath);

    if (state !== null) states.push(state);
  }

  for (const state of states) {
    if (state.scriptPid !== undefined) {
      killProcessTree(state.scriptPid);
    } else if (state.apiPid !== undefined) {
      killProcessTree(state.apiPid);
    }
  }

  for (const state of states) {
    await waitForExit(state.scriptPid, 5_000);
    await waitForExit(state.apiPid, 5_000);

    if (state.tempDir !== undefined) {
      fs.rmSync(state.tempDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  }

  fs.rmSync(SEED_PATH, { force: true });
  fs.rmSync(E2E_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
