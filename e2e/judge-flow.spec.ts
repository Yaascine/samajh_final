import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const adminUsername = process.env.E2E_ADMIN_USERNAME;
const adminPassword = process.env.E2E_ADMIN_PASSWORD;

async function login(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const material = results.violations.filter((row) =>
    row.impact === "serious" || row.impact === "critical"
  );
  const compact = material.map((row) => ({
    id: row.id,
    impact: row.impact,
    targets: row.nodes.map((node) => node.target.join(" > ")),
  }));
  expect(compact, JSON.stringify(compact, null, 2)).toEqual([]);
}

test.beforeEach(() => {
  test.skip(!adminUsername || !adminPassword, "Set E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD.");
});

test("administrator system status is interactive and accessible", async ({ page }) => {
  await login(page, adminUsername!, adminPassword!);
  await expect(page).toHaveURL(/\/admin$/);
  await page.getByRole("link", { name: "System" }).click();
  await expect(page.getByRole("heading", { name: "Local system controls" })).toBeVisible();
  await expect(page.getByText("Frontend", { exact: true })).toBeVisible();
  await expect(page.getByText("Database", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry health checks" }).click();
  await expectNoSeriousAxeViolations(page);
  await page.screenshot({ path: ".artifacts/browser-qa/admin-system-desktop.png", fullPage: true });
});

test("first-login teacher reaches demo session on desktop and mobile", async ({ page }) => {
  await login(page, adminUsername!, adminPassword!);
  await expect(page).toHaveURL(/\/admin$/);
  const suffix = Date.now().toString(36);
  const username = `e2e-${suffix}`;
  const temporaryPassword = `temporary-${suffix}-pass`;
  const permanentPassword = `permanent-${suffix}-pass`;
  const created = await page.evaluate(async (payload) => {
    const response = await fetch("/api/admin/users", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return response.status;
  }, {
      display_name: "Browser QA Teacher",
      username,
      school_name: "Local Judge School",
      preferred_language: "en",
      password: temporaryPassword,
  });
  expect(created).toBe(201);
  await page.getByRole("button", { name: "Log out" }).click();

  await login(page, username, temporaryPassword);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText("Change the temporary password before continuing.", { exact: true })).toBeVisible();
  await page.getByLabel("Current password").fill(temporaryPassword);
  await page.getByLabel("New password").fill(permanentPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Understand today's class" })).toBeVisible();
  await page.getByRole("button", { name: "Launch Demo Mode" }).click();
  await expect(page).toHaveURL(/\/sessions\/\d+$/);
  await expect(page.getByRole("heading", { name: "Session workspace" })).toBeVisible();
  await expectNoSeriousAxeViolations(page);
  await page.screenshot({ path: ".artifacts/browser-qa/session-desktop.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
  await expectNoSeriousAxeViolations(page);
  await page.screenshot({ path: ".artifacts/browser-qa/session-mobile-390x844.png", fullPage: true });
});
