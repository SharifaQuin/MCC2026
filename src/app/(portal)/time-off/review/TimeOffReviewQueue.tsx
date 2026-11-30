"use client";

import { useState, useTransition } from "react";
import { approveTimeOffRequestAction, declineTimeOffRequestAction } from "@/app/actions/timeOff";
import type { TimeOffStatus } from "@prisma/client";
import type { Language } from "@/lib/session";
import { t } from "@/lib/i18n";

export interface TimeOffReviewRow {
  id: string;
  employeeName: string;
  startDateDisplay: string;
  endDateDisplay: string;
  note: string | null;
  status: TimeOffStatus;
  decidedByName: string | null;
}

const STATUS_STYLES: Record<TimeOffStatus, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  APPROVED: "bg-green-100 text-green-700",
  DECLINED: "bg-red-100 text-red-700",
  CANCELLED: "bg-neutral-100 text-neutral-500",
};

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong — please try again.";
}

function PendingRow({ request, language }: { request: TimeOffReviewRow; language: Language }) {
  const labels = t(language);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function decide(action: typeof approveTimeOffRequestAction) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await action(request.id);
        if (!result.ok) setError(result.error ?? labels.timeOffDecideError);
      } catch (err) {
        setError(describeError(err));
      }
    });
  }

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-neutral-900">{request.employeeName}</p>
          <p className="mt-0.5 text-sm text-neutral-600">
            {request.startDateDisplay} – {request.endDateDisplay}
          </p>
          {request.note && <p className="mt-1 text-sm text-neutral-600">{request.note}</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => decide(approveTimeOffRequestAction)}
            className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {labels.timeOffApproveButton}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => decide(declineTimeOffRequestAction)}
            className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
          >
            {labels.timeOffDeclineButton}
          </button>
        </div>
      </div>
      {error && <p className="mt-2 text-xs font-medium text-red-700">{error}</p>}
    </div>
  );
}

function DecidedRow({ request, language }: { request: TimeOffReviewRow; language: Language }) {
  const labels = t(language);
  const statusLabels: Record<TimeOffStatus, string> = {
    PENDING: labels.timeOffStatusPending,
    APPROVED: labels.timeOffStatusApproved,
    DECLINED: labels.timeOffStatusDeclined,
    CANCELLED: labels.timeOffStatusCancelled,
  };

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-neutral-900">{request.employeeName}</p>
          <p className="mt-0.5 text-sm text-neutral-600">
            {request.startDateDisplay} – {request.endDateDisplay}
          </p>
          {request.note && <p className="mt-1 text-sm text-neutral-600">{request.note}</p>}
          {request.decidedByName && (
            <p className="mt-1 text-xs text-neutral-400">
              {labels.timeOffDecidedByLabel}: {request.decidedByName}
            </p>
          )}
        </div>
        <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${STATUS_STYLES[request.status]}`}>
          {statusLabels[request.status]}
        </span>
      </div>
    </div>
  );
}

export default function TimeOffReviewQueue({
  requests,
  language,
}: {
  requests: TimeOffReviewRow[];
  language: Language;
}) {
  const labels = t(language);
  const pending = requests.filter((r) => r.status === "PENDING");
  const decided = requests.filter((r) => r.status !== "PENDING");

  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">
          {labels.timeOffPendingHeading} ({pending.length})
        </p>
        {pending.length === 0 ? (
          <p className="text-sm text-neutral-400">{labels.timeOffNoPendingRequests}</p>
        ) : (
          <div className="space-y-2">
            {pending.map((r) => (
              <PendingRow key={r.id} request={r} language={language} />
            ))}
          </div>
        )}
      </div>

      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">
          {labels.timeOffDecidedHeading} ({decided.length})
        </p>
        {decided.length === 0 ? (
          <p className="text-sm text-neutral-400">{labels.timeOffNoDecidedRequests}</p>
        ) : (
          <div className="space-y-2 opacity-80">
            {decided.map((r) => (
              <DecidedRow key={r.id} request={r} language={language} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
