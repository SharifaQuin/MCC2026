import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getTimeOffRequestsForOwner, formatPlainDateDisplay } from "@/lib/timeOff";
import { t } from "@/lib/i18n";
import TimeOffReviewQueue, { type TimeOffReviewRow } from "./TimeOffReviewQueue";

export default async function TimeOffReviewPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "ADMIN") redirect("/");

  const labels = t(session.language);
  const requests = await getTimeOffRequestsForOwner(session);
  const rows: TimeOffReviewRow[] = requests.map((r) => ({
    id: r.id,
    employeeName: r.employee.name,
    startDateDisplay: formatPlainDateDisplay(r.startDate),
    endDateDisplay: formatPlainDateDisplay(r.endDate),
    note: r.note,
    status: r.status,
    decidedByName: r.decidedBy?.name ?? null,
  }));

  return (
    <div>
      <h1 className="mb-1 text-2xl font-semibold">{labels.timeOffReviewHeading}</h1>
      <p className="mb-6 text-sm text-neutral-500">{labels.timeOffReviewSubtitle}</p>

      <TimeOffReviewQueue requests={rows} language={session.language} />
    </div>
  );
}
