import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import {
  submitTimeOffRequest,
  cancelTimeOffRequest,
  decideTimeOffRequest,
  getMyTimeOffRequests,
  getTimeOffRequestsForOwner,
  getPendingTimeOffCount,
  formatPlainDateIso,
} from "../src/lib/timeOff";
import type { SessionPayload } from "../src/lib/session";

// Coverage for employee time-off requests: submit/approve/decline/cancel
// with correct history and exact (unshifted) dates, cross-employee and
// non-owner denial enforced server-side, and the owner's pending queue +
// nav badge. Fixtures only — synthetic users tagged with a unique run id,
// removed in afterAll. No real staff invitations, signatures, or payroll
// records are touched by this suite.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "shar@mamascleaningcrew.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "change-this-immediately";
const RUN_ID = Date.now().toString();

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

async function captureActionId(page: Page, trigger: () => Promise<void>): Promise<string> {
  let captured: string | null = null;
  const listener = (req: import("@playwright/test").Request) => {
    const header = req.headers()["next-action"];
    if (header && !captured) captured = header;
  };
  page.on("request", listener);
  await trigger();
  await page.waitForTimeout(800);
  page.off("request", listener);
  if (!captured) throw new Error("Failed to capture a Server Action id — trigger() didn't fire one.");
  return captured;
}

async function forgeAction(page: Page, path: string, actionId: string, args: unknown[]) {
  return page.request.post(path, {
    headers: { "next-action": actionId, "content-type": "text/plain;charset=UTF-8" },
    data: JSON.stringify(args),
  });
}

async function cleanupRequestsFor(userIds: string[]) {
  await prisma.timeOffRequest.deleteMany({ where: { employeeId: { in: userIds } } });
}

test.describe.serial("Time Off: submit, approve, decline, cancel (browser)", () => {
  let adminId: string;
  let employeeEmail: string;
  let employeeId: string;
  const employeePassword = "Test-Password-123!";

  test.beforeAll(async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" }, select: { id: true } });
    adminId = admin.id;

    const { hashPassword } = await import("../src/lib/password");
    employeeEmail = `to-employee-${RUN_ID}@example.com`;
    const employee = await prisma.user.create({
      data: {
        email: employeeEmail,
        name: `TO Employee ${RUN_ID}`,
        role: "TRAINEE",
        active: true,
        passwordHash: await hashPassword(employeePassword),
        mustSetPassword: false,
      },
    });
    employeeId = employee.id;
  });

  test.afterAll(async () => {
    await cleanupRequestsFor([employeeId]);
    await prisma.user.deleteMany({ where: { id: employeeId } });
    await prisma.$disconnect();
  });

  test("Employee submits a request, sees it pending with exact dates, owner approves it, and the pending badge updates", async ({ page }) => {
    const before = await prisma.timeOffRequest.count({ where: { status: "PENDING" } });

    await loginAs(page, employeeEmail, employeePassword);
    await page.goto("/time-off");
    await page.fill('input[name="startDate"]', "2027-03-10");
    await page.fill('input[name="endDate"]', "2027-03-12");
    const note = `TO approve-flow note ${RUN_ID}`;
    await page.fill('textarea[name="note"]', note);
    await page.click('button[type="submit"]');
    await expect(page.getByText("Mar 10, 2027")).toBeVisible();
    await expect(page.getByText("Mar 12, 2027")).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();
    await expect(page.getByText("Pending")).toBeVisible();

    const created = await prisma.timeOffRequest.findFirstOrThrow({ where: { employeeId, note } });
    // Exact UTC calendar dates — never shifted a day either direction.
    expect(formatPlainDateIso(created.startDate)).toBe("2027-03-10");
    expect(formatPlainDateIso(created.endDate)).toBe("2027-03-12");
    await logout(page);

    await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expect(page.locator('[data-testid="desktop-sidebar"] a', { hasText: "Time Off Requests" })).toContainText(
      String(before + 1)
    );

    await page.goto("/time-off/review");
    await page.waitForLoadState("networkidle");
    const row = page.locator("div.rounded-lg.border", { hasText: note });
    await expect(row).toBeVisible();
    await expect(row.getByText(`TO Employee ${RUN_ID}`)).toBeVisible();
    await row.locator('button:has-text("Approve")').click();
    await page.waitForTimeout(800);

    const decided = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(decided.status).toBe("APPROVED");
    expect(decided.decidedById).toBe(adminId);
    expect(decided.decidedAt).not.toBeNull();

    await page.goto("/");
    await page.waitForLoadState("networkidle");
    const badgeAfter = page.locator('[data-testid="desktop-sidebar"] a', { hasText: "Time Off Requests" });
    if (before === 0) {
      await expect(badgeAfter).not.toContainText(/[1-9]/);
    } else {
      await expect(badgeAfter).toContainText(String(before));
    }
    await logout(page);

    // History is preserved on the employee's own page — never deleted.
    await loginAs(page, employeeEmail, employeePassword);
    await page.goto("/time-off");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(note)).toBeVisible();
    await expect(page.getByText("Approved")).toBeVisible();
  });

  test("Owner declines a request; employee cancels their own pending request; both preserved in history", async ({ page }) => {
    await loginAs(page, employeeEmail, employeePassword);
    await page.goto("/time-off");

    const declineNote = `TO decline-flow note ${RUN_ID}`;
    await page.fill('input[name="startDate"]', "2027-04-01");
    await page.fill('input[name="endDate"]', "2027-04-02");
    await page.fill('textarea[name="note"]', declineNote);
    await page.click('button[type="submit"]');
    await expect(page.getByText(declineNote)).toBeVisible();
    await logout(page);

    await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/time-off/review");
    await page.waitForLoadState("networkidle");
    const declineRow = page.locator("div.rounded-lg.border", { hasText: declineNote });
    await declineRow.locator('button:has-text("Decline")').click();
    await page.waitForTimeout(800);
    const declined = await prisma.timeOffRequest.findFirstOrThrow({ where: { employeeId, note: declineNote } });
    expect(declined.status).toBe("DECLINED");
    await logout(page);

    await loginAs(page, employeeEmail, employeePassword);
    await page.goto("/time-off");
    await expect(page.getByText(declineNote)).toBeVisible();
    await expect(page.getByText("Declined")).toBeVisible();

    const cancelNote = `TO cancel-flow note ${RUN_ID}`;
    await page.fill('input[name="startDate"]', "2027-05-01");
    await page.fill('input[name="endDate"]', "2027-05-03");
    await page.fill('textarea[name="note"]', cancelNote);
    await page.click('button[type="submit"]');
    await expect(page.getByText(cancelNote)).toBeVisible();

    const cancelRow = page.locator("div.rounded-lg.border", { hasText: cancelNote });
    await cancelRow.locator('button:has-text("Cancel Request")').click();
    await page.waitForTimeout(800);

    const cancelled = await prisma.timeOffRequest.findFirstOrThrow({ where: { employeeId, note: cancelNote } });
    expect(cancelled.status).toBe("CANCELLED");
    // Still visible in the employee's own history — never deleted.
    await expect(page.getByText(cancelNote)).toBeVisible();
    await expect(page.getByText("Cancelled")).toBeVisible();
  });

  test("A cross-employee cancel attempt is refused server-side, and an employee cannot reach the owner's review queue", async ({ page }) => {
    const { hashPassword } = await import("../src/lib/password");
    const otherPassword = "Test-Password-123!";
    const other = await prisma.user.create({
      data: {
        email: `to-other-${RUN_ID}@example.com`,
        name: `TO Other ${RUN_ID}`,
        role: "TRAINEE",
        active: true,
        mustSetPassword: false,
        passwordHash: await hashPassword(otherPassword),
      },
    });

    try {
      const targetNote = `TO cross-employee target ${RUN_ID}`;
      await loginAs(page, employeeEmail, employeePassword);
      await page.goto("/time-off");
      await page.fill('input[name="startDate"]', "2027-06-01");
      await page.fill('input[name="endDate"]', "2027-06-02");
      await page.fill('textarea[name="note"]', targetNote);
      await page.click('button[type="submit"]');
      await expect(page.getByText(targetNote)).toBeVisible();
      const target = await prisma.timeOffRequest.findFirstOrThrow({ where: { employeeId, note: targetNote } });

      // Capture a legitimate cancel action id off the employee's OWN request
      // on a disposable second request, then replay it as a different user
      // against the first employee's request id.
      const captureNote = `TO capture-only ${RUN_ID}`;
      await page.fill('input[name="startDate"]', "2027-06-05");
      await page.fill('input[name="endDate"]', "2027-06-06");
      await page.fill('textarea[name="note"]', captureNote);
      await page.click('button[type="submit"]');
      await expect(page.getByText(captureNote)).toBeVisible();
      const captureRow = page.locator("div.rounded-lg.border", { hasText: captureNote });
      const cancelActionId = await captureActionId(page, async () => {
        await captureRow.locator('button:has-text("Cancel Request")').click();
      });
      await logout(page);

      await loginAs(page, other.email, otherPassword);
      await forgeAction(page, "/time-off", cancelActionId, [target.id]);
      await page.waitForTimeout(500);

      const unchanged = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: target.id } });
      expect(unchanged.status).toBe("PENDING"); // unaffected by the forged cross-employee attempt

      // An ordinary employee is redirected away from the owner-only queue.
      await page.goto("/time-off/review");
      await expect(page).not.toHaveURL(/\/time-off\/review$/);
    } finally {
      await cleanupRequestsFor([other.id]);
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
});

test.describe("Time Off: validation, ownership, and race-safety (direct library calls)", () => {
  let adminId: string;
  let serviceManagerId: string | null = null;
  const employeeIds: string[] = [];

  test.beforeAll(async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" }, select: { id: true } });
    adminId = admin.id;
    const sm = await prisma.user.findFirst({ where: { role: "SERVICE_MANAGER" }, select: { id: true } });
    serviceManagerId = sm?.id ?? null;
  });

  test.afterAll(async () => {
    await cleanupRequestsFor(employeeIds);
    await prisma.user.deleteMany({ where: { id: { in: employeeIds } } });
    await prisma.$disconnect();
  });

  function adminSession(): SessionPayload {
    return { sub: adminId, role: "ADMIN", language: "EN", name: "Owner" };
  }

  async function makeEmployee(suffix: string) {
    const user = await prisma.user.create({
      data: {
        email: `to-lib-${suffix}-${RUN_ID}@example.com`,
        name: `TO Lib ${suffix} ${RUN_ID}`,
        role: "TRAINEE",
        active: true,
      },
    });
    employeeIds.push(user.id);
    return user;
  }

  function sessionFor(userId: string, name: string): SessionPayload {
    return { sub: userId, role: "TRAINEE", language: "EN", name };
  }

  test("End date before start date is rejected without creating a request", async () => {
    const employee = await makeEmployee("badrange");
    const result = await submitTimeOffRequest(sessionFor(employee.id, employee.name), "2027-02-10", "2027-02-05", "");
    expect(result.ok).toBe(false);
    const rows = await prisma.timeOffRequest.findMany({ where: { employeeId: employee.id } });
    expect(rows.length).toBe(0);
  });

  test("Malformed dates are rejected", async () => {
    const employee = await makeEmployee("malformed");
    const result = await submitTimeOffRequest(sessionFor(employee.id, employee.name), "not-a-date", "2027-02-05", "");
    expect(result.ok).toBe(false);
  });

  test("Submitted dates round-trip exactly with no timezone shift", async () => {
    const employee = await makeEmployee("exactdates");
    await submitTimeOffRequest(sessionFor(employee.id, employee.name), "2027-01-01", "2027-01-01", "single day");
    const [row] = await getMyTimeOffRequests(sessionFor(employee.id, employee.name));
    expect(formatPlainDateIso(row.startDate)).toBe("2027-01-01");
    expect(formatPlainDateIso(row.endDate)).toBe("2027-01-01");
  });

  test("An employee only ever sees their own requests, never another employee's", async () => {
    const a = await makeEmployee("scope-a");
    const b = await makeEmployee("scope-b");
    await submitTimeOffRequest(sessionFor(a.id, a.name), "2027-02-01", "2027-02-02", "a's request");
    await submitTimeOffRequest(sessionFor(b.id, b.name), "2027-02-03", "2027-02-04", "b's request");

    const aRows = await getMyTimeOffRequests(sessionFor(a.id, a.name));
    expect(aRows.every((r) => r.employeeId === a.id)).toBe(true);
    expect(aRows.some((r) => r.note === "b's request")).toBe(false);
  });

  test("Cancelling someone else's request, or a non-pending request, is refused without revealing why", async () => {
    const a = await makeEmployee("cancel-a");
    const b = await makeEmployee("cancel-b");
    await submitTimeOffRequest(sessionFor(a.id, a.name), "2027-02-10", "2027-02-11", "a's cancel target");
    const [aRequest] = await getMyTimeOffRequests(sessionFor(a.id, a.name));

    const crossResult = await cancelTimeOffRequest(sessionFor(b.id, b.name), aRequest.id);
    expect(crossResult.ok).toBe(false);
    const stillPending = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: aRequest.id } });
    expect(stillPending.status).toBe("PENDING");

    const nonexistentResult = await cancelTimeOffRequest(sessionFor(a.id, a.name), "does-not-exist");
    expect(nonexistentResult.ok).toBe(false);
    expect(nonexistentResult.error).toBe(crossResult.error); // identical generic error either way

    const decided = await decideTimeOffRequest(adminSession(), aRequest.id, "APPROVED");
    expect(decided.ok).toBe(true);
    const staleCancel = await cancelTimeOffRequest(sessionFor(a.id, a.name), aRequest.id);
    expect(staleCancel.ok).toBe(false); // already decided — can't cancel after the fact
    const unchanged = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: aRequest.id } });
    expect(unchanged.status).toBe("APPROVED"); // the stale cancel never overwrote the decision
  });

  test("Only an Owner (Admin) can decide a request — an employee, and a Service Manager, are both refused server-side", async () => {
    const employee = await makeEmployee("decide-auth");
    await submitTimeOffRequest(sessionFor(employee.id, employee.name), "2027-03-01", "2027-03-02", "decide-auth test");
    const [request] = await getMyTimeOffRequests(sessionFor(employee.id, employee.name));

    const selfDecide = await decideTimeOffRequest(sessionFor(employee.id, employee.name), request.id, "APPROVED");
    expect(selfDecide.ok).toBe(false);

    if (serviceManagerId) {
      const smSession: SessionPayload = { sub: serviceManagerId, role: "SERVICE_MANAGER", language: "EN", name: "SM" };
      const smDecide = await decideTimeOffRequest(smSession, request.id, "APPROVED");
      expect(smDecide.ok).toBe(false);
    }

    const stillPending = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(stillPending.status).toBe("PENDING");

    await expect(getTimeOffRequestsForOwner(sessionFor(employee.id, employee.name))).rejects.toThrow();
  });

  test("A double-submitted decision only ever applies once — a concurrent approve+decline race resolves to exactly one outcome", async () => {
    const employee = await makeEmployee("race");
    await submitTimeOffRequest(sessionFor(employee.id, employee.name), "2027-03-10", "2027-03-11", "race test");
    const [request] = await getMyTimeOffRequests(sessionFor(employee.id, employee.name));

    const [approveResult, declineResult] = await Promise.all([
      decideTimeOffRequest(adminSession(), request.id, "APPROVED"),
      decideTimeOffRequest(adminSession(), request.id, "DECLINED"),
    ]);
    const outcomes = [approveResult.ok, declineResult.ok].sort();
    expect(outcomes).toEqual([false, true]);

    const final = await prisma.timeOffRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(["APPROVED", "DECLINED"]).toContain(final.status);
  });

  test("The owner's pending count only counts PENDING, and reads 0 for a non-owner session", async () => {
    const employee = await makeEmployee("count");
    const before = await getPendingTimeOffCount(adminSession());
    await submitTimeOffRequest(sessionFor(employee.id, employee.name), "2027-04-01", "2027-04-02", "count test");
    const after = await getPendingTimeOffCount(adminSession());
    expect(after).toBe(before + 1);

    const employeeCount = await getPendingTimeOffCount(sessionFor(employee.id, employee.name));
    expect(employeeCount).toBe(0);
  });
});
