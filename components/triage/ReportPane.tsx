import { InternalSection } from "@/components/triage/InternalSection";
import { ReportWatcher } from "@/components/triage/ReportWatcher";
import { TaggingSection } from "@/components/triage/TaggingSection";
import { TriageCard } from "@/components/triage/TriageCard";
import { TriageContext } from "@/components/triage/TriageContext";
import { getDb } from "@/lib/db/client";
import type { PersonaRole } from "@/lib/db/schema";
import { getChangeToken, getReportContext, type ReportContext } from "@/lib/inbox/rows";
import { startDueJobs } from "@/lib/jobs/app";
import { getCardTagging } from "@/lib/tags/store";
import type { CardTagging } from "@/lib/tags/view";
import type { TriageCardView } from "@/lib/triage/card-view";
import { getTriageCard } from "@/lib/triage/store";

type Loaded =
  | {
      status: "found";
      card: TriageCardView;
      context: ReportContext;
      tagging: CardTagging | null;
      token: string | null;
    }
  | { status: "missing" }
  | { status: "failed" };

async function load(reference: string): Promise<Loaded> {
  try {
    const db = getDb();
    // Read first: a change that lands while the rest is read is then noticed.
    const token = await getChangeToken(db, reference).catch(() => null);
    const [card, context, tagging] = await Promise.all([
      getTriageCard(db, reference),
      getReportContext(db, reference),
      // The report stays readable even if its tags cannot be loaded.
      getCardTagging(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's tags", error);
        return null;
      }),
    ]);
    return card && context ? { status: "found", card, context, tagging, token } : { status: "missing" };
  } catch (error) {
    console.error("[triage] could not load the triage card", error);
    return { status: "failed" };
  }
}

/**
 * The selected report beside the Inbox list: its triage card, in the order
 * staff work through it. For staff only: the page checks the role first.
 */
export async function ReportPane({
  reference,
  viewer,
}: {
  reference: string;
  /** The staff persona looking at the report. */
  viewer: { personaId: string; role: PersonaRole };
}) {
  const loaded = await load(reference);
  // Opening a report is using the Inbox: jobs that are due start after the response.
  startDueJobs();

  return (
    <main key={reference}>
      {loaded.status === "failed" && (
        <div className="notice notice-error" role="alert">
          <p>The report could not be loaded right now. Reload to try again.</p>
        </div>
      )}
      {loaded.status === "missing" && (
        <p className="dim">There is no report with the reference {reference}.</p>
      )}
      {loaded.status === "found" && (
        <TriageCard
          card={loaded.card}
          context={loaded.context}
          notice={
            loaded.token && <ReportWatcher reference={loaded.card.reference} token={loaded.token} />
          }
        >
          {loaded.tagging ? (
            <TaggingSection reference={loaded.card.reference} initial={loaded.tagging}>
              <TriageContext card={loaded.card} context={loaded.context} />
              <InternalSection
                reference={loaded.card.reference}
                initial={loaded.card.internal}
                viewer={viewer}
              />
            </TaggingSection>
          ) : (
            <>
              <div className="notice notice-error" role="alert">
                <p>The tags could not be loaded right now. Reload to try again.</p>
              </div>
              <TriageContext card={loaded.card} context={loaded.context} />
              <InternalSection
                reference={loaded.card.reference}
                initial={loaded.card.internal}
                viewer={viewer}
              />
            </>
          )}
        </TriageCard>
      )}
    </main>
  );
}
