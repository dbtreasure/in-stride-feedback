import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmailSection } from "@/components/inbound/EmailSection";
import { Refused } from "@/components/in-stride/Refused";
import { InternalSection } from "@/components/triage/InternalSection";
import { ReceiptSection } from "@/components/triage/ReceiptSection";
import { TaggingSection } from "@/components/triage/TaggingSection";
import { TriageCard } from "@/components/triage/TriageCard";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { getCardReceipt } from "@/lib/receipts/store";
import type { CardReceipt } from "@/lib/receipts/view";
import { getCardTagging } from "@/lib/tags/store";
import type { CardTagging } from "@/lib/tags/view";
import type { TriageCardView } from "@/lib/triage/card-view";
import { getTriageCard } from "@/lib/triage/store";
import "../triage.css";
import "../internal.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Report — In Stride (demo)" };

type Loaded =
  | { status: "found"; card: TriageCardView; tagging: CardTagging | null; receipt: CardReceipt | null }
  | { status: "missing" }
  | { status: "failed" };

async function loadCard(reference: string): Promise<Loaded> {
  try {
    const db = getDb();
    const [card, tagging, receipt] = await Promise.all([
      getTriageCard(db, reference),
      // The report stays readable even if its tags cannot be loaded.
      getCardTagging(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's tags", error);
        return null;
      }),
      getCardReceipt(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's receipt", error);
        return null;
      }),
    ]);
    return card ? { status: "found", card, tagging, receipt } : { status: "missing" };
  } catch (error) {
    console.error("[triage] could not load the triage card", error);
    return { status: "failed" };
  }
}

export default async function TriageCardPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  const visitor = await currentVisitor();
  // The access gate comes first; its form lives on the front page.
  if (visitor.access !== "granted") redirect("/");

  // The role is settled before the report is looked up, so an attorney learns
  // nothing about it, not even whether it exists.
  if (!hasRole(visitor, STAFF_ROLES)) {
    return (
      <div className="page page-wide">
        <header className="masthead">
          <h1>In Stride</h1>
        </header>
        <main>
          <Refused acting={visitor.persona ? ROLE_LABEL[visitor.persona.role].toLowerCase() : null} />
        </main>
      </div>
    );
  }

  const { reference } = await params;
  const loaded = await loadCard(reference);
  // Opening a card is using the Inbox: jobs that are due start after the response.
  startDueJobs();
  return (
    <div className="page page-wide">
      <header className="masthead">
        <h1>Report</h1>
        <p>In Stride · the triage card for one report</p>
      </header>
      <main className="triage-page">
        <p className="triage-back">
          <Link href="/inbox">Back to the Inbox</Link>
        </p>
        {loaded.status === "failed" && (
          <div className="notice notice-error" role="alert">
            <p>The report could not be loaded right now. Reload to try again.</p>
          </div>
        )}
        {loaded.status === "missing" && (
          <p className="empty">There is no report with the reference {reference}.</p>
        )}
        {loaded.status === "found" && (
          <TriageCard card={loaded.card}>
            <EmailSection card={loaded.card} />
            {loaded.tagging ? (
              <TaggingSection reference={loaded.card.reference} initial={loaded.tagging} />
            ) : (
              <div className="notice notice-error" role="alert">
                <p>The tags could not be loaded right now. Reload to try again.</p>
              </div>
            )}
            <InternalSection
              reference={loaded.card.reference}
              initial={loaded.card.internal}
              viewer={{ personaId: visitor.persona.id, role: visitor.persona.role }}
            />
            <ReceiptSection receipt={loaded.receipt} />
          </TriageCard>
        )}
      </main>
    </div>
  );
}
