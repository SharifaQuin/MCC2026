import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getOnboardingDocumentsForUser } from "@/lib/onboarding";
import { getSignedDocumentsForUser } from "@/lib/documentTemplates";
import { t } from "@/lib/i18n";

export default async function DocumentsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const labels = t(session.language);
  const [onboardingDocs, personnelDocs] = await Promise.all([
    getOnboardingDocumentsForUser(session.sub),
    getSignedDocumentsForUser(session.sub),
  ]);
  const docs = [
    ...onboardingDocs.map((d) => ({ key: `o-${d.assignmentId}`, href: `/documents/${d.assignmentId}`, title: d.title, signedAt: d.signedAt })),
    ...personnelDocs.map((d) => ({ key: `p-${d.id}`, href: `/documents/personnel/${d.id}`, title: d.title, signedAt: d.signedAt })),
  ];
  const pending = docs.filter((d) => !d.signedAt);
  const signed = docs.filter((d) => d.signedAt);

  return (
    <div>
      <h1 className="mb-2 text-2xl font-semibold">{labels.documents}</h1>
      <p className="mb-6 text-sm text-neutral-500">
        {pending.length > 0 ? labels.documentsIntroPending : labels.documentsIntroAllSigned}
      </p>

      {pending.length > 0 && (
        <div className="mb-8">
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
            {labels.documentsNeedsSignatureHeading}
          </h2>
          <div className="space-y-3">
            {pending.map((d) => (
              <Link
                key={d.key}
                href={d.href}
                className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 p-4 hover:border-amber-300"
              >
                <span className="font-medium text-neutral-900">{d.title}</span>
                <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-800">
                  {labels.documentsSignNow}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {signed.length > 0 && (
        <div>
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
            {labels.documentsSignedHeading}
          </h2>
          <div className="space-y-3">
            {signed.map((d) => (
              <Link
                key={d.key}
                href={d.href}
                className="flex items-center justify-between rounded-lg border border-neutral-200 bg-white p-4 hover:border-brand-300"
              >
                <span className="font-medium text-neutral-900">{d.title}</span>
                <span className="text-xs text-neutral-500">
                  {labels.documentsSignedPrefix} {d.signedAt ? new Date(d.signedAt).toLocaleDateString() : ""}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {docs.length === 0 && (
        <p className="text-sm text-neutral-500">{labels.documentsNoneAssigned}</p>
      )}
    </div>
  );
}
