import { prisma } from "@/lib/prisma";
import type { LeadStage, LeadSource } from "@prisma/client";
import { sendEmail } from "@/lib/email";
import { postSlackDMToOwner } from "@/lib/slack";
import { csvEscape } from "@/lib/export";
import { formatPhone } from "@/lib/formatPhone";
import { businessDayRangeUtc, businessMonthRangeUtc } from "@/lib/timezone";

// Mirrors the Pricing Calculator's SERVICES/SERVICE_LABELS in
// src/content/sales-pricing-tool.html exactly (same key strings) — a lead
// submitted with one of these services gets an auto-generated draft quote
// (see notifyNewLead's caller in the lead-form action) that opens straight
// into the calculator, pre-seeded with the same service. "commercial" is
// the one exception: there's no pricing logic for it in the tool at all,
// so it's shown for lead capture only — no minimum shown, no auto-quote.
export const LEAD_SERVICE_OPTIONS: {
  key: string;
  label: string;
  minPrice: number | null;
  sqftApplicable: boolean;
  inPricingTool: boolean;
}[] = [
  { key: "standard", label: "Standard Clean", minPrice: 200, sqftApplicable: true, inPricingTool: true },
  { key: "alacarte", label: "A la Carte", minPrice: null, sqftApplicable: false, inPricingTool: true },
  { key: "deep", label: "Top to Bottom Deep Clean", minPrice: 300, sqftApplicable: true, inPricingTool: true },
  { key: "movein", label: "Move In / Move Out", minPrice: 350, sqftApplicable: true, inPricingTool: true },
  { key: "construction", label: "Post Construction", minPrice: null, sqftApplicable: true, inPricingTool: true },
  { key: "housekeeping", label: "Housekeeping", minPrice: null, sqftApplicable: false, inPricingTool: true },
  { key: "airbnb", label: "Airbnb Turnover", minPrice: null, sqftApplicable: true, inPricingTool: true },
  { key: "commercial", label: "Commercial Cleaning", minPrice: null, sqftApplicable: false, inPricingTool: false },
];

export const LEAD_SERVICE_LABELS: Record<string, string> = Object.fromEntries(
  LEAD_SERVICE_OPTIONS.map((s) => [s.key, s.label])
);

// The public lead form's "How often would you like this cleaned?" dropdown
// — a lead-qualification question, distinct from the Pricing Calculator's
// own recurring-discount frequency selector (which has no "As Needed" or
// "Unsure" option, since every quote it builds needs one concrete billing
// cadence). Stored as a plain label on the Lead, same as serviceInterest.
export const LEAD_FREQUENCY_OPTIONS: { key: string; label: string }[] = [
  { key: "onetime", label: "One-Time" },
  { key: "weekly", label: "Weekly" },
  { key: "biweekly", label: "Bi-Weekly" },
  { key: "triweekly", label: "Tri-Weekly" },
  { key: "monthly", label: "Monthly" },
  { key: "asneeded", label: "As Needed" },
  { key: "unsure", label: "Unsure" },
];

export const LEAD_FREQUENCY_LABELS: Record<string, string> = Object.fromEntries(
  LEAD_FREQUENCY_OPTIONS.map((f) => [f.key, f.label])
);

export const LEAD_SOURCE_LABELS: Record<string, string> = {
  WEBSITE_FORM: "Website Form",
  PHONE_CALL: "Phone Call",
  WALK_IN: "Walk-in",
  REFERRAL: "Referral",
  GOOGLE_ADS: "Google Ads",
  FACEBOOK_ADS: "Facebook Ads",
  NEXTDOOR: "Nextdoor",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  GOOGLE: "Google",
  CURRENT_CLIENT: "Current Client",
  LEAVE_BEHIND_CARD: "Leave-Behind Card",
  THUMBTACK: "Thumbtack",
  OTHER: "Other",
};

// Thumbtack's address fields joined as "address1[, address2], city, state
// zip" — deliberately NOT a dedicated city column; extractCityFromThumbtackAddress
// below reverses this exact join when an alert needs just the city back
// (e.g. after the original webhook payload is gone, on a later "release to
// pipeline"). Only ever meaningful for a Thumbtack-sourced lead's address —
// see src/lib/thumbtackLeads.ts, the only caller of either function.
export function buildThumbtackAddress(location: {
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
} | undefined): string | null {
  if (!location) return null;
  const stateZip = [location.state, location.zipCode].filter(Boolean).join(" ").trim();
  const parts = [location.address1, location.address2, location.city, stateZip]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(", ") : null;
}

// Reverses buildThumbtackAddress's exact join to recover just the city —
// city is always second-to-last (last is "state zip", which may itself be
// empty and so absent from the joined string).
export function extractCityFromThumbtackAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(", ").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? null;
  return parts[parts.length - 2] ?? null;
}

// The options shown on the public lead form's "How did you hear about us?"
// dropdown — a curated, ordered subset of LeadSource. Deliberately leaves
// out staff-only/manual-entry sources (PHONE_CALL, WALK_IN, GOOGLE_ADS,
// FACEBOOK_ADS) since those describe how *staff* logged a lead, not how a
// customer would describe discovering the business themselves.
export const LEAD_HOW_HEARD_OPTIONS: { value: string; label: string }[] = [
  { value: "INSTAGRAM", label: "Instagram" },
  { value: "FACEBOOK", label: "Facebook" },
  { value: "GOOGLE", label: "Google" },
  { value: "NEXTDOOR", label: "Nextdoor" },
  { value: "CURRENT_CLIENT", label: "Current Client" },
  { value: "REFERRAL", label: "Referral (friend/family)" },
  { value: "LEAVE_BEHIND_CARD", label: "Leave-Behind Card" },
  { value: "OTHER", label: "Other" },
];

const LEAD_SOURCE_ALIASES: Record<string, "GOOGLE_ADS" | "FACEBOOK_ADS" | "REFERRAL" | "NEXTDOOR" | "INSTAGRAM" | "FACEBOOK"> = {
  google: "GOOGLE_ADS",
  googleads: "GOOGLE_ADS",
  facebookads: "FACEBOOK_ADS",
  facebook: "FACEBOOK",
  fb: "FACEBOOK",
  referral: "REFERRAL",
  nextdoor: "NEXTDOOR",
  instagram: "INSTAGRAM",
  insta: "INSTAGRAM",
  ig: "INSTAGRAM",
};

// The public lead form always lives on the website, so it defaults to
// WEBSITE_FORM — a ?src= query param lets an ad campaign's landing link
// (pointing at the same embedded form) tag itself instead, the same way
// job-board postings tag /apply/[slug] via ?src=indeed. This is now only
// a fallback/pre-fill for the visible "How did you hear about us?"
// dropdown — the customer's own answer on submit is authoritative.
export function parseLeadSource(
  raw: string | null | undefined
): "WEBSITE_FORM" | "GOOGLE_ADS" | "FACEBOOK_ADS" | "REFERRAL" | "NEXTDOOR" | "INSTAGRAM" | "FACEBOOK" {
  const key = (raw ?? "").trim().toLowerCase();
  return LEAD_SOURCE_ALIASES[key] ?? "WEBSITE_FORM";
}

// Maps a ?src= campaign tag to a pre-selected option on the visible
// "How did you hear about us?" dropdown — only when it lands on one of the
// dropdown's own choices, so a paid-ads tag (which isn't a dropdown option)
// just leaves the field for the customer to fill in themselves.
export function guessHowHeardFromSrc(raw: string | null | undefined): string | null {
  const guess = parseLeadSource(raw);
  const isDropdownOption = LEAD_HOW_HEARD_OPTIONS.some((o) => o.value === guess);
  return isDropdownOption ? guess : null;
}

// Standard click-through attribution, captured from the lead form URL's
// query string alongside (not replacing) ?src= — e.g. a Facebook/Instagram
// ad landing on /lead-form?utm_source=facebook&utm_medium=cpc&... Every
// field is optional; most leads (organic, referral, walk-in) will never
// have any of these.
export interface LeadUtmParams {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
}

export function parseLeadUtmParams(searchParams: URLSearchParams): LeadUtmParams {
  const get = (key: string) => searchParams.get(key)?.trim() || null;
  return {
    utmSource: get("utm_source"),
    utmMedium: get("utm_medium"),
    utmCampaign: get("utm_campaign"),
    utmContent: get("utm_content"),
  };
}

export const LEAD_STAGE_LABELS: Record<string, string> = {
  NEW_INQUIRY: "New Inquiry",
  CONTACTED: "Contacted",
  QUOTED: "Quoted",
  WON: "Won",
  LOST: "Lost",
  SCAM: "Scam",
  UNABLE_TO_CONTACT: "Unable to Contact",
};

export const LEAD_STAGE_TONE: Record<string, string> = {
  NEW_INQUIRY: "bg-neutral-100 text-neutral-600",
  CONTACTED: "bg-amber-100 text-amber-700",
  QUOTED: "bg-brand-100 text-brand-700",
  WON: "bg-green-100 text-green-700",
  LOST: "bg-red-100 text-red-700",
  SCAM: "bg-neutral-800 text-white",
  // Muted/neutral, deliberately not red or green — this is a paused state,
  // not a decided outcome, so it shouldn't read as either a win or a loss.
  UNABLE_TO_CONTACT: "bg-neutral-200 text-neutral-700",
};

export const LEAD_PIPELINE_COLUMNS: { stage: LeadStage; label: string }[] = [
  { stage: "NEW_INQUIRY", label: "New Inquiry" },
  { stage: "CONTACTED", label: "Contacted" },
  { stage: "QUOTED", label: "Quoted" },
  { stage: "WON", label: "Won" },
];

// Stages pulled off the active pipeline board/list/callback reminders but
// kept fully on file — LOST (a decided outcome), SCAM (never actionable
// work for a rep), and UNABLE_TO_CONTACT (a paused non-outcome: staff
// couldn't reach the lead, not a won/lost decision). Scam and Unable to
// Contact each still get their own separate archive page/count (see
// getScamLeads/getUnableToContactLeads/getLostLeads) rather than being
// merged into one "archived" bucket, since they're different concepts the
// owner wants to tell apart. This one constant drives the Lead Pipeline
// board's query, loadLeadKpis' openLeads/overdueFollowUps queries,
// getTodayCardData's followUps query, and getLeadFunnelBySource's "open"
// bucket — see each call site.
export const ARCHIVED_LEAD_STAGES: LeadStage[] = ["LOST", "SCAM", "UNABLE_TO_CONTACT"];

// Spread into every rep/owner-facing list, KPI, digest, funnel, export, and
// queue query over the Lead model — a Thumbtack lead held in quarantine for
// owner review, or one the owner has confirmed was Thumbtack's own test
// delivery, must never appear in any of them (see src/lib/thumbtackLeads.ts
// and this PR's own description). Both flags are checked independently
// (never just one): `isTest` can be set on a lead that's already been
// released from quarantine (quarantined: false), and must still exclude it
// forever.
export const EXCLUDE_QUARANTINED_OR_TEST = { quarantined: false, isTest: false } as const;

// The one obvious "move it forward" action for each pipeline-board column —
// anything else (mark lost, jump stages) lives on the lead's own detail page.
export const PRIMARY_NEXT_LEAD_STAGE: Record<string, { stage: LeadStage; label: string } | undefined> = {
  NEW_INQUIRY: { stage: "CONTACTED", label: "Mark Contacted" },
  CONTACTED: { stage: "QUOTED", label: "Mark Quoted" },
  QUOTED: { stage: "WON", label: "Mark Won" },
};

// Everyone who should be bcc'd on a new-lead alert email beyond the single
// `to` recipient: every active, non-test Sales Rep, plus every active,
// non-test Office Assistant who's been granted SALES_LEADS area access
// (any AreaAccess row for that area — view or edit, doesn't matter, per the
// owner's own confirmed rule for "who handles new inquiries"). Exported so
// tests can assert on it directly.
export async function getNewLeadAlertBccEmails(excludeEmail?: string | null): Promise<string[]> {
  const [salesReps, officeAssistants] = await Promise.all([
    prisma.user.findMany({
      where: { role: "SALES_REP", active: true, isTestAccount: false },
      select: { email: true },
    }),
    prisma.user.findMany({
      where: {
        role: "OFFICE_ASSISTANT",
        active: true,
        isTestAccount: false,
        areaAccess: { some: { area: "SALES_LEADS" } },
      },
      select: { email: true },
    }),
  ]);

  const emails = new Set<string>();
  for (const u of [...salesReps, ...officeAssistants]) {
    if (excludeEmail && u.email.toLowerCase() === excludeEmail.toLowerCase()) continue;
    emails.add(u.email);
  }
  return [...emails];
}

// Pings the owner (email + best-effort Slack DM) whenever a new lead comes
// in from the public website form — response-time is a tracked KPI, so fast
// visibility matters here more than it does for most notifications.
// Best-effort: never blocks or throws, since a missed notification shouldn't
// fail the form submission itself.
// `sendEmailFn` is injectable (same DI convention as MessageSenders in
// src/lib/messageSenders.ts) so tests can spy on the bcc list this builds
// without a mocking framework.
export async function notifyNewLead(
  lead: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string;
    serviceInterest: string | null;
    message: string | null;
    source?: LeadSource;
    address?: string | null;
    thumbtackLeadPrice?: number | null;
    thumbtackRequestUrl?: string | null;
  },
  sendEmailFn: typeof sendEmail = sendEmail
) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
  const profileUrl = `${appUrl}/sales/leads/${lead.id}`;
  const isThumbtack = lead.source === "THUMBTACK";

  const originLine = isThumbtack
    ? `${lead.firstName} ${lead.lastName} is a new Thumbtack lead.`
    : lead.source === "PHONE_CALL"
      ? `${lead.firstName} ${lead.lastName} was just logged from a phone call-in.`
      : `${lead.firstName} ${lead.lastName} just submitted the website lead form.`;

  // Thumbtack's own payload never includes an email at all — this alert
  // deliberately has no "Email:" line for it (unlike every other source,
  // which always has one), and shows the lead price/city/request link
  // instead, same source-specific shape this alert already has for
  // PHONE_CALL vs the website form above.
  const summaryLines = isThumbtack
    ? [
        originLine,
        "",
        `Phone: ${lead.phone || "(none provided)"}`,
        ...(lead.serviceInterest ? [`Service: ${lead.serviceInterest}`] : []),
        ...(() => {
          const city = extractCityFromThumbtackAddress(lead.address);
          return city ? [`City: ${city}`] : [];
        })(),
        ...(lead.thumbtackLeadPrice != null ? [`Lead price: $${lead.thumbtackLeadPrice.toFixed(2)}`] : []),
        "",
        `View this lead: ${profileUrl}`,
        ...(lead.thumbtackRequestUrl ? [`View on Thumbtack: ${lead.thumbtackRequestUrl}`] : []),
      ]
    : [
        originLine,
        "",
        ...(lead.email ? [`Email: ${lead.email}`] : []),
        `Phone: ${lead.phone}`,
        ...(lead.serviceInterest ? [`Interested in: ${lead.serviceInterest}`] : []),
        ...(lead.message ? ["", `Message: ${lead.message}`] : []),
        "",
        `View this lead: ${profileUrl}`,
      ];

  const notifyEmail = process.env.SALES_NOTIFY_EMAIL || process.env.MS_GRAPH_SENDER_EMAIL;
  if (notifyEmail) {
    try {
      const bcc = await getNewLeadAlertBccEmails(notifyEmail);
      await sendEmailFn({
        to: notifyEmail,
        subject: `New lead: ${lead.firstName} ${lead.lastName}`,
        body: summaryLines.join("\n"),
        ...(bcc.length ? { bcc } : {}),
      });
    } catch {
      // Swallow — a notification failure should never break the lead form.
    }
  }

  await postSlackDMToOwner(
    [`:tada: New lead: *${lead.firstName} ${lead.lastName}*`, `<${profileUrl}|View lead>`].join("\n")
  );
}

export type FollowUpUrgency = "overdue" | "due_today";

// The one place "is this follow-up due or overdue" is decided — Sales's
// Callbacks list and Home's Today card must never disagree, so both call
// this instead of each doing their own date-vs-now comparison.
// Only call this on a followUpDueAt you already know is < end of today's
// business day — i.e. "due or overdue" — never on a future date; it
// doesn't handle the "upcoming" case because neither caller needs it.
export function getFollowUpUrgency(followUpDueAt: Date, now: Date = new Date()): FollowUpUrgency {
  const { start } = businessDayRangeUtc(now);
  return followUpDueAt < start ? "overdue" : "due_today";
}

function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export interface AttentionLead {
  id: string;
  firstName: string;
  lastName: string;
  stage: LeadStage;
  reason: "new" | "overdue_followup";
  since: string; // createdAt for "new", followUpDueAt for "overdue_followup"
}

export interface LeadKpis {
  avgResponseHours: number | null; // NEW_INQUIRY -> firstContactedAt, last 30 days
  pipelineValue: number; // sum of estimatedValue for leads not yet Won/Lost
  openLeadCount: number;
  needsAttention: AttentionLead[];
  bySource: {
    source: string;
    label: string;
    leadCount: number;
    wonCount: number;
    amountSpent: number;
    costPerLead: number | null;
    costPerWon: number | null;
  }[];
}

export async function loadLeadKpis(): Promise<LeadKpis> {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [respondedLeads, openLeads, newUncontacted, overdueFollowUps, monthSpend, leadsThisMonth] =
    await Promise.all([
      prisma.lead.findMany({
        where: {
          firstContactedAt: { not: null },
          createdAt: { gte: thirtyDaysAgo },
          stage: { not: "SCAM" },
          ...EXCLUDE_QUARANTINED_OR_TEST,
        },
        select: { createdAt: true, firstContactedAt: true },
      }),
      prisma.lead.findMany({
        where: { stage: { notIn: ["WON", ...ARCHIVED_LEAD_STAGES] }, ...EXCLUDE_QUARANTINED_OR_TEST },
        select: { estimatedValue: true },
      }),
      // Every New Inquiry needs a first response, regardless of age — unlike
      // overdue follow-ups, this doesn't wait for someone to have set a due
      // date, since a brand-new lead nobody has touched yet is exactly the
      // case a due date wouldn't exist for.
      prisma.lead.findMany({
        where: { stage: "NEW_INQUIRY", ...EXCLUDE_QUARANTINED_OR_TEST },
        select: { id: true, firstName: true, lastName: true, stage: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      prisma.lead.findMany({
        where: {
          stage: { notIn: ["NEW_INQUIRY", "WON", ...ARCHIVED_LEAD_STAGES] },
          followUpDueAt: { not: null, lt: businessDayRangeUtc().start },
          ...EXCLUDE_QUARANTINED_OR_TEST,
        },
        select: { id: true, firstName: true, lastName: true, stage: true, followUpDueAt: true },
        orderBy: { followUpDueAt: "asc" },
      }),
      prisma.leadSourceSpend.findMany({ where: { monthKey: currentMonthKey() } }),
      // Deliberately left unfiltered by stage (SCAM included) — this already
      // counted LOST in its lead-count denominator before SCAM existed, so
      // leaving SCAM unexcluded is consistent with that existing precedent,
      // not a new redefinition. Excluding it would change costPerLead/
      // costPerWon's current numbers, which isn't this fix's call to make
      // unilaterally — flagged explicitly in this PR rather than decided
      // silently either way. Quarantined/test leads ARE excluded here
      // though (unlike SCAM) — a held-for-review or confirmed-test
      // Thumbtack delivery was never a real acquisition cost data point.
      prisma.lead.groupBy({
        by: ["source", "stage"],
        _count: true,
        where: {
          createdAt: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) },
          ...EXCLUDE_QUARANTINED_OR_TEST,
        },
      }),
    ]);

  const avgResponseHours = respondedLeads.length
    ? respondedLeads.reduce(
        (sum, l) => sum + (l.firstContactedAt!.getTime() - l.createdAt.getTime()) / 3_600_000,
        0
      ) / respondedLeads.length
    : null;

  const pipelineValue = openLeads.reduce((sum, l) => sum + (l.estimatedValue ?? 0), 0);

  const bySourceMap = new Map<LeadSource, { leadCount: number; wonCount: number }>();
  for (const row of leadsThisMonth) {
    const entry = bySourceMap.get(row.source) ?? { leadCount: 0, wonCount: 0 };
    entry.leadCount += row._count;
    if (row.stage === "WON") entry.wonCount += row._count;
    bySourceMap.set(row.source, entry);
  }
  const spendBySource = new Map(monthSpend.map((s) => [s.source, s.amountSpent]));
  const sources = new Set([...bySourceMap.keys(), ...spendBySource.keys()]);

  const bySource = Array.from(sources).map((source) => {
    const stats = bySourceMap.get(source) ?? { leadCount: 0, wonCount: 0 };
    const amountSpent = spendBySource.get(source) ?? 0;
    return {
      source,
      label: LEAD_SOURCE_LABELS[source] ?? source,
      leadCount: stats.leadCount,
      wonCount: stats.wonCount,
      amountSpent,
      // costPerLead = monthly actual spend ÷ all-received lead count for
      // this source (Scam included, unchanged from before Scam existed —
      // still awaiting the owner's explicit decision on whether to exclude
      // it, per the comment on the groupBy query above; neither this
      // formula nor its Scam-inclusion has been changed here).
      costPerLead: amountSpent > 0 && stats.leadCount > 0 ? amountSpent / stats.leadCount : null,
      // costPerWon = spend ÷ WON lead count — Scam was never part of this
      // denominator (a Scam lead is never WON), so no change was possible
      // here either way.
      costPerWon: amountSpent > 0 && stats.wonCount > 0 ? amountSpent / stats.wonCount : null,
    };
  });

  const needsAttention: AttentionLead[] = [
    ...newUncontacted.map((l) => ({
      id: l.id,
      firstName: l.firstName,
      lastName: l.lastName,
      stage: l.stage,
      reason: "new" as const,
      since: l.createdAt.toISOString(),
    })),
    ...overdueFollowUps.map((l) => ({
      id: l.id,
      firstName: l.firstName,
      lastName: l.lastName,
      stage: l.stage,
      reason: "overdue_followup" as const,
      since: l.followUpDueAt!.toISOString(),
    })),
  ].sort((a, b) => new Date(a.since).getTime() - new Date(b.since).getTime());

  return {
    avgResponseHours,
    pipelineValue,
    openLeadCount: openLeads.length,
    needsAttention,
    bySource,
  };
}

// Proactive Slack nudge (src/lib/leadDigestScheduler.ts) so overdue/
// uncontacted leads don't sit unnoticed until someone happens to open the
// Sales dashboard — mirrors buildHrDigestMessage's format.
export function buildLeadDigestMessage(items: AttentionLead[]): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const lines = items.map((item) => {
    const label =
      item.reason === "new"
        ? `New — not yet contacted since ${new Date(item.since).toLocaleDateString()}`
        : `Follow-up overdue since ${new Date(item.since).toLocaleDateString()}`;
    return `• <${appUrl}/sales/leads/${item.id}|${item.firstName} ${item.lastName}> — ${label}`;
  });
  return [":email: *Leads Needing Attention*", "", ...lines].join("\n");
}

// Mirrors the Pricing Calculator's CITY_DATA keys in
// src/content/sales-pricing-tool.html exactly — used to best-effort match
// a submitted street address to one of its known cities (for the city
// premium) when auto-generating a quote. Falls back to "Other" (no
// premium) rather than guessing wrong.
const PRICING_TOOL_CITIES = [
  "Corona Del Mar",
  "Rancho Santa Margarita",
  "Laguna Beach",
  "Laguna Niguel",
  "Irvine",
  "Huntington Beach",
  "Costa Mesa",
  "Newport Beach",
  "Dana Point",
  "Mission Viejo",
  "Lake Forest",
  "San Clemente",
  "Aliso Viejo",
  "San Juan Capistrano",
  "Laguna Hills",
  "Tustin",
];

export function matchCityFromAddress(address: string | null): string {
  if (!address) return "Other";
  const lower = address.toLowerCase();
  const match = PRICING_TOOL_CITIES.find((city) => lower.includes(city.toLowerCase()));
  return match ?? "Other";
}

// Pulls a 5-digit ZIP out of a full address string ("123 Main St, Irvine,
// CA 92618") — depends on the lead form asking for the complete address
// including city and ZIP, not just a street address.
export function extractZipFromAddress(address: string | null): string {
  if (!address) return "";
  const match = address.match(/\b(\d{5})(?:-\d{4})?\b/);
  return match ? match[1] : "";
}

function slugifyQuoteId(clientName: string): string {
  const base = clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  const mmdd = `${String(new Date().getMonth() + 1).padStart(2, "0")}${String(new Date().getDate()).padStart(2, "0")}`;
  return `${base || "lead"}-${mmdd}`;
}

// Auto-creates a draft quote (in the same SalesToolData "quote:<id>" shape
// the Pricing Calculator's saveQuoteForClient() writes) from a freshly
// submitted lead, so a real quote already exists and is linked (via the
// returned id, set as Lead.quoteKey) the moment staff open it — no price is
// computed here (that stays entirely inside the Pricing Calculator's own
// formula, so there's exactly one place that formula lives); this just
// seeds the inputs (service, sqft, city, contact info) so the calculator
// shows a live number the instant it's opened. Returns null for services
// with no pricing-tool formula (e.g. Commercial Cleaning).
export async function createDraftQuoteForLead(lead: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string | null;
  message: string | null;
  serviceKey: string;
  squareFootage: number | null;
}): Promise<string | null> {
  const serviceOption = LEAD_SERVICE_OPTIONS.find((s) => s.key === lead.serviceKey);
  if (!serviceOption || !serviceOption.inPricingTool) return null;

  const clientName = `${lead.firstName} ${lead.lastName}`.trim();
  const baseId = slugifyQuoteId(clientName);
  let id = baseId;
  // Avoid clobbering an existing quote of the same client-name+date.
  for (let suffix = 2; await prisma.salesToolData.findUnique({ where: { key: `quote:${id}` } }); suffix++) {
    id = `${baseId}-${suffix}`;
  }

  const city = matchCityFromAddress(lead.address);
  const sqft = serviceOption.sqftApplicable ? lead.squareFootage ?? 1800 : 1800;
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  const quote = {
    clientName,
    id,
    phone: lead.phone,
    clientEmail: lead.email,
    zip: extractZipFromAddress(lead.address),
    city,
    address: lead.address ?? "",
    walkthroughDate: "",
    collectedVia: "leadform",
    collectedDate: today,
    service: lead.serviceKey,
    frequency: "One-Time",
    low: "",
    high: "",
    suggested: "",
    time: "",
    timeLowHrs: 0,
    timeHighHrs: 0,
    validUntil: "",
    addons: { linens: false, baseboards: false, laundry: false, fridge: false, oven: false, glass: false, pet: false },
    mailbox: "",
    sender: "",
    homeDetails: { bedrooms: 0, fullBaths: 0, halfBaths: 0, floorTypes: {}, floorDetails: "", notes: lead.message ?? "" },
    formState: {
      service: lead.serviceKey,
      sqft,
      condition: "moderate",
      frequency: "onetime",
      addons: {},
      areaQty: {},
      glassDoors: 0,
      hkHours: 4,
      hkTerm: "monthly",
      pcTeamSize: 2,
      airbnbFreq: 1,
      airbnbExtraLoads: 0,
      targetMargin: 21,
      firstTimeClient: true,
      bedrooms: 0,
      fullBaths: 0,
      halfBaths: 0,
      floorTypes: {},
      floorDetails: "",
      notes: lead.message ?? "",
      collectedVia: "leadform",
      collectedDate: today,
    },
    savedAt: nowIso,
    status: "pending",
    sentAt: null,
  };

  await prisma.salesToolData.create({ data: { key: `quote:${id}`, value: JSON.stringify(quote) } });
  return id;
}

interface CallInQuoteData {
  clientName?: string;
  phone?: string;
  clientEmail?: string;
  address?: string;
  service?: string;
  suggested?: string;
  collectedVia?: string;
  formState?: { sqft?: number };
}

// The reverse of createDraftQuoteForLead: a quote built from scratch in the
// Pricing Tool (Called-In, Walkthrough, or Other — any collection method,
// not just phone calls) has no Lead yet to auto-link the way a web-form
// submission gets one. Every time such a quote is saved, this makes sure a
// matching Lead exists and is linked via quoteKey, so no quote can be saved
// "in the quotes" without also landing on the Sales pipeline/dashboard.
// Reuses an existing Lead by email instead of creating a duplicate when one
// already exists (e.g. a repeat client, or a lead that already came in
// through the web form). No-ops (returns null) once there's genuinely not
// enough info yet to do anything useful with — a half-filled draft with no
// name, or a brand-new client with no email or phone to create a Lead for.
export async function syncLeadFromQuote(quoteId: string, quoteData: CallInQuoteData, authorId: string | null) {
  if (!quoteData.clientName) return null;

  // Already linked to this exact quote — nothing to do. Lead.quoteKey
  // isn't a unique column, so in principle more than one Lead could share
  // it — but unlike send-quote/route.ts's Scam check (an authorization
  // decision, where picking the wrong one of several matches could let a
  // blocked send through), this is purely an idempotency check: whichever
  // match findFirst returns, the answer to "is a Lead already linked here"
  // is still correctly "yes," so returning early is safe either way. Left
  // as findFirst rather than widened to findMany/an array, which would be
  // a larger, out-of-scope change to this function's single-Lead-or-null
  // return contract for a case judged genuinely lower-risk.
  const linked = await prisma.lead.findFirst({ where: { quoteKey: quoteId } });
  if (linked) return linked;

  const nameParts = quoteData.clientName.trim().split(/\s+/);
  const firstName = nameParts[0];
  const lastName = nameParts.slice(1).join(" ");
  const sqft = quoteData.formState?.sqft;
  const suggested = quoteData.suggested ? parseFloat(quoteData.suggested) : NaN;
  const serviceInterest = quoteData.service ? (LEAD_SERVICE_LABELS[quoteData.service] ?? quoteData.service) : null;
  const squareFootage = typeof sqft === "number" && sqft > 0 ? sqft : null;

  if (quoteData.clientEmail) {
    const existingByEmail = await prisma.lead.findFirst({
      where: { email: { equals: quoteData.clientEmail, mode: "insensitive" } },
      orderBy: { createdAt: "desc" },
    });
    if (existingByEmail) {
      const updated = await prisma.lead.update({
        where: { id: existingByEmail.id },
        data: {
          quoteKey: existingByEmail.quoteKey ?? quoteId,
          phone: existingByEmail.phone || quoteData.phone || existingByEmail.phone,
          address: existingByEmail.address || quoteData.address || null,
          serviceInterest: existingByEmail.serviceInterest || serviceInterest,
        },
      });
      await prisma.leadNote.create({
        data: {
          leadId: updated.id,
          authorId,
          body: "Automatically linked to a new quote saved in the Pricing Tool for this same email address.",
        },
      });
      return updated;
    }
  }

  // No existing Lead to link — only create a new one once there's enough
  // contact info to actually reach the person (both are required on Lead).
  if (!quoteData.phone || !quoteData.clientEmail) return null;

  const lead = await prisma.lead.create({
    data: {
      firstName,
      lastName,
      email: quoteData.clientEmail,
      phone: quoteData.phone,
      address: quoteData.address || null,
      source: "PHONE_CALL",
      serviceInterest,
      squareFootage,
      // Starts at Quoted, not the default New Inquiry — a quote already
      // exists by the time this Lead is created, so "new inquiry" would
      // misrepresent where the deal actually is (and could wrongly trip
      // the stale-new-inquiry attention alert).
      stage: "QUOTED",
      estimatedValue: Number.isFinite(suggested) ? suggested : null,
      quoteKey: quoteId,
    },
  });

  await prisma.leadNote.create({
    data: {
      leadId: lead.id,
      authorId,
      body: "Automatically created from a quote saved in the Pricing Tool.",
    },
  });

  await notifyNewLead(lead);

  return lead;
}

export async function getLeadSourceSpend(monthKey: string = currentMonthKey()) {
  return prisma.leadSourceSpend.findMany({ where: { monthKey } });
}

export async function setLeadSourceSpendAmount(
  source: LeadSource,
  amountSpent: number,
  monthKey: string = currentMonthKey()
) {
  await prisma.leadSourceSpend.upsert({
    where: { source_monthKey: { source, monthKey } },
    create: { source, monthKey, amountSpent },
    update: { amountSpent },
  });
}

// Page copy + toggles for the three built-in "soft" fields on the public
// lead form (address/service interest/message) — kept in the same
// SalesToolData key-value store the rest of Sales already uses (goal,
// actuals), so relabeling or hiding one of these needs no migration. The
// core fields (name/email/phone) stay fixed: too much of the app — SMS,
// email, dedup-by-email — depends on them always being present.
const FORM_CONFIG_KEY = "leadform:config";

export interface LeadFormConfig {
  headline: string;
  intro: string;
  submitLabel: string;
  addressEnabled: boolean;
  addressRequired: boolean;
  addressLabel: string;
  serviceInterestEnabled: boolean;
  serviceInterestRequired: boolean;
  serviceInterestLabel: string;
  messageEnabled: boolean;
  messageRequired: boolean;
  messageLabel: string;
}

export const DEFAULT_LEAD_FORM_CONFIG: LeadFormConfig = {
  headline: "Get a Free Cleaning Quote",
  intro:
    "Tell us a little about what you need, and someone from Mama's Cleaning Crew will reach out shortly.",
  submitLabel: "Get My Free Quote",
  addressEnabled: true,
  addressRequired: false,
  addressLabel: "Home Address (street, city, and zip code)",
  serviceInterestEnabled: true,
  serviceInterestRequired: false,
  serviceInterestLabel: "What service are you interested in?",
  messageEnabled: true,
  messageRequired: false,
  messageLabel: "Anything else we should know?",
};

export async function getLeadFormConfig(): Promise<LeadFormConfig> {
  const row = await prisma.salesToolData.findUnique({ where: { key: FORM_CONFIG_KEY } });
  if (!row) return DEFAULT_LEAD_FORM_CONFIG;
  try {
    return { ...DEFAULT_LEAD_FORM_CONFIG, ...(JSON.parse(row.value) as Partial<LeadFormConfig>) };
  } catch {
    return DEFAULT_LEAD_FORM_CONFIG;
  }
}

export async function setLeadFormConfig(config: LeadFormConfig): Promise<void> {
  await prisma.salesToolData.upsert({
    where: { key: FORM_CONFIG_KEY },
    create: { key: FORM_CONFIG_KEY, value: JSON.stringify(config) },
    update: { value: JSON.stringify(config) },
  });
}

export async function getActiveLeadFormFields() {
  return prisma.leadFormField.findMany({ orderBy: { order: "asc" } });
}

// All-time conversion funnel by source — complements the Sales dashboard's
// this-month Source ROI table (spend-focused) with a longer-view "which
// sources actually turn into paying jobs" answer, mirroring the Recruiting
// pipeline's Applicants-by-Source table.
export async function getLeadFunnelBySource() {
  const rows = await prisma.lead.groupBy({ by: ["source", "stage"], _count: true, where: EXCLUDE_QUARANTINED_OR_TEST });

  const bySource = new Map<
    string,
    { total: number; won: number; lost: number; scam: number; unableToContact: number; open: number }
  >();
  for (const row of rows) {
    const entry =
      bySource.get(row.source) ?? { total: 0, won: 0, lost: 0, scam: 0, unableToContact: 0, open: 0 };
    // total stays fully inclusive (the correct "all-received" figure, never
    // hidden), but a scam-classified or unable-to-contact lead must not
    // count as open/working pipeline — each gets its own bucket instead of
    // falling into the else branch the way it would have before these
    // stages existed.
    entry.total += row._count;
    if (row.stage === "WON") entry.won += row._count;
    else if (row.stage === "LOST") entry.lost += row._count;
    else if (row.stage === "SCAM") entry.scam += row._count;
    // Unable to Contact is a paused non-outcome, not active/open work — give
    // it its own bucket rather than lumping it into "open" (which would
    // overstate how much of the pipeline is actually being worked) or into
    // won/lost (it's neither).
    else if (row.stage === "UNABLE_TO_CONTACT") entry.unableToContact += row._count;
    else entry.open += row._count;
    bySource.set(row.source, entry);
  }

  return Array.from(bySource.entries())
    .map(([source, stats]) => ({
      source,
      label: LEAD_SOURCE_LABELS[source] ?? source,
      total: stats.total,
      open: stats.open,
      won: stats.won,
      lost: stats.lost,
      scam: stats.scam,
      unableToContact: stats.unableToContact,
      // Win rate already only ever divided won/(won+lost) — scam and
      // unable-to-contact were never part of that denominator either, so no
      // change needed to that. null (not 0) when there's no decided
      // business yet, matching salesDashboard.ts's own winRate — 0% would
      // otherwise misread as "no wins" rather than "nothing decided either
      // way."
      winRatePct:
        stats.won + stats.lost > 0 ? Math.round((stats.won / (stats.won + stats.lost)) * 100) : null,
    }))
    .sort((a, b) => b.total - a.total);
}

// Lost leads are pulled off the active pipeline board (same treatment as
// Rejected/Benched applicants), but stay fully on file — this is the one
// place to browse all of them, since the board itself only shows a count.
export async function getLostLeads() {
  const leads = await prisma.lead.findMany({
    where: { stage: "LOST", ...EXCLUDE_QUARANTINED_OR_TEST },
    include: {
      stageChanges: {
        where: { toStage: "LOST" },
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { changedBy: { select: { name: true } } },
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  return leads.map((l) => {
    const lostChange = l.stageChanges[0];
    return {
      id: l.id,
      firstName: l.firstName,
      lastName: l.lastName,
      source: l.source,
      estimatedValue: l.estimatedValue,
      lostReason: l.lostReason,
      lostAt: lostChange?.createdAt ?? l.updatedAt,
      lostByName: lostChange?.changedBy?.name ?? null,
    };
  });
}

// Mirrors getLostLeads()'s shape exactly — Scam-classified leads get their
// own archive/browse page, kept separate from Lost rather than merged into
// one generic "archived" listing, since the owner wants to tell them apart.
export async function getScamLeads() {
  const leads = await prisma.lead.findMany({
    where: { stage: "SCAM", ...EXCLUDE_QUARANTINED_OR_TEST },
    include: {
      stageChanges: {
        where: { toStage: "SCAM" },
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { changedBy: { select: { name: true } } },
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  return leads.map((l) => {
    const scamChange = l.stageChanges[0];
    return {
      id: l.id,
      firstName: l.firstName,
      lastName: l.lastName,
      source: l.source,
      estimatedValue: l.estimatedValue,
      scamReason: l.scamReason,
      scamAt: scamChange?.createdAt ?? l.updatedAt,
      scamByName: scamChange?.changedBy?.name ?? null,
      updatedAt: l.updatedAt,
    };
  });
}

// Unable-to-Contact leads are paused off the active pipeline board exactly
// like Lost ones (same ARCHIVED_LEAD_STAGES treatment), but this is never a
// decided outcome — there's no lostReason-equivalent text field, just who
// paused it and when. Mirrors getLostLeads' own shape closely. Kept as its
// own separate archive/count from getScamLeads — Scam and Unable to Contact
// are different concepts the owner wants to tell apart, not merged into one
// generic "archived" listing.
export async function getUnableToContactLeads() {
  const leads = await prisma.lead.findMany({
    where: { stage: "UNABLE_TO_CONTACT", ...EXCLUDE_QUARANTINED_OR_TEST },
    include: {
      stageChanges: {
        where: { toStage: "UNABLE_TO_CONTACT" },
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { changedBy: { select: { name: true } } },
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  return leads.map((l) => {
    const change = l.stageChanges[0];
    return {
      id: l.id,
      firstName: l.firstName,
      lastName: l.lastName,
      source: l.source,
      estimatedValue: l.estimatedValue,
      markedAt: change?.createdAt ?? l.updatedAt,
      markedByName: change?.changedBy?.name ?? null,
    };
  });
}

// excludeScam=false (default) is the "all-received" export — every lead
// that ever came in, scam-classified or not, clearly labeled by its Stage
// column. excludeScam=true is the "filtered" export, matching the app's
// normal working view (scams already excluded from the pipeline/KPIs) —
// the two are deliberately kept as the same function with a flag rather
// than two near-duplicate query builders.
export async function buildLeadExportCsv({ excludeScam = false }: { excludeScam?: boolean } = {}): Promise<string> {
  const leads = await prisma.lead.findMany({
    // A quarantined/test Thumbtack lead is excluded from BOTH export modes,
    // unlike Scam (which "all-received" deliberately still includes) — it
    // was never released to the sales team in the first place, so there's
    // nothing "received" about it from their point of view yet.
    where: { ...(excludeScam ? { stage: { not: "SCAM" } } : {}), ...EXCLUDE_QUARANTINED_OR_TEST },
    orderBy: { createdAt: "desc" },
  });

  const headers = [
    "First Name",
    "Last Name",
    "Email",
    "Phone",
    "Address",
    "Source",
    "Stage",
    "Service Interest",
    "Cleaning Frequency",
    "Estimated Value",
    "Quote Reference",
    "Lost Reason",
    "Scam Reason",
    "Created At",
    "First Contacted At",
    "Follow-up Due",
  ];

  const lines = [headers.join(",")];
  for (const l of leads) {
    lines.push(
      [
        csvEscape(l.firstName),
        csvEscape(l.lastName),
        csvEscape(l.email),
        csvEscape(formatPhone(l.phone)),
        csvEscape(l.address),
        csvEscape(LEAD_SOURCE_LABELS[l.source] ?? l.source),
        csvEscape(LEAD_STAGE_LABELS[l.stage] ?? l.stage),
        csvEscape(l.serviceInterest),
        csvEscape(l.frequency),
        csvEscape(l.estimatedValue),
        csvEscape(l.quoteKey),
        csvEscape(l.lostReason),
        csvEscape(l.scamReason),
        csvEscape(l.createdAt.toISOString()),
        csvEscape(l.firstContactedAt ? l.firstContactedAt.toISOString() : null),
        csvEscape(l.followUpDueAt ? l.followUpDueAt.toISOString() : null),
      ].join(",")
    );
  }

  return lines.join("\n");
}

// Direction A of the Lead <-> Pricing Tool Won/Lost sync (direction B lives
// in src/app/api/sales/storage/route.ts, triggered when the quote itself
// changes) — called when a Lead's own stage moves to Won/Lost so its linked
// quote (if any) reflects the same outcome. Best-effort: a missing or
// malformed quote record just means there's nothing to sync.
export async function syncQuoteStatusForLead(
  quoteKey: string | null,
  status: "won" | "lost"
): Promise<void> {
  if (!quoteKey) return;
  const key = `quote:${quoteKey}`;
  const row = await prisma.salesToolData.findUnique({ where: { key } });
  if (!row) return;
  try {
    const data = JSON.parse(row.value) as { status?: string; wonAt?: string | null };
    if (data.status === status) return;
    data.status = status;
    if (status === "won") data.wonAt = new Date().toISOString();
    await prisma.salesToolData.update({ where: { key }, data: { value: JSON.stringify(data) } });
  } catch {
    // Malformed quote JSON — best-effort sync, skip silently.
  }
}

// Calendar-month Won/Lost lead counts, from LeadStageChange rather than the
// quote blobs loadSalesDashboard's wonCount/lostCount are built from — this
// is the real, reliable record of when a lead actually reached that
// outcome, independent of whether its quote ever got a recalculated price
// (see the Item 2 diagnosis). The calendar month boundary here is the
// *business* timezone's (BUSINESS_TIMEZONE, via businessMonthRangeUtc), not
// the server process's own runtime timezone (Railway containers default to
// UTC) — a change near either edge of the month can otherwise land in the
// wrong month's count.
//
// Counts one outcome per lead, not one row per LeadStageChange: this asks,
// for each lead with at least one Won/Lost transition inside the business-
// timezone month window, "what was its *latest* Won/Lost transition in that
// window?" and tallies leads by that answer (the `distinct: ["leadId"]` +
// `orderBy: { createdAt: "desc" }` combination keeps exactly the most recent
// matching row per lead). This intentionally differs from counting every
// matching row: a lead that was re-decided within the same month (e.g.
// Lost -> reopened -> Lost again, or Lost -> reopened -> Won) now counts
// exactly once, under whichever outcome it last landed on that month —
// rather than being counted twice, or having an earlier same-month Lost
// still counted after it was later overturned to Won. This is purely a
// smarter counting query over data that already exists: no LeadStageChange
// row is ever deleted or modified by this, and the full history (including
// a lead's earlier, superseded outcome in the same month) stays intact and
// readable from the lead's own detail page.
//
// Reliability caveat: this only guarantees accuracy for outcomes reached
// through this app's own code. Any pre-existing production data from
// before this tracking existed, or any direct database edit made outside
// the app, would have no corresponding LeadStageChange row and would be
// silently undercounted for whatever month the outcome actually happened
// in. Nothing is backfilled here to paper over that — unrelated to, and
// unchanged by, the per-lead-latest-outcome fix above.
export async function getMonthlyLeadOutcomeCounts(
  now: Date = new Date()
): Promise<{ wonThisMonth: number; lostThisMonth: number }> {
  const { start, end } = businessMonthRangeUtc(now);
  const latestOutcomes = await prisma.leadStageChange.findMany({
    where: {
      toStage: { in: ["WON", "LOST"] },
      createdAt: { gte: start, lt: end },
      // A still-quarantined or confirmed-test lead can't actually reach
      // WON/LOST (no one but Admin can even act on it) — this guards the
      // theoretical case anyway, via the same two flags every other
      // Lead-facing total excludes.
      lead: EXCLUDE_QUARANTINED_OR_TEST,
    },
    orderBy: { createdAt: "desc" },
    distinct: ["leadId"],
    select: { toStage: true },
  });
  let wonThisMonth = 0;
  let lostThisMonth = 0;
  for (const { toStage } of latestOutcomes) {
    if (toStage === "WON") wonThisMonth++;
    else if (toStage === "LOST") lostThisMonth++;
  }
  return { wonThisMonth, lostThisMonth };
}

// Eligible assignees for a lead — anyone with Sales department access, plus
// Admins (who implicitly have every department per resolveUserDepartments).
export async function getSalesTeamMembers() {
  return prisma.user.findMany({
    where: {
      active: true,
      isTestAccount: false,
      OR: [{ role: "ADMIN" }, { departmentAccess: { some: { department: "SALES" } } }],
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}
