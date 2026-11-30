"use client";

import { useRef } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { submitTimeOffRequestAction } from "@/app/actions/timeOff";
import type { ActionResult } from "@/lib/timeOff";
import type { Language } from "@/lib/session";
import { t } from "@/lib/i18n";

function SubmitButton({ language }: { language: Language }) {
  const { pending } = useFormStatus();
  const labels = t(language);
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-brand-600 px-5 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60"
    >
      {pending ? labels.timeOffSubmitting : labels.timeOffSubmitButton}
    </button>
  );
}

const INITIAL_STATE: ActionResult = { ok: false };

export default function TimeOffRequestForm({ language }: { language: Language }) {
  const labels = t(language);
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction] = useFormState(async (_prevState: ActionResult, formData: FormData) => {
    const result = await submitTimeOffRequestAction(_prevState, formData);
    if (result.ok) formRef.current?.reset();
    return result;
  }, INITIAL_STATE);

  return (
    <form ref={formRef} action={formAction} className="rounded-lg border border-neutral-200 bg-white p-5">
      <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">
        {labels.timeOffSubmitHeading}
      </h2>
      <div className="mb-3 grid gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">{labels.timeOffStartDateLabel}</label>
          <input
            type="date"
            name="startDate"
            required
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">{labels.timeOffEndDateLabel}</label>
          <input
            type="date"
            name="endDate"
            required
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          />
        </div>
      </div>
      <label className="mb-1 block text-xs font-medium text-neutral-700">{labels.timeOffNoteLabel}</label>
      <textarea
        name="note"
        rows={3}
        placeholder={labels.timeOffNotePlaceholder}
        className="mb-4 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
      />
      {state.error && <p className="mb-3 text-sm text-red-600">{state.error}</p>}
      <SubmitButton language={language} />
    </form>
  );
}
