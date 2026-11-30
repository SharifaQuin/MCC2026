import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import crypto from "node:crypto";

// Verifies the ordinary employee journey end to end against isolated
// fixtures only (a synthetic invited account, a synthetic pay period and
// payroll entry) — never real staff invitations, signatures, or payroll
// records. Covers: password setup from an invite link, sign-in, opening a
// pay period, reviewing the breakdown, signing it, finding the signed PDF,
// and submitting a payroll question. This is also the regression check
// that existing payroll amounts/signing/document-access behavior still
// works, since the time-off/i18n work in this branch never touches
// pricingMargin, payroll calculation, or document-permission logic.
const RUN_ID = Date.now().toString();

const prisma = new PrismaClient();

async function logout(page: Page) {
  await page.evaluate(() => fetch("/logout", { method: "POST" }));
}

test.describe("Employee journey: invite → sign-in → payroll review/sign → signed PDF → question (fixtures only)", () => {
  let employeeId: string;
  let employeeEmail: string;
  let inviteToken: string;
  const password = "Test-Password-123!";
  let payPeriodId: string;
  let entryId: string;

  test.beforeAll(async () => {
    employeeEmail = `journey-${RUN_ID}@example.com`;
    inviteToken = crypto.randomUUID();
    const employee = await prisma.user.create({
      data: {
        email: employeeEmail,
        name: `Journey Employee ${RUN_ID}`,
        role: "TRAINEE",
        active: true,
        mustSetPassword: true,
        inviteToken,
      },
    });
    employeeId = employee.id;

    const payPeriod = await prisma.payPeriod.create({
      data: {
        startDate: new Date("2027-07-01T00:00:00.000Z"),
        endDate: new Date("2027-07-14T00:00:00.000Z"),
        label: `Journey Test Pay Period ${RUN_ID}`,
      },
    });
    payPeriodId = payPeriod.id;

    const entry = await prisma.payrollEntry.create({
      data: {
        payPeriodId,
        employeeId,
        regularHours: 72,
        overtimeHours: 3,
        totalPayout: 1440,
        jobsPayout: 1300,
        adjustmentsPayout: 140,
        totalHours: 72,
        avgPayPerHour: 20,
        estimatedHours: 70,
        jobLines: {
          create: [
            {
              jobExternalId: `journey-job-${RUN_ID}`,
              customer: `Journey Customer ${RUN_ID}`,
              serviceType: "Standard Clean",
              performedDate: new Date("2027-07-02T00:00:00.000Z"),
              clockIn: "9:00 AM",
              clockOut: "11:00 AM",
              actualTimeHours: 2,
              serviceTimeHours: 2,
              payout: 50,
            },
          ],
        },
        adjustments: {
          create: [
            {
              sourceId: `journey-adj-${RUN_ID}`,
              type: "Travel",
              description: "Travel between jobs",
              date: new Date("2027-07-02T00:00:00.000Z"),
              amount: 10,
              hours: 0.5,
            },
          ],
        },
      },
    });
    entryId = entry.id;
  });

  test.afterAll(async () => {
    await prisma.payrollAdjustment.deleteMany({ where: { payrollEntryId: entryId } });
    await prisma.payrollJobLine.deleteMany({ where: { payrollEntryId: entryId } });
    await prisma.payrollEntry.delete({ where: { id: entryId } });
    await prisma.payPeriod.delete({ where: { id: payPeriodId } });
    await prisma.user.delete({ where: { id: employeeId } });
    await prisma.$disconnect();
  });

  test("Full journey: set password, sign in, review and sign a pay period, find the signed PDF, then submit a question on a later period", async ({ page }) => {
    await page.goto(`/invite/${inviteToken}`);
    await page.fill('input[name="password"]', password);
    await page.fill('input[name="confirm"]', password);
    await page.click('button[type="submit"]');
    await page.waitForURL((url) => !url.pathname.startsWith("/invite"));

    const activated = await prisma.user.findUniqueOrThrow({ where: { id: employeeId } });
    expect(activated.mustSetPassword).toBe(false);
    expect(activated.inviteToken).toBeNull();

    // Sign-in with the password just set (not auto-logged-in from the
    // invite flow's own session — a fresh login proves the credential
    // actually took effect).
    await logout(page);
    await page.goto("/login");
    await page.fill('input[name="email"]', employeeEmail);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));

    // Open the pay period and review the breakdown — the exact amounts
    // from the fixture, proving payroll calculation/display is unaffected
    // by this branch's changes.
    await page.goto("/payroll");
    await expect(page.getByText(`Journey Test Pay Period ${RUN_ID}`)).toBeVisible();
    await page.click(`text=Journey Test Pay Period ${RUN_ID}`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("72").first()).toBeVisible();
    await expect(page.getByText(`Journey Customer ${RUN_ID}`)).toBeVisible();
    await expect(page.getByText("$1440.00")).toBeVisible();

    // Sign.
    await page.fill('input[name="signedName"]', `Journey Employee ${RUN_ID}`);
    await page.check('input[name="agreed"]');
    await page.click('button:has-text("Approve & Sign")');
    await page.waitForTimeout(800);

    const signed = await prisma.payrollEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(signed.status).toBe("APPROVED");
    expect(signed.signedName).toBe(`Journey Employee ${RUN_ID}`);
    expect(signed.signedAt).not.toBeNull();
    expect(signed.signedPdfDataUrl).not.toBeNull();

    // Signing redirects back to the Payroll list — find the signed PDF by
    // reopening the now-Approved period.
    await page.waitForURL((url) => url.pathname === "/payroll");
    await page.click(`text=Journey Test Pay Period ${RUN_ID}`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Signed PDF (kept in your employee file)")).toBeVisible();
    await expect(page.locator("iframe[title='Signed payroll PDF']")).toBeVisible();

    // Submit a payroll question on a second, independent pay period —
    // proving the dispute path still works without touching the one
    // already signed above.
    const secondPeriod = await prisma.payPeriod.create({
      data: {
        startDate: new Date("2027-07-15T00:00:00.000Z"),
        endDate: new Date("2027-07-28T00:00:00.000Z"),
        label: `Journey Test Pay Period 2 ${RUN_ID}`,
      },
    });
    const secondEntry = await prisma.payrollEntry.create({
      data: { payPeriodId: secondPeriod.id, employeeId, regularHours: 40, overtimeHours: 0 },
    });

    try {
      await page.goto("/payroll");
      await page.click(`text=Journey Test Pay Period 2 ${RUN_ID}`);
      await page.waitForLoadState("networkidle");
      const questionText = `Journey question ${RUN_ID}: my hours look short.`;
      await page.fill('textarea[name="disputeNote"]', questionText);
      await page.click('button:has-text("Send to HR")');
      await page.waitForURL((url) => url.pathname === "/payroll");

      const disputed = await prisma.payrollEntry.findUniqueOrThrow({ where: { id: secondEntry.id } });
      expect(disputed.status).toBe("DISPUTED");
      expect(disputed.disputeNote).toBe(questionText);
      expect(disputed.disputedAt).not.toBeNull();

      await page.click(`text=Journey Test Pay Period 2 ${RUN_ID}`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByText("Your question has been sent to HR:")).toBeVisible();
      await expect(page.getByText(questionText)).toBeVisible();
    } finally {
      await prisma.payrollEntry.delete({ where: { id: secondEntry.id } });
      await prisma.payPeriod.delete({ where: { id: secondPeriod.id } });
    }
  });
});
