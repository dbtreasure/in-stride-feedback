import { redirect } from "next/navigation";

/** Keep bookmarked group review links working through the staff-only Inbox. */
export default async function GroupReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string | string[] }>;
}) {
  const { report } = await searchParams;
  if (typeof report === "string" && /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/.test(report)) {
    redirect(`/inbox/${report}?back=${encodeURIComponent("/inbox?groups=1")}`);
  }
  redirect("/inbox?groups=1");
}
