"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import {
  submitTimeOffRequest,
  cancelTimeOffRequest,
  decideTimeOffRequest,
  type ActionResult,
} from "@/lib/timeOff";

function revalidateTimeOffViews() {
  revalidatePath("/time-off");
  revalidatePath("/time-off/review");
}

export async function submitTimeOffRequestAction(
  _prevState: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Not authorized." };

  const startDate = String(formData.get("startDate") ?? "");
  const endDate = String(formData.get("endDate") ?? "");
  const note = String(formData.get("note") ?? "");

  const result = await submitTimeOffRequest(session, startDate, endDate, note);
  if (result.ok) revalidateTimeOffViews();
  return result;
}

export async function cancelTimeOffRequestAction(requestId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Not authorized." };
  const result = await cancelTimeOffRequest(session, requestId);
  if (result.ok) revalidateTimeOffViews();
  return result;
}

export async function approveTimeOffRequestAction(requestId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Not authorized." };
  const result = await decideTimeOffRequest(session, requestId, "APPROVED");
  if (result.ok) revalidateTimeOffViews();
  return result;
}

export async function declineTimeOffRequestAction(requestId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Not authorized." };
  const result = await decideTimeOffRequest(session, requestId, "DECLINED");
  if (result.ok) revalidateTimeOffViews();
  return result;
}
