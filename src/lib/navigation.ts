import type { PermissionArea } from "@prisma/client";
import type { Role, Language } from "@/lib/session";
import { t } from "@/lib/i18n";
import { DEPARTMENT_INFO, type AccessibleDepartment } from "@/lib/departments";

interface AreaAccessResult {
  canView: boolean;
  canEdit: boolean;
}

export interface NavLinkItem {
  href: string;
  label: string;
  badge?: number;
}

export interface NavGroup {
  key: string;
  label: string;
  links: NavLinkItem[];
}

const OFFICE_ASSISTANT_NAV_LINKS: Array<{ area: PermissionArea; href: string; label: string }> = [
  { area: "HR_SUMMARY", href: "/hr", label: "HR Summary" },
  { area: "RECRUITING", href: "/recruiting", label: "Recruiting" },
  { area: "STAFF_DIRECTORY", href: "/staff", label: "Staff" },
  { area: "SALES_LEADS", href: "/sales/leads", label: "Leads" },
  { area: "CALLBACK_QUEUE", href: "/sales/leads", label: "Callbacks" },
  { area: "OPERATIONAL_STATUS", href: "/operations", label: "Operations" },
  { area: "ASSIGNED_TASKS", href: "/todo", label: "To-Do" },
];

// A Sales Rep's own narrower set of grantable HR-adjacent areas (see
// SALES_REP_GRANTABLE_AREAS in src/lib/permissionAreas.ts) — deliberately
// NOT the full OFFICE_ASSISTANT_NAV_LINKS list above. She already has her
// own Leads/Callbacks/To-Do links in the "sales-work" group below from her
// existing Sales department access, so those never need to also appear
// here even if (hypothetically) granted; Staff and Operations stay closed
// to this role entirely (see getAreaAccessForUser's own area allowlist).
const SALES_REP_HR_NAV_LINKS: Array<{ area: PermissionArea; href: string; label: string }> = [
  { area: "HR_SUMMARY", href: "/hr", label: "HR Summary" },
  { area: "RECRUITING", href: "/recruiting", label: "Recruiting" },
];

// The single source of truth for "what links does this person see" — used
// by both the desktop sidebar and the mobile drawer so they can never drift
// apart, and by getPageTitle() below for the mobile top bar's page name.
// Every link here existed in the old top Nav already; this only reorganizes
// them into labelled groups and hides any group that ends up empty — it
// never grants anyone a link their role/area access didn't already allow.
export function buildNavGroups({
  role,
  language,
  departments,
  hideModulesLink,
  grantedAreas,
  pendingApprovalCount,
  openProblemReportCount,
  pendingTimeOffCount,
  openRescheduleCount,
  canEditTrainingContent,
}: {
  role: Role;
  language: Language;
  departments: AccessibleDepartment[];
  hideModulesLink?: boolean;
  // Populated for both roles whose access to these areas comes from an
  // owner-configured AreaAccess grant rather than role/department — Office
  // Assistant (the full area list) and, narrower, a Sales Rep individually
  // granted one or more HR-adjacent areas. See isAreaGrantRole in
  // src/lib/officeAssistant.ts.
  grantedAreas?: Partial<Record<PermissionArea, AreaAccessResult>>;
  pendingApprovalCount?: number;
  openProblemReportCount?: number;
  pendingTimeOffCount?: number;
  openRescheduleCount?: number;
  // Settable for any role via the Permissions screen (see
  // src/lib/trainingContentAccess.ts) — independent of every role-specific
  // group above, since a member can hold this grant without also having
  // learning access to /modules (and several roles, e.g. Sales Rep, are
  // redirected away from /modules entirely regardless of this grant).
  canEditTrainingContent?: boolean;
}): NavGroup[] {
  const labels = t(language);
  const groups: NavGroup[] = [];

  if (departments.length > 1 && role !== "SALES_REP") {
    groups.push({
      key: "departments",
      label: labels.navDepartments,
      links: departments.map(({ department }) => ({
        href: DEPARTMENT_INFO[department].href,
        label: language === "ES" ? DEPARTMENT_INFO[department].labelEs : DEPARTMENT_INFO[department].labelEn,
      })),
    });
  }

  if (role === "TRAINEE") {
    const trainingLinks: NavLinkItem[] = [];
    // While Rookie Journey is the active training mode, /modules isn't the
    // live curriculum (see hideModulesLink's own definition) — but that's
    // not a reason to leave this Trainee with no persistent route to their
    // training at all. /rookie (the full rail + day-by-day detail, plus
    // the 30/60/90 milestones once the 10 days are done) stays reachable
    // from here on desktop and in the mobile drawer regardless of which
    // day/phase they're in — no calendar cutoff, same page the mobile
    // bottom-nav's "Training" tab already points to.
    if (hideModulesLink) {
      trainingLinks.push({ href: "/rookie", label: labels.rookieJourneyTitle });
    } else {
      trainingLinks.push({ href: "/modules", label: labels.modules });
    }
    trainingLinks.push({ href: "/progress", label: labels.progress }, { href: "/glossary", label: labels.glossary });
    if (trainingLinks.length > 0) {
      groups.push({ key: "training", label: labels.navMyTraining, links: trainingLinks });
    }
    groups.push({
      key: "pay-documents",
      label: labels.navMyPayDocuments,
      links: [
        { href: "/documents", label: labels.documents },
        { href: "/payroll", label: labels.payroll },
        { href: "/time-off", label: labels.timeOff },
      ],
    });
  }

  if (role === "TRAINER") {
    groups.push({
      key: "team",
      label: labels.navMyTeam,
      links: [
        { href: "/trainer/employees", label: labels.employees },
        { href: "/payroll", label: labels.payroll },
        { href: "/time-off", label: labels.timeOff },
      ],
    });
  }

  // A Sales Rep's whole job is these four pages — give her a dedicated group
  // rather than relying on the generic "departments" group above, which only
  // ever shows once more than one department is accessible and would
  // otherwise leave her with an empty nav menu on a sales-only account that
  // has exactly one. Still gated on actually having that access, though: a
  // freshly-created account the owner hasn't granted Sales to yet gets no
  // Sales links at all, same as every other role with zero department access.
  if (role === "SALES_REP" && departments.length > 0) {
    groups.push({
      key: "sales-work",
      label: labels.navDepartments,
      links: [
        { href: "/sales", label: "Sales Dashboard" },
        { href: "/sales/leads", label: "Leads & Callbacks" },
        { href: "/sales/pricing-tool", label: "Pricing Calculator" },
        { href: "/sales/quotes", label: "Quotes" },
        { href: "/sales/open-slots", label: "Open Slots" },
        { href: "/sales/reschedules", label: "Reschedule Requests" },
        { href: "/todo", label: labels.todo },
      ],
    });
  }

  // "Sales" being among this role's accessible departments already means
  // they pass requireDepartmentAccess("SALES") — the exact same gate
  // /sales/leads and /sales/reschedules themselves enforce for every role
  // but Office Assistant (whose own departments are always just HR,
  // regardless of any SALES_LEADS/CALLBACK_QUEUE area grant — see
  // resolveUserDepartments). Always true for ADMIN (full department
  // access by role); grant-dependent for Service Manager, same as every
  // other department-gated page in this app — never a new permission.
  const canOpenSalesDeptPages = departments.some((d) => d.department === "SALES");
  // Mirrors middleware.ts's own /staff gate exactly: Admin and Service
  // Manager are admitted unconditionally, Office Assistant only within its
  // own STAFF_DIRECTORY grant (already surfaced via OFFICE_ASSISTANT_NAV_LINKS
  // below), everyone else is blocked outright.
  const canOpenStaffDirectory = role === "ADMIN" || role === "SERVICE_MANAGER";

  if (role === "ADMIN" || role === "SERVICE_MANAGER") {
    const businessToolsLinks: NavLinkItem[] = [];
    if (role === "ADMIN") {
      businessToolsLinks.push(
        { href: "/financials", label: labels.financials },
        { href: "/assistant", label: labels.assistant },
        { href: "/todo", label: labels.todo },
        { href: "/admin/rookie-journey", label: "Rookie Journey" },
        { href: "/owner/problem-reports", label: "Problem Reports", badge: openProblemReportCount },
        { href: "/sales/pricing-tool", label: "Pricing Calculator" }
      );
    }
    if (canOpenSalesDeptPages) businessToolsLinks.push({ href: "/sales/leads", label: "Lead Pipeline" });
    if (canOpenStaffDirectory) businessToolsLinks.push({ href: "/staff", label: "Staff Directory" });
    if (businessToolsLinks.length > 0) {
      groups.push({ key: "business-tools", label: labels.navBusinessTools, links: businessToolsLinks });
    }
  }

  // An Office Assistant (or a Sales Rep individually granted Training) can
  // also be going through the same module/quiz/glossary content as a
  // Trainee — their Training area grant (set on the Permissions screen,
  // independent of every other area) is what decides whether they see this
  // group at all, same as every other grant-based nav link below. No other
  // role is affected: Trainees already get their own "My Training" group
  // above, and every other role either has no need for it or reaches it a
  // different way.
  if ((role === "OFFICE_ASSISTANT" || role === "SALES_REP") && grantedAreas?.TRAINING?.canView) {
    const trainingLinks: NavLinkItem[] = [];
    if (!hideModulesLink) trainingLinks.push({ href: "/modules", label: labels.training });
    trainingLinks.push({ href: "/progress", label: labels.progress }, { href: "/glossary", label: labels.glossary });
    groups.push({ key: "training", label: labels.navMyTraining, links: trainingLinks });
  }

  if (role === "OFFICE_ASSISTANT" && grantedAreas) {
    const links = OFFICE_ASSISTANT_NAV_LINKS.filter((link) => grantedAreas[link.area]?.canView).filter(
      (link, i, arr) => arr.findIndex((l) => l.href === link.href) === i
    );
    if (links.length > 0) {
      groups.push({ key: "work-areas", label: labels.navYourWorkAreas, links });
    }
  }

  // A Sales Rep's own equivalent of the group above, using her deliberately
  // narrower link set — her existing "sales-work" group already covers
  // Leads/Callbacks/To-Do, so this only ever surfaces HR Summary/Recruiting.
  if (role === "SALES_REP" && grantedAreas) {
    const links = SALES_REP_HR_NAV_LINKS.filter((link) => grantedAreas[link.area]?.canView);
    if (links.length > 0) {
      groups.push({ key: "work-areas", label: labels.navYourWorkAreas, links });
    }
  }

  const canDecideApprovals = role === "ADMIN" || role === "SERVICE_MANAGER";
  if (canDecideApprovals) {
    const managementLinks: NavLinkItem[] = [
      {
        href: "/recruiting/approvals",
        label: labels.pendingApprovals,
        badge: pendingApprovalCount,
      },
    ];
    // Time off decisions are Owner-only (no new manager permissions), so
    // this link is added here rather than gated on canDecideApprovals.
    if (role === "ADMIN") {
      managementLinks.push({
        href: "/time-off/review",
        label: labels.timeOffReviewHeading,
        badge: pendingTimeOffCount,
      });
    }
    // Same Sales-department gate as the Business Tools links above — true
    // for Admin always, grant-dependent (not a new permission) for Service
    // Manager.
    if (canOpenSalesDeptPages) {
      managementLinks.push({
        href: "/sales/reschedules",
        label: "Reschedule Requests",
        badge: openRescheduleCount,
      });
    }
    groups.push({ key: "management", label: labels.navManagement, links: managementLinks });
  }

  // Unconditional on role — a member can hold TRAINING_CONTENT_EDIT without
  // also having Training (operational/learning) access, so they may have no
  // other path to /modules at all (e.g. a Sales Rep is redirected away from
  // it, and an Office Assistant without the Training grant is blocked from
  // it by requireOfficeAssistantTrainingAccess). This is the one link such a
  // member needs; it grants nothing else.
  if (canEditTrainingContent) {
    groups.push({
      key: "training-content-editor",
      label: "Training Content",
      links: [{ href: "/training/content-editor", label: "Training Content Editor" }],
    });
  }

  return groups;
}

// A route a page's active-link highlighting and the mobile top bar's
// current-page name can both use. Nav groups cover most routes already;
// this adds a few top-level pages that exist but never appear in the nav
// itself (Home, account, help, report-a-problem, and section roots reached
// by drilling into a record rather than a nav click).
const FALLBACK_PAGE_TITLES: Array<{ prefix: string; label: (language: Language) => string }> = [
  { prefix: "/account", label: (l) => t(l).myAccount },
  { prefix: "/help", label: () => "Help" },
  { prefix: "/report-a-problem", label: () => "Report a Problem" },
  { prefix: "/owner/problem-reports", label: () => "Problem Reports" },
  { prefix: "/my-reports", label: (l) => t(l).myReportsTitle },
  { prefix: "/admin", label: (l) => t(l).admin },
  { prefix: "/staff", label: () => "Staff" },
  { prefix: "/recruiting", label: (l) => t(l).recruiting },
  { prefix: "/sales", label: () => "Sales" },
  { prefix: "/hr", label: () => "HR" },
  { prefix: "/operations", label: () => "Operations" },
  { prefix: "/management", label: () => "Management" },
  { prefix: "/trainer", label: () => "Team" },
  { prefix: "/training/content-editor", label: () => "Training Content Editor" },
];

export function getPageTitle(pathname: string, groups: NavGroup[], language: Language): string {
  if (pathname === "/") return t(language).dashboard;

  const allLinks = groups.flatMap((g) => g.links);
  const bestLinkMatch = allLinks
    .filter((link) => pathname === link.href || pathname.startsWith(link.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (bestLinkMatch) return bestLinkMatch.label;

  const bestFallback = FALLBACK_PAGE_TITLES.filter(
    (f) => pathname === f.prefix || pathname.startsWith(f.prefix + "/")
  ).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (bestFallback) return bestFallback.label(language);

  return t(language).appName;
}
