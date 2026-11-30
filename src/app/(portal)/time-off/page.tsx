import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getMyTimeOffRequests, formatPlainDateDisplay } from "@/lib/timeOff";
import { t } from "@/lib/i18n";
import TimeOffRequestForm from "./TimeOffRequestForm";
import TimeOffRequestList, { type TimeOffRequestRow } from "./TimeOffRequestList";

export default async function TimeOffPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const labels = t(session.language);
  const requests = await getMyTimeOffRequests(session);
  const rows: TimeOffRequestRow[] = requests.map((r) => ({
    id: r.id,
    startDateDisplay: formatPlainDateDisplay(r.startDate),
    endDateDisplay: formatPlainDateDisplay(r.endDate),
    note: r.note,
    status: r.status,
  }));

  return (
    <div>
      <h1 className="mb-1 text-2xl font-semibold">{labels.timeOff}</h1>
      <p className="mb-6 text-sm text-neutral-500">{labels.timeOffSubtitle}</p>

      <div className="mb-6">
        <TimeOffRequestForm language={session.language} />
      </div>

      <div>
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
          {labels.timeOffMyRequestsHeading}
        </h2>
        <TimeOffRequestList requests={rows} language={session.language} />
      </div>
    </div>
  );
}
