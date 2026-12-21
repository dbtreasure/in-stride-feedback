import { redirect } from "next/navigation";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";

/** Keep bookmarked group review links working through the staff-only Inbox. */
export default async function GroupReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string | string[] }>;
}) {
  const { report } = await searchParams;
  if (typeof report === "string" && REFERENCE_PATTERN.test(report)) {
    redirect(`/inbox/${report}?back=${encodeURIComponent("/inbox?groups=1")}`);
  }
  redirect("/inbox?groups=1");
}
