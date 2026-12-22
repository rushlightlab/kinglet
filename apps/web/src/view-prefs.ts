import { isJsonObject, isString } from "./json";
import { DEFAULT_WINDOW_KEY, REFRESH_OPTIONS, WINDOWS } from "./time";
import type { RefreshKey } from "./time";

/**
 * Per-browser log explorer preferences (time window, refresh cadence, live
 * tail, follow). Stored in localStorage next to the selected project and saved
 * searches, and cleared on sign-out so a shared browser does not carry one
 * user's view settings into another's session.
 */
export const EXPLORER_PREFS_KEY = "kinglet.explorer";

export interface ExplorerPrefs {
  rangeKey: string;
  refreshKey: RefreshKey;
  live: boolean;
  follow: boolean;
}

export const DEFAULT_EXPLORER_PREFS: ExplorerPrefs = {
  rangeKey: DEFAULT_WINDOW_KEY,
  refreshKey: "off",
  live: true,
  follow: true,
};

interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isRefreshKey(value: unknown): value is RefreshKey {
  return isString(value) && REFRESH_OPTIONS.some((option) => option.key === value);
}

function isBoolean(value: unknown): value is boolean {
  return value === true || value === false;
}

/** Parses stored JSON, falling back field by field when anything is invalid. */
export function parseExplorerPrefs(raw: string | null): ExplorerPrefs {
  if (raw === null || raw === "") return { ...DEFAULT_EXPLORER_PREFS };

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_EXPLORER_PREFS };
  }

  if (!isJsonObject(value)) return { ...DEFAULT_EXPLORER_PREFS };

  return {
    rangeKey:
      isString(value.rangeKey) && WINDOWS.has(value.rangeKey) ? value.rangeKey : DEFAULT_WINDOW_KEY,
    refreshKey: isRefreshKey(value.refreshKey) ? value.refreshKey : "off",
    live: isBoolean(value.live) ? value.live : true,
    follow: isBoolean(value.follow) ? value.follow : true,
  };
}

export function readExplorerPrefs(storage?: PrefsStorage): ExplorerPrefs {
  try {
    const store = storage ?? localStorage;

    return parseExplorerPrefs(store.getItem(EXPLORER_PREFS_KEY));
  } catch {
    // Storage can be blocked or unavailable; defaults keep the explorer usable.
    return { ...DEFAULT_EXPLORER_PREFS };
  }
}

export function writeExplorerPrefs(prefs: ExplorerPrefs, storage?: PrefsStorage): void {
  try {
    const store = storage ?? localStorage;

    store.setItem(EXPLORER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be full or blocked; the in-memory state remains usable.
  }
}
