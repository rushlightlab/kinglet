import { expect, test } from "@playwright/test";

test("log view preferences survive a reload and clear on sign-out", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Kinglet home" })).toBeVisible();

  // Time window: 6 hours.
  await page.getByRole("button", { name: /last 1h/ }).click();
  await page.getByRole("button", { name: "6 hr", exact: true }).click();
  await expect(page.getByRole("button", { name: /last 6h/ })).toBeVisible();

  // Refresh cadence: 1 minute.
  await page.getByRole("button", { name: /last 6h/ }).click();
  await page.getByRole("button", { name: "1 min", exact: true }).click();
  await page.getByRole("button", { name: "cancel", exact: true }).click();

  // Pause follow first (it disables itself once live is off), then live tail.
  await page.getByRole("switch", { name: "follow", exact: true }).click();
  await page.getByRole("switch", { name: "live", exact: true }).click();

  await expect(page.getByRole("switch", { name: "follow", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(page.getByRole("switch", { name: "live", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  await page.reload();

  await expect(page.getByRole("button", { name: /last 6h/ })).toBeVisible();
  await expect(page.getByRole("switch", { name: "live", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(page.getByRole("switch", { name: "follow", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  await page.getByRole("button", { name: /last 6h/ }).click();
  await expect(page.getByRole("button", { name: "1 min", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "cancel", exact: true }).click();

  const stored = await page.evaluate(() => localStorage.getItem("kinglet.explorer"));

  expect(JSON.parse(stored ?? "null")).toEqual({
    rangeKey: "6h",
    refreshKey: "1m",
    live: false,
    follow: false,
  });

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();

  expect(await page.evaluate(() => localStorage.getItem("kinglet.explorer"))).toBeNull();
});
