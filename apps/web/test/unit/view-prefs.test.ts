import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPLORER_PREFS,
  EXPLORER_PREFS_KEY,
  parseExplorerPrefs,
  readExplorerPrefs,
  writeExplorerPrefs,
} from "../../src/view-prefs";
import type { ExplorerPrefs } from "../../src/view-prefs";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));

  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

describe("explorer preferences", () => {
  it("returns defaults when nothing or invalid JSON is stored", () => {
    expect(parseExplorerPrefs(null)).toEqual(DEFAULT_EXPLORER_PREFS);
    expect(parseExplorerPrefs("")).toEqual(DEFAULT_EXPLORER_PREFS);
    expect(parseExplorerPrefs("not-json")).toEqual(DEFAULT_EXPLORER_PREFS);
    expect(parseExplorerPrefs("[]")).toEqual(DEFAULT_EXPLORER_PREFS);
  });

  it("keeps valid stored preferences", () => {
    expect(
      parseExplorerPrefs(
        JSON.stringify({ rangeKey: "6h", refreshKey: "1m", live: false, follow: false }),
      ),
    ).toEqual({ rangeKey: "6h", refreshKey: "1m", live: false, follow: false });
  });

  it("falls back field by field for unknown or missing values", () => {
    expect(
      parseExplorerPrefs(
        JSON.stringify({ rangeKey: "99y", refreshKey: "2s", live: "yes", follow: 0 }),
      ),
    ).toEqual(DEFAULT_EXPLORER_PREFS);

    expect(
      parseExplorerPrefs(JSON.stringify({ rangeKey: "15m", live: false, extra: "ignored" })),
    ).toEqual({ rangeKey: "15m", refreshKey: "off", live: false, follow: true });
  });

  it("round-trips through storage and tolerates failing storage", () => {
    const storage = memoryStorage();
    const prefs: ExplorerPrefs = { rangeKey: "1d", refreshKey: "5m", live: false, follow: true };

    writeExplorerPrefs(prefs, storage);

    expect(storage.getItem(EXPLORER_PREFS_KEY)).toBe(JSON.stringify(prefs));
    expect(readExplorerPrefs(storage)).toEqual(prefs);

    const broken = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("full");
      },
    };

    expect(readExplorerPrefs(broken)).toEqual(DEFAULT_EXPLORER_PREFS);
    expect(() => writeExplorerPrefs(prefs, broken)).not.toThrow();
  });
});
