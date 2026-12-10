import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

// "Google" was added to the public lead form's "How did you hear about us?"
// dropdown, right after Facebook. It's a new organic LeadSource value
// (GOOGLE) — deliberately NOT the existing GOOGLE_ADS, which stays reserved
// for staff/paid-campaign spend tracking, the same split already used for
// FACEBOOK vs FACEBOOK_ADS. This checks the dropdown order, that a
// submission choosing Google is accepted by the server-side validation and
// saved as source GOOGLE, and that the admin Leads source filter offers it.
//
// No real email/SMS is sent: this test environment has no MS_GRAPH_*/
// RINGCENTRAL_* credentials, so notifyNewLead fails closed (same reasoning
// as e2e/lead-form-scam-race.spec.ts). The lead row is throwaway.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "shar@mamascleaningcrew.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "change-this-immediately";

const prisma = new PrismaClient();

async function loginAs(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

async function cleanupLead(leadId: string) {
  await prisma.leadNote.deleteMany({ where: { leadId } });
  await prisma.leadStageChange.deleteMany({ where: { leadId } });
  await prisma.leadCommunication.deleteMany({ where: { leadId } });
  await prisma.auditLogEntry.deleteMany({ where: { recordId: leadId } });
  await prisma.lead.deleteMany({ where: { id: leadId } });
}

test.afterAll(async () => {
  await prisma.$disconnect();
});

test("lead form offers Google right after Facebook and saves it as source GOOGLE", async ({ page }) => {
  await page.goto("/lead-form");

  const howHeard = page.locator('select[name="howHeard"] option');
  const optionValues = await howHeard.evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
  const facebookIndex = optionValues.indexOf("FACEBOOK");
  expect(facebookIndex).toBeGreaterThanOrEqual(0);
  expect(optionValues[facebookIndex + 1]).toBe("GOOGLE");
  await expect(page.locator('select[name="howHeard"] option[value="GOOGLE"]')).toHaveText("Google");

  const email = `google-source-${Date.now()}@example.com`;
  await page.fill('input[name="firstName"]', "Google");
  await page.fill('input[name="lastName"]', "Searcher");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="phone"]', "9495558888");
  await page.selectOption('select[name="serviceInterest"]', "deep");
  await page.fill('input[name="squareFootage"]', "2000");
  await page.selectOption('select[name="frequency"]', "weekly");
  await page.selectOption('select[name="howHeard"]', "GOOGLE");
  await page.click('button[type="submit"]');
  await page.waitForURL("**/lead-form/thank-you");

  const lead = await prisma.lead.findFirstOrThrow({ where: { email } });
  try {
    expect(lead.source).toBe("GOOGLE");
  } finally {
    await cleanupLead(lead.id);
  }
});

test("admin Leads source filter offers Google", async ({ page }) => {
  await loginAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.goto("/sales/leads");
  await expect(page.locator('select[name="source"] option[value="GOOGLE"]')).toHaveText("Google");
});
