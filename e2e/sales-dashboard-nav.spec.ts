import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/password";
import { createRescheduleRequest, getOpenRequestsSummary, type RawRescheduleInput } from "../src/lib/rescheduleRequests";

// Coverage for the small sidebar/sales-dashboard navigation change: the
// Sales dashboard's "Open Requests" tile renamed to "Reschedule Requests"
// (same /sales/reschedules link); two new Business Tools direct links
// (Lead Pipeline, Staff Directory); and a new Management "Reschedule
// Requests" link with a live open-count badge. All three are gated on the
// SAME access rules the target pages already enforce (Admin always;
// Service Manager only once actually granted Sales department access) —
// no new permission is created by this change. Fixtures only, tagged with
// a unique run id and removed in afterAll.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "shar@mamascleaningcrew.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "change-this-immediately";
const RUN_ID = Date.now().toString();
const MANAGER_EMAIL = `nav-sales-manager-${RUN_ID}@example.com`;
const MANAGER_PASSWORD = "Test-Password-123!";

const prisma = new PrismaClient();

async function loginAs(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

async function logout(page: Page) {
  await page.evaluate(() => fetch("/logout", { method: "POST" }));
}

function validRescheduleInput(overrides: Partial<RawRescheduleInput> = {}): RawRescheduleInput {
  return {
    name: `Nav E2E Customer ${RUN_ID}`,
    email: `nav-reschedule-${RUN_ID}-${Math.random().toString(36).slice(2)}@example.com`,
    phone: "",
    address: "",
    note: "",
    currentAppointmentDate: "2026-12-15",
    type: "MOVE_KEEP_SCHEDULE",
    arrivalWindow: "FLEXIBLE",
    frequency: "",
    chosenOptionDate: "",
    chosenOptionBlock: "",
    chosenOptionFeedMonthId: "",
    preferredDateText: "No preference, any weekday morning",
    ...overrides,
  };
}

test.describe.serial("Sales dashboard + sidebar navigation (rename, Business Tools links, Reschedule Requests badge)", () => {
  let managerId: string;
  let createdRescheduleRequestIds: string[] = [];

  test.beforeAll(async () => {
    const manager = await prisma.user.create({
      data: {
        email: MANAGER_EMAIL,
        name: `Nav Sales Manager ${RUN_ID}`,
        role: "SERVICE_MANAGER",
        passwordHash: await hashPassword(MANAGER_PASSWORD),
        mustSetPassword: false,
        active: true,
        // Deliberately no SALES DepartmentAccess grant yet — proves the new
        // links/badge stay hidden until this role actually has the access
        // their target pages already require, same as every other grant.
      },
    });
    managerId = manager.id;
  });

  test.afterAll(async () => {
    await prisma.rescheduleRequest.deleteMany({ where: { id: { in: createdRescheduleRequestIds } } });
    await prisma.departmentAccess.deleteMany({ where: { userId: managerId } });
    await prisma.user.delete({ where: { id: managerId } });
    await prisma.$disconnect();
  });

  test("Sales dashboard tile is renamed to 'Reschedule Requests' and still opens /sales/reschedules", async ({ page }) => {
    await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/sales");
    await page.waitForLoadState("networkidle");

    await expect(page.getByText("Open Requests")).toHaveCount(0);
    const tile = page.locator('[data-testid="open-requests-card"]', { hasText: "Reschedule Requests" });
    await expect(tile).toBeVisible();
    await tile.click();
    await page.waitForURL(/\/sales\/reschedules/);
    await expect(page.locator("h1")).toContainText("Reschedule Requests");
  });

  test("Admin: Business Tools shows Lead Pipeline and Staff Directory, both working; Management shows Reschedule Requests with the live open count", async ({ page }) => {
    const before = await getOpenRequestsSummary();
    const created = await createRescheduleRequest(validRescheduleInput());
    if (created.ok) createdRescheduleRequestIds.push(created.id);
    const after = await getOpenRequestsSummary();
    expect(after.count).toBe(before.count + 1);

    await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const sidebar = page.locator('[data-testid="desktop-sidebar"]');
    const leadPipelineLink = sidebar.getByRole("link", { name: "Lead Pipeline" });
    const staffDirectoryLink = sidebar.getByRole("link", { name: "Staff Directory" });
    await expect(leadPipelineLink).toBeVisible();
    await expect(staffDirectoryLink).toBeVisible();

    await leadPipelineLink.click();
    await page.waitForURL(/\/sales\/leads/);
    await expect(page.locator("h1")).toContainText("Lead Pipeline");

    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await staffDirectoryLink.click();
    await page.waitForURL(/\/staff$/);
    await expect(page.getByText("Total Staff")).toBeVisible();

    await page.goto("/");
    await page.waitForLoadState("networkidle");
    const rescheduleLink = sidebar.getByRole("link", { name: "Reschedule Requests" });
    await expect(rescheduleLink).toBeVisible();
    await expect(rescheduleLink).toContainText(String(after.count));

    // Pre-existing Business Tools / Management items are unaffected.
    await expect(sidebar.getByRole("link", { name: "Financials" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Pricing Calculator" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Pending Approvals" })).toBeVisible();
  });

  test("Service Manager without Sales access sees neither Lead Pipeline nor Reschedule Requests, but does see Staff Directory (role-based, not a new grant)", async ({ page }) => {
    await loginAs(page, MANAGER_EMAIL, MANAGER_PASSWORD);
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const sidebar = page.locator('[data-testid="desktop-sidebar"]');
    await expect(sidebar.getByRole("link", { name: "Lead Pipeline" })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Reschedule Requests" })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Staff Directory" })).toBeVisible();

    // Server-side confirmation this isn't just a hidden-but-reachable link —
    // she's actually redirected away from both Sales-gated pages too.
    await page.goto("/sales/leads");
    await expect(page).toHaveURL(/^(?!.*\/sales\/leads).*$/);
    await page.goto("/sales/reschedules");
    await expect(page).toHaveURL(/^(?!.*\/sales\/reschedules).*$/);
    await logout(page);
  });

  test("Granting Sales department access surfaces both links and the correct badge count for the Service Manager", async ({ page }) => {
    await prisma.departmentAccess.create({ data: { userId: managerId, department: "SALES", canEdit: false } });
    const summary = await getOpenRequestsSummary();

    await loginAs(page, MANAGER_EMAIL, MANAGER_PASSWORD);
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const sidebar = page.locator('[data-testid="desktop-sidebar"]');
    await expect(sidebar.getByRole("link", { name: "Lead Pipeline" })).toBeVisible();
    const rescheduleLink = sidebar.getByRole("link", { name: "Reschedule Requests" });
    await expect(rescheduleLink).toBeVisible();
    await expect(rescheduleLink).toContainText(String(summary.count));

    await page.goto("/sales/leads");
    await expect(page).toHaveURL(/\/sales\/leads/);
    await page.goto("/sales/reschedules");
    await expect(page).toHaveURL(/\/sales\/reschedules/);
  });
});
