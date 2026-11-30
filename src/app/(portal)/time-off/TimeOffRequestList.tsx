"use client";

import { useState, useTransition } from "react";
import { cancelTimeOffRequestAction } from "@/app/actions/timeOff";
import type { TimeOffStatus } from "@prisma/client";
import type { Language } from "@/lib/session";
import { t } from "@/lib/i18n";

export interface TimeOffRequestRow {
  id: string;
  startDateDisplay: string;
  endDateDisplay: string;
  note: string | null;
  status: TimeOffStatus;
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

function Row({ request, language }: { request: TimeOffRequestRow; language: Language }) {
  const labels = t(language);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const statusLabels: Record<TimeOffStatus, string> = {
    PENDING: labels.timeOffStatusPending,
    APPROVED: labels.timeOffStatusApproved,
    DECLINED: labels.timeOffStatusDeclined,
    CANCELLED: labels.timeOffStatusCancelled,
  };

  function cancel() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await cancelTimeOffRequestAction(request.id);
        if (!result.ok) setError(result.error ?? labels.timeOffCancelError);
      } catch (err) {
        setError(describeError(err));
      }
    });
  }

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-neutral-900">
            {request.startDateDisplay} – {request.endDateDisplay}
          </p>
          {request.note && <p className="mt-1 text-sm text-neutral-600">{request.note}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${STATUS_STYLES[request.status]}`}>
            {statusLabels[request.status]}
          </span>
          {request.status === "PENDING" && (
            <button
              type="button"
              disabled={pending}
              onClick={cancel}
              className="rounded-md border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-60"
            >
              {pending ? labels.timeOffCancelling : labels.timeOffCancelButton}
            </button>
          )}
        </div>
      </div>
      {error && <p className="mt-2 text-xs font-medium text-red-700">{error}</p>}
    </div>
  );
}

export default function TimeOffRequestList({
  requests,
  language,
}: {
  requests: TimeOffRequestRow[];
  language: Language;
}) {
  const labels = t(language);
  if (requests.length === 0) {
    return <p className="text-sm text-neutral-500">{labels.timeOffNoRequestsYet}</p>;
  }

  return (
    <div className="space-y-3">
      {requests.map((r) => (
        <Row key={r.id} request={r} language={language} />
      ))}
    </div>
  );
}
