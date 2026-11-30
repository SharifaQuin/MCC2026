import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/password";

// Coverage that the employee-facing Payroll, Documents, and Time Off
// screens render correctly in both English and Spanish — headings,
// statuses, errors, and signing text — using isolated fixture accounts.
// This never touches payroll calculations/amounts/signing rules; it only
// verifies the existing English behavior keeps working and the new
// Spanish strings actually render for an ES-language user.
const RUN_ID = Date.now().toString();
const PASSWORD = "Test-Password-123!";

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

test.describe("Payroll / Documents / Time Off: bilingual rendering (browser)", () => {
  let enEmail: string;
  let esEmail: string;
  let enId: string;
  let esId: string;
  let templateId: string;
  let enSignedDocId: string;
  let esSignedDocId: string;

  test.beforeAll(async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" }, select: { id: true } });

    enEmail = `i18n-en-${RUN_ID}@example.com`;
    const enUser = await prisma.user.create({
      data: {
        email: enEmail,
        name: `I18N EN ${RUN_ID}`,
        role: "TRAINEE",
        language: "EN",
        active: true,
        mustSetPassword: false,
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    enId = enUser.id;

    esEmail = `i18n-es-${RUN_ID}@example.com`;
    const esUser = await prisma.user.create({
      data: {
        email: esEmail,
        name: `I18N ES ${RUN_ID}`,
        role: "TRAINEE",
        language: "ES",
        active: true,
        mustSetPassword: false,
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    esId = esUser.id;

    const template = await prisma.documentTemplate.create({
      data: {
        title: `I18N Personnel Doc ${RUN_ID}`,
        bodyText: `This is a fixture document body for i18n test ${RUN_ID}.`,
        createdById: admin.id,
      },
    });
    templateId = template.id;

    const enDoc = await prisma.signedDocument.create({
      data: { templateId, employeeId: enId, fieldValues: {}, createdById: admin.id },
    });
    enSignedDocId = enDoc.id;

    const esDoc = await prisma.signedDocument.create({
      data: { templateId, employeeId: esId, fieldValues: {}, createdById: admin.id },
    });
    esSignedDocId = esDoc.id;
  });

  test.afterAll(async () => {
    await prisma.signedDocument.deleteMany({ where: { templateId } });
    await prisma.documentTemplate.delete({ where: { id: templateId } });
    await prisma.timeOffRequest.deleteMany({ where: { employeeId: { in: [enId, esId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [enId, esId] } } });
    await prisma.$disconnect();
  });

  test("English: Payroll, Documents, and Time Off headings/errors/signing text render in English", async ({ page }) => {
    await loginAs(page, enEmail, PASSWORD);

    await page.goto("/payroll");
    await expect(page.getByRole("heading", { name: "Payroll" })).toBeVisible();
    await expect(page.getByText("No pay periods yet.")).toBeVisible();

    await page.goto("/documents");
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
    await expect(page.getByText("Please review and sign the documents below before you can start training.")).toBeVisible();
    await expect(page.getByText("Sign Now →")).toBeVisible();

    await page.goto(`/documents/personnel/${enSignedDocId}`);
    await expect(page.getByText("Sign This Document")).toBeVisible();
    await expect(page.getByText("Type your full legal name to sign")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign & Continue" })).toBeVisible();

    await page.goto("/time-off");
    await expect(page.getByRole("heading", { name: "Time Off", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Request Time Off" })).toBeVisible();
    await page.fill('input[name="startDate"]', "2027-08-10");
    await page.fill('input[name="endDate"]', "2027-08-01");
    await page.click('button[type="submit"]');
    await expect(page.getByText("End date can't be before the start date.")).toBeVisible();
  });

  test("Spanish: Payroll, Documents, and Time Off headings/errors/signing text render in Spanish", async ({ page }) => {
    await loginAs(page, esEmail, PASSWORD);

    await page.goto("/payroll");
    await expect(page.getByRole("heading", { name: "Nómina" })).toBeVisible();
    await expect(page.getByText("Aún no hay períodos de pago.")).toBeVisible();

    await page.goto("/documents");
    await expect(page.getByRole("heading", { name: "Documentos" })).toBeVisible();
    await expect(
      page.getByText("Por favor revise y firme los documentos a continuación antes de poder comenzar la capacitación.")
    ).toBeVisible();
    await expect(page.getByText("Firmar Ahora →")).toBeVisible();

    await page.goto(`/documents/personnel/${esSignedDocId}`);
    await expect(page.getByText("Firmar Este Documento")).toBeVisible();
    await expect(page.getByText("Escriba su nombre legal completo para firmar")).toBeVisible();
    await expect(page.getByRole("button", { name: "Firmar y Continuar" })).toBeVisible();

    await page.goto("/time-off");
    await expect(page.getByRole("heading", { name: "Tiempo Libre", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Solicitar Tiempo Libre" })).toBeVisible();
    await page.fill('input[name="startDate"]', "2027-08-10");
    await page.fill('input[name="endDate"]', "2027-08-01");
    await page.click('button[type="submit"]');
    await expect(page.getByText("La fecha de fin no puede ser anterior a la fecha de inicio.")).toBeVisible();
    await logout(page);
  });
});
