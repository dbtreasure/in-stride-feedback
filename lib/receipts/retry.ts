import type { Job } from "@/lib/db/schema";

// Leave a minute for the request to reach Resend before its 24-hour key expires.
const SAFE_RETRY_MS = (24 * 60 - 1) * 60_000;

/** A manual retry resets the attempt count, never the provider's clock. */
export function canRetryReceipt(
  job: Pick<Job, "payload" | "createdAt">,
  now = new Date(),
): boolean {
  const { firstSendAt } = job.payload;
  // New jobs explicitly record that no request has started. Older jobs lack
  // the field, so the earliest possible send is when the job was created.
  if (firstSendAt === null) return true;
  if (firstSendAt !== undefined && typeof firstSendAt !== "string") return false;
  const first = firstSendAt === undefined ? job.createdAt.getTime() : Date.parse(firstSendAt);
  const age = now.getTime() - first;
  return age >= 0 && age < SAFE_RETRY_MS;
}
