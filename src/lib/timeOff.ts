// Employee time-off requests — request tracking only. No PTO balance, pay
// deduction, schedule change, or email notification is ever derived from
// this. See prisma/schema.prisma's TimeOffRequest/TimeOffStatus for the
// data model itself.
//
// Every function below takes `session` as an explicit parameter rather
// than calling getSession() itself — the same pattern
// resolveProblemReport/reopenProblemReport/submitProblemReportFeedback
// already use in src/lib/problemReports.ts, so tests can call these
// directly with a synthetic session instead of only through a real
// cookie-backed request.
import { prisma } from "@/lib/prisma";
import type { SessionPayload } from "@/lib/session";
import { getTrueActorId } from "@/lib/impersonation";
import { t } from "@/lib/i18n";
import type { TimeOffRequest } from "@prisma/client";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

// Parses a plain "YYYY-MM-DD" date-only string (exactly what an
// <input type="date"> submits) as UTC midnight — never shifted by the
// server process's own timezone. Returns null for anything else, never
// guesses at a different format.
export function parsePlainDate(raw: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// The inverse of parsePlainDate — reads the UTC calendar fields, so a
// stored @db.Date value round-trips to the exact same "YYYY-MM-DD" an
// <input type="date">'s defaultValue expects, regardless of server
// timezone.
export function formatPlainDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

// A locale-friendly display string, still UTC-anchored via the explicit
// timeZone option — never derived from toLocaleDateString()'s own default
// (viewer-timezone-sensitive) reading, which is exactly the kind of
// off-by-one-day shift a date-only value like this must never have.
export function formatPlainDateDisplay(date: Date): string {
  return date.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "2-digit", year: "numeric" });
}

async function requireOwnerAccess(session: SessionPayload | null): Promise<SessionPayload> {
  if (!session || session.role !== "ADMIN") throw new Error("Not authorized");
  return session;
}

// No new manager permissions or access grants — ADMIN (the Owner) only,
// same as every other owner-only action in this app (see
// assertOwnerSession in src/lib/problemReports.ts). An employee can never
// approve or decline a request, including their own.
function assertOwnerSession(session: SessionPayload): ActionResult | null {
  if (session.role !== "ADMIN") return { ok: false, error: t(session.language).timeOffNotAuthorized };
  return null;
}

// Any signed-in employee can submit one — same loose "has a session at
// all" gate the existing employee Payroll page already uses (there is no
// separate "payroll access" flag in this schema to check instead). Filed
// under the TRUE actor, never an impersonated target — if an Owner is
// viewing/acting as someone, this is recorded as the Owner's own request,
// matching every other action in this app that isn't a personal
// attestation (signing a document/payroll, changing a password).
export async function submitTimeOffRequest(
  session: SessionPayload,
  startDateRaw: string,
  endDateRaw: string,
  noteRaw: string
): Promise<ActionResult> {
  const labels = t(session.language);
  const startDate = parsePlainDate(startDateRaw);
  const endDate = parsePlainDate(endDateRaw);
  if (!startDate || !endDate) return { ok: false, error: labels.timeOffPickDatesError };
  if (endDate.getTime() < startDate.getTime()) {
    return { ok: false, error: labels.timeOffEndBeforeStartError };
  }

  await prisma.timeOffRequest.create({
    data: {
      employeeId: getTrueActorId(session),
      startDate,
      endDate,
      note: noteRaw.trim() || null,
    },
  });
  return { ok: true };
}

// A signed-in user's own requests only — enforced by employeeId, the TRUE
// actor, never the impersonated target. Includes every status (Pending,
// Approved, Declined, and Cancelled) so a cancelled request still shows up
// in the employee's own history, exactly as asked — nothing here is ever
// deleted.
export async function getMyTimeOffRequests(session: SessionPayload): Promise<TimeOffRequest[]> {
  return prisma.timeOffRequest.findMany({
    where: { employeeId: getTrueActorId(session) },
    orderBy: { createdAt: "desc" },
  });
}

// Cancel is the employee's own action, on their own request, only while it
// is still PENDING — a stale page (already decided or already cancelled in
// another tab) is refused, not silently re-applied. employeeId is part of
// the same conditional WHERE as status, not a separate check first, so a
// forged call against someone else's request id reads identically to a
// forged call against a request that was never pending in the first
// place — this never reveals whether the id exists or belongs to someone
// else.
export async function cancelTimeOffRequest(session: SessionPayload, requestId: string): Promise<ActionResult> {
  const actorId = getTrueActorId(session);
  const updated = await prisma.timeOffRequest.updateMany({
    where: { id: requestId, employeeId: actorId, status: "PENDING" },
    data: { status: "CANCELLED", decidedById: actorId, decidedAt: new Date() },
  });
  if (updated.count === 0) return { ok: false, error: t(session.language).timeOffCancelError };
  return { ok: true };
}

// Owner-only read — every request, decided or not, so the queue can show
// both the pending list and the preserved decision history in one page
// (see ApprovalsQueuePage's own pending/decided split for the established
// UI pattern this mirrors). Throws for a non-owner caller, same as
// getProblemReportsForOwner — there's no legitimate non-ADMIN caller for
// this at all (the page itself redirects anyone else away first).
export async function getTimeOffRequestsForOwner(session: SessionPayload | null) {
  await requireOwnerAccess(session);
  return prisma.timeOffRequest.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      employee: { select: { name: true } },
      decidedBy: { select: { name: true } },
    },
  });
}

// Drives the nav badge — ADMIN only, same reasoning as
// getOpenProblemReportCount. A non-owner session (or none) always reads 0,
// never an error, since this is read opportunistically on every page load.
export async function getPendingTimeOffCount(session: SessionPayload | null): Promise<number> {
  if (!session || session.role !== "ADMIN") return 0;
  return prisma.timeOffRequest.count({ where: { status: "PENDING" } });
}

// Owner-only. Conditional update (status: PENDING in its own WHERE) is
// what stops a stale or repeated action — a double click, two browser
// tabs, a retried request — from overwriting an already-completed
// decision: only the call that actually flips PENDING -> the new status
// records decidedById/decidedAt, and only that one succeeds.
export async function decideTimeOffRequest(
  session: SessionPayload,
  requestId: string,
  decision: "APPROVED" | "DECLINED"
): Promise<ActionResult> {
  const denied = assertOwnerSession(session);
  if (denied) return denied;

  const updated = await prisma.timeOffRequest.updateMany({
    where: { id: requestId, status: "PENDING" },
    data: { status: decision, decidedById: getTrueActorId(session), decidedAt: new Date() },
  });
  if (updated.count === 0) {
    return { ok: false, error: t(session.language).timeOffDecideError };
  }
  return { ok: true };
}
