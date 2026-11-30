import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getPayrollEntryDetail } from "@/lib/payroll";
import { signPayrollEntryAction, disputePayrollEntryAction } from "@/app/actions/payroll";
import PayrollBreakdown from "@/components/PayrollBreakdown";
import { t, type Language } from "@/lib/i18n";

// Always an explicit locale tag + explicit numeric/short options — never the
// bare no-args toLocaleDateString(), which renders in the server's own
// default locale regardless of the viewer's language and (depending on
// style) can mix in locale-specific connector words between two dates.
function formatDate(date: Date, language: Language) {
  const locale = language === "ES" ? "es-ES" : "en-US";
  return date.toLocaleDateString(locale, { month: "short", day: "2-digit", year: "numeric" });
}

export default async function PayrollEntryPage({ params }: { params: { entryId: string } }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const entry = await getPayrollEntryDetail(params.entryId, session.sub);
  if (!entry) notFound();

  const labels = t(session.language);
  const signAction = signPayrollEntryAction.bind(null, entry.id);
  const disputeAction = disputePayrollEntryAction.bind(null, entry.id);

  return (
    <div>
      <Link href="/payroll" className="mb-3 inline-block text-sm text-brand-700 hover:underline">
        {labels.payrollBackToPayroll}
      </Link>
      <h1 className="mb-1 text-2xl font-semibold">{entry.payPeriodLabel}</h1>
      <p className="mb-6 text-sm text-neutral-500">
        {formatDate(new Date(entry.startDate), session.language)} – {formatDate(new Date(entry.endDate), session.language)}
      </p>

      <div className="rounded-lg border border-neutral-200 bg-white p-6">
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-neutral-400">{labels.payrollRegularHoursDt}</dt>
            <dd className="text-lg font-medium">{entry.regularHours}</dd>
          </div>
          <div>
            <dt className="text-neutral-400">{labels.payrollOvertimeHoursDt}</dt>
            <dd className="text-lg font-medium">{entry.overtimeHours}</dd>
          </div>
        </dl>

        <PayrollBreakdown
          reportTotals={entry.reportTotals}
          jobLines={entry.jobLines}
          adjustments={entry.adjustments}
          language={session.language}
        />

        {entry.attachmentDataUrl && (
          <div className="mt-4 border-t border-neutral-200 pt-4">
            <a
              href={entry.attachmentDataUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-brand-700 hover:underline"
            >
              {labels.payrollViewAttachedDocument}
              {entry.attachmentFileName ? ` (${entry.attachmentFileName})` : ""}
            </a>
          </div>
        )}
      </div>

      {entry.resolutionNotes && (
        <div className="mt-4 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700">
          <p className="font-medium">{labels.payrollHrNoteHeading}</p>
          <p>{entry.resolutionNotes}</p>
        </div>
      )}

      {entry.status === "APPROVED" && (
        <div className="mt-6 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800">
          {entry.signedViaOverride ? (
            <p className="mb-2">
              {labels.payrollSignedPhysicalCopy}
              {entry.overriddenByName ? ` (by ${entry.overriddenByName})` : ""}.
            </p>
          ) : (
            <p className="mb-2">{labels.payrollAttestationSigned}</p>
          )}
          <dl className="grid grid-cols-2 gap-4">
            <div>
              <dt className="text-xs text-green-700">
                {entry.signedViaOverride ? labels.payrollSignatureAsWrittenPhysical : labels.payrollAuthorizedSignature}
              </dt>
              <dd className="font-medium">{entry.signedName}</dd>
            </div>
            <div>
              <dt className="text-xs text-green-700">{labels.payrollAuthorizedDate}</dt>
              <dd className="font-medium">
                {entry.signedAt ? formatDate(new Date(entry.signedAt), session.language) : "—"}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {entry.signedPdfDataUrl && (
        <div className="mt-6">
          <p className="mb-2 text-sm font-medium text-neutral-700">{labels.payrollSignedPdfHeading}</p>
          <iframe
            src={entry.signedPdfDataUrl}
            title="Signed payroll PDF"
            className="h-[70vh] w-full rounded-md border border-neutral-200"
          />
        </div>
      )}

      {entry.status === "DISPUTED" && (
        <div className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="font-medium">{labels.payrollQuestionSentHeading}</p>
          <p className="mt-1">{entry.disputeNote}</p>
          <p className="mt-2 text-xs text-red-700">{labels.payrollHrFollowUp}</p>
        </div>
      )}

      {entry.status === "PENDING" && (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {session.actingAs ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
              <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-amber-800">
                {labels.payrollApproveAndSignHeading}
              </h2>
              {labels.payrollActingAsBlockedBody}
            </div>
          ) : (
            <form action={signAction} className="rounded-lg border border-neutral-200 bg-white p-5">
              <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
                {labels.payrollApproveAndSignHeading}
              </h2>
              <label className="mb-1 block text-xs font-medium text-neutral-700">
                {labels.signLegalNameLabel}
              </label>
              <input
                type="text"
                name="signedName"
                defaultValue={session.name}
                required
                className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              />
              <label className="mb-4 flex items-start gap-2 text-sm text-neutral-700">
                <input type="checkbox" name="agreed" required className="mt-1 h-4 w-4" />
                <span>{labels.payrollAttestationSigned}</span>
              </label>
              <button
                type="submit"
                className="rounded-md bg-brand-600 px-5 py-2 text-sm font-medium text-white hover:bg-brand-700"
              >
                {labels.payrollApproveAndSignButton}
              </button>
            </form>
          )}

          <form action={disputeAction} className="rounded-lg border border-neutral-200 bg-white p-5">
            <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
              {labels.payrollFlagQuestionHeading}
            </h2>
            <label className="mb-1 block text-xs font-medium text-neutral-700">
              {labels.payrollWhatLooksOff}
            </label>
            <textarea
              name="disputeNote"
              required
              rows={4}
              className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="rounded-md border border-red-300 px-5 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
            >
              {labels.payrollSendToHrButton}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
