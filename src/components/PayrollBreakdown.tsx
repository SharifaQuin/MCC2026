import type { PayrollAdjustmentView, PayrollJobLineView, PayrollReportTotals } from "@/lib/payroll";
import { t, type Language } from "@/lib/i18n";

function money(n: number) {
  return `$${n.toFixed(2)}`;
}

function formatDate(iso: string | null, language: Language) {
  if (!iso) return "—";
  const locale = language === "ES" ? "es-ES" : "en-US";
  return new Date(iso).toLocaleDateString(locale, { weekday: "short", month: "short", day: "2-digit" });
}

// Renders nothing for entries that were entered manually or imported from a
// plain CSV — those never populate reportTotals. Only entries imported from
// the scheduling platform's payroll report workbook get this detail.
export default function PayrollBreakdown({
  reportTotals,
  jobLines,
  adjustments,
  language,
}: {
  reportTotals: PayrollReportTotals | null;
  jobLines: PayrollJobLineView[];
  adjustments: PayrollAdjustmentView[];
  language: Language;
}) {
  const labels = t(language);
  if (!reportTotals) return null;

  const adjustmentsByType = new Map<string, number>();
  for (const a of adjustments) {
    adjustmentsByType.set(a.type, (adjustmentsByType.get(a.type) ?? 0) + a.amount);
  }

  // The report's "Time" total is job time only — travel time between jobs
  // comes in as its own adjustment line and gets added to it to arrive at
  // the employee's actual regular hours worked (shown as "reg" above).
  const travelHours = adjustments.filter((a) => /travel/i.test(a.type)).reduce((sum, a) => sum + a.hours, 0);

  return (
    <div className="mt-4 space-y-4">
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollPayout}</dt>
          <dd className="font-medium">{money(reportTotals.totalPayout)}</dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollJobs}</dt>
          <dd className="font-medium">{money(reportTotals.jobsPayout)}</dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollAdjustments}</dt>
          <dd className="font-medium">{money(reportTotals.adjustmentsPayout)}</dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollTime}</dt>
          <dd className="font-medium">
            {reportTotals.totalHours.toFixed(2)}h
            {travelHours > 0 && (
              <span className="ml-1 font-normal text-neutral-400">
                + {travelHours.toFixed(2)}h {labels.payrollTravelSuffix} = {(reportTotals.totalHours + travelHours).toFixed(2)}h {labels.payrollRegSuffix}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollAvgPayPerHour}</dt>
          <dd className="font-medium">{money(reportTotals.avgPayPerHour)}</dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-400">{labels.payrollEstimatedTime}</dt>
          <dd className="font-medium">{reportTotals.estimatedHours.toFixed(2)}h</dd>
        </div>
      </div>

      {adjustmentsByType.size > 0 && (
        <div className="flex flex-wrap gap-4 rounded-lg border border-neutral-200 bg-white p-4 text-sm">
          {Array.from(adjustmentsByType.entries()).map(([type, amount]) => (
            <div key={type}>
              <dt className="text-xs text-neutral-400">{type}</dt>
              <dd className="font-medium">{money(amount)}</dd>
            </div>
          ))}
        </div>
      )}

      {jobLines.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">{labels.payrollJobs}</h3>
          <div className="overflow-x-auto rounded-lg border border-neutral-200">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="bg-neutral-50 text-neutral-500">
                <tr>
                  <th className="px-3 py-2">{labels.payrollTableCustomer}</th>
                  <th className="px-3 py-2">{labels.payrollTableService}</th>
                  <th className="px-3 py-2">{labels.payrollTableDate}</th>
                  <th className="px-3 py-2">{labels.payrollTableClockIn}</th>
                  <th className="px-3 py-2">{labels.payrollTableClockOut}</th>
                  <th className="px-3 py-2">{labels.payrollTableActual}</th>
                  <th className="px-3 py-2">{labels.payrollTableServiceTime}</th>
                  <th className="px-3 py-2">{labels.payrollPayout}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {jobLines.map((j) => (
                  <tr key={j.id}>
                    <td className="px-3 py-2 font-medium text-neutral-800">{j.customer}</td>
                    <td className="px-3 py-2 text-neutral-600">{j.serviceType}</td>
                    <td className="px-3 py-2 text-neutral-600">{formatDate(j.performedDate, language)}</td>
                    <td className="px-3 py-2 text-neutral-600">{j.clockIn}</td>
                    <td className="px-3 py-2 text-neutral-600">{j.clockOut}</td>
                    <td className="px-3 py-2 text-neutral-600">{j.actualTimeHours.toFixed(2)}h</td>
                    <td className="px-3 py-2 text-neutral-600">{j.serviceTimeHours.toFixed(2)}h</td>
                    <td className="px-3 py-2 font-medium text-neutral-800">{money(j.payout)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {adjustments.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
            {labels.payrollAdjustmentsSectionHeading}
          </h3>
          <div className="overflow-x-auto rounded-lg border border-neutral-200">
            <table className="w-full min-w-[480px] text-left text-xs">
              <thead className="bg-neutral-50 text-neutral-500">
                <tr>
                  <th className="px-3 py-2">{labels.payrollTableType}</th>
                  <th className="px-3 py-2">{labels.payrollTableDescription}</th>
                  <th className="px-3 py-2">{labels.payrollTableDate}</th>
                  <th className="px-3 py-2">{labels.payrollTableAmount}</th>
                  <th className="px-3 py-2">{labels.payrollTableHours}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {adjustments.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2 font-medium text-neutral-800">{a.type}</td>
                    <td className="px-3 py-2 text-neutral-600">{a.description}</td>
                    <td className="px-3 py-2 text-neutral-600">{formatDate(a.date, language)}</td>
                    <td className="px-3 py-2 text-neutral-600">{money(a.amount)}</td>
                    <td className="px-3 py-2 text-neutral-600">{a.hours !== 0 ? `${a.hours.toFixed(2)}h` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
