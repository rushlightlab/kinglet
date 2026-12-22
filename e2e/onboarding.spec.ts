import { expect, test } from "@playwright/test";
import { startOnboardingServer } from "./support/onboarding-server";

const SETUP_EMAIL = "first-admin@example.test";
const SETUP_PASSWORD = "FirstAdminPass123!";

// Each attempt starts its own unconfigured server and fresh database, so CI
// retries always exercise first-run setup cleanly.
test.use({ storageState: { cookies: [], origins: [] } });

test("first boot onboards the administrator, then shows the normal login", async ({ page }) => {
  const server = await startOnboardingServer();

  try {
    await page.goto(server.baseURL);

    await expect(page.getByText("No administrator exists yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create administrator" })).toBeVisible();
    await expect(page.getByText("admin-password.txt")).toHaveCount(0);

    await page.getByLabel("email").fill(SETUP_EMAIL);
    await page.getByLabel("name").fill("First Admin");
    await page.getByLabel("password", { exact: true }).fill(SETUP_PASSWORD);
    await page.getByLabel("confirm password").fill("DifferentPass123!");
    await expect(page.getByText("passwords don't match").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Create administrator" })).toBeDisabled();

    await page.getByLabel("confirm password").fill(SETUP_PASSWORD);
    await expect(page.getByRole("button", { name: "Create administrator" })).toBeEnabled();
    await page.getByRole("button", { name: "Create administrator" }).click();

    await expect(page.getByRole("link", { name: "Kinglet home" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Current project" })).toBeVisible();

    // Setup stays closed after a reload now that an administrator exists.
    await page.reload();
    await expect(page.getByRole("link", { name: "Kinglet home" })).toBeVisible();

    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText("No administrator yet?")).toHaveCount(0);
    await expect(page.getByText("admin-password.txt")).toHaveCount(0);

    await page.getByLabel("email").fill(SETUP_EMAIL);
    await page.getByLabel("password", { exact: true }).fill(SETUP_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByRole("link", { name: "Kinglet home" })).toBeVisible();
  } finally {
    await server.close();
  }
});
