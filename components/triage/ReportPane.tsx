import Link from "next/link";
import { EmailSection } from "@/components/inbound/EmailSection";
import { getDb } from "@/lib/db/client";
import type { PersonaRole } from "@/lib/db/schema";
import { getChangeToken, getReportContext } from "@/lib/inbox/rows";
import { reportRetries } from "@/lib/jobs/report";
import { getCardReceipt } from "@/lib/receipts/store";
import { loadStaff } from "@/lib/staff/server";
import { getCardTagging } from "@/lib/tags/store";
import { authorshipLabel, commentLabel, ratingLabel, sourceLabel } from "@/lib/triage/card-view";
import { getTriageCard } from "@/lib/triage/store";
import { ReceiptSection } from "./ReceiptSection";
import { ReportWatcher } from "./ReportWatcher";
import { TaggingSection } from "./TaggingSection";
import { TriageCard } from "./TriageCard";
import { TriageContext } from "./TriageContext";
import { reportOrigin } from "./navigation";
import "./report.css";

async function load(reference: string, role: PersonaRole) {
  try {
    if (role === "attorney") return null;
    const db = getDb();
    // Read first so the watcher can catch changes made during the remaining reads.
    const token = await getChangeToken(db, reference).catch(() => null);
    const [card, context, tagging, receipt, retries, staff] = await Promise.all([
      getTriageCard(db, reference),
      getReportContext(db, reference),
      getCardTagging(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's tags", error);
        return null;
      }),
      getCardReceipt(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's receipt", error);
        return null;
      }),
      reportRetries(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load failed jobs", error);
        return [];
      }),
      loadStaff(role),
    ]);
    if (!staff) return null;
    const report = staff.reports.find((row) => row.reference === reference);
    const group = staff.groups.find((item) => item.id === report?.groupId);
    const proposal = !group && report && !report.archived
      ? staff.review.groups.find((candidate) =>
          candidate.rows.some((row) => row.reference === reference && row.state !== "member") &&
          (candidate.status === "approved" || candidate.rows.filter((row) => row.state !== "member").length >= 2))
      : undefined;
    return { card, context, tagging, receipt, retries, report, group, proposal, token };
  } catch (error) {
    console.error("[triage] could not load the report", error);
    return null;
  }
}

/** The page checks staff access before starting any report reads. */
export async function ReportPane({
  reference,
  role,
  back,
}: {
  reference: string;
  role: PersonaRole;
  back: string | null;
}) {
  const loaded = await load(reference, role);
  if (!loaded?.card || !loaded.context || !loaded.report) {
    const origin = reportOrigin(back, false);
    return (
      <>
        <Link href={origin.href}>Back to {origin.label}</Link>
        <p className="notice" role="alert">
          {loaded && !loaded.card
            ? `There is no report with the reference ${reference}.`
            : "The report could not be loaded right now. Reload to try again."}
        </p>
      </>
    );
  }

  const { card, context, tagging, receipt, retries, report, group, proposal, token } = loaded;
  const authorship = authorshipLabel(card.commentAuthorship, card);
  return (
    <TriageCard
      key={reference}
      report={report}
      group={group}
      now={Date.now()}
      proposal={proposal && { id: proposal.id, title: proposal.title }}
      back={back}
      internal={card.internal}
      watcher={token && <ReportWatcher reference={reference} token={token} />}
      receipt={<ReceiptSection receipt={receipt} />}
      retries={retries}
    >
      <section className="zone" aria-label="Feedback">
        <EmailSection card={card} />
        <div className="quote">
          <p className={card.comment ? "report-quoted" : undefined} data-testid="triage-card-comment">
            {commentLabel(card.comment)}
          </p>
          <small>
            <b data-testid="triage-card-rating" data-rating={card.rating ?? "none"}>
              {ratingLabel(card.rating)}
            </b>
            {" · "}<span data-testid="report-source">{sourceLabel(card.source)}</span>
            {authorship && <> · <span data-testid="triage-card-authorship">{authorship}</span></>}
          </small>
        </div>
        {tagging ? (
          <TaggingSection reference={reference} initial={tagging} />
        ) : (
          <p role="alert">The tags could not be loaded right now. Reload to try again.</p>
        )}
      </section>
      <TriageContext card={card} context={context} />
    </TriageCard>
  );
}
