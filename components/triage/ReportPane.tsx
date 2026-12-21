import Link from "next/link";
import { InternalSection } from "@/components/triage/InternalSection";
import { ReceiptSection } from "@/components/triage/ReceiptSection";
import { ReportWatcher } from "@/components/triage/ReportWatcher";
import { TaggingSection } from "@/components/triage/TaggingSection";
import { TriageCard } from "@/components/triage/TriageCard";
import { TriageContext } from "@/components/triage/TriageContext";
import { getDb } from "@/lib/db/client";
import { getCardGrouping } from "@/lib/groups/store";
import type { CardGrouping } from "@/lib/groups/view";
import type { PersonaRole } from "@/lib/db/schema";
import {
  getChangeToken,
  getReportContext,
  type ReportContext,
} from "@/lib/inbox/rows";
import { startDueJobs } from "@/lib/jobs/app";
import { getCardReceipt } from "@/lib/receipts/store";
import type { CardReceipt } from "@/lib/receipts/view";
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
      receipt: CardReceipt | null;
      grouping: CardGrouping | null;
      token: string | null;
    }
  | { status: "missing" }
  | { status: "failed" };

async function load(reference: string): Promise<Loaded> {
  try {
    const db = getDb();
    // Read first: a change that lands while the rest is read is then noticed.
    const token = await getChangeToken(db, reference).catch(() => null);
    const [card, context, tagging, receipt, grouping] = await Promise.all([
      getTriageCard(db, reference),
      getReportContext(db, reference),
      // The report stays readable even if its tags cannot be loaded.
      getCardTagging(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's tags", error);
        return null;
      }),
      getCardReceipt(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's receipt", error);
        return null;
      }),
      getCardGrouping(db, reference).catch((error: unknown) => {
        console.error("[triage] could not load the card's grouping", error);
        return null;
      }),
    ]);
    return card && context
      ? { status: "found", card, context, tagging, receipt, grouping, token }
      : { status: "missing" };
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
  as: Element = "main",
}: {
  reference: string;
  /** The staff persona looking at the report. */
  viewer: { personaId: string; role: PersonaRole };
  /** "div" when the report opens inside another screen, which has its own main. */
  as?: "main" | "div";
}) {
  const loaded = await load(reference);
  // Opening a report is using the Inbox: jobs that are due start after the response.
  startDueJobs();

  return (
    <Element
      key={reference}
      className={Element === "div" ? "report-pane" : undefined}
    >
      {loaded.status === "failed" && (
        <div className="notice-box" role="alert">
          The report could not be loaded right now. Reload to try again.
        </div>
      )}
      {loaded.status === "missing" && (
        <p className="dim">
          There is no report with the reference {reference}.
        </p>
      )}
      {loaded.status === "found" && <Found loaded={loaded} viewer={viewer} />}
    </Element>
  );
}

function Found({
  loaded,
  viewer,
}: {
  loaded: Extract<Loaded, { status: "found" }>;
  viewer: { personaId: string; role: PersonaRole };
}) {
  const { card, context, tagging, receipt, grouping, token } = loaded;
  // What follows tag review: context, the staff row and discussion, then the receipt.
  const rest = (
    <>
      <GroupingLine grouping={grouping} />
      <TriageContext card={card} context={context} />
      <InternalSection
        reference={card.reference}
        initial={card.internal}
        viewer={viewer}
      />
      <ReceiptSection receipt={receipt} />
    </>
  );
  return (
    <TriageCard
      card={card}
      context={context}
      notice={
        token && <ReportWatcher reference={card.reference} token={token} />
      }
    >
      {tagging ? (
        <TaggingSection reference={card.reference} initial={tagging}>
          {rest}
        </TaggingSection>
      ) : (
        <>
          <div className="notice-box" role="alert">
            The tags could not be loaded right now. Reload to try again.
          </div>
          {rest}
        </>
      )}
    </TriageCard>
  );
}

/**
 * Where the report stands among the feedback groups, with the way there: its
 * approved group on the board, or the group review while a proposal waits.
 */
function GroupingLine({ grouping }: { grouping: CardGrouping | null }) {
  if (!grouping) return null;
  const { placement, proposal } = grouping;
  if (placement) {
    return (
      <p className="dim grouping" data-testid="report-grouping">
        {placement.group ? (
          <>
            Grouped under <Link href={`/kanban?group=${placement.group.id}`}>{placement.group.title}</Link>
          </>
        ) : (
          "Stands alone, in no feedback group."
        )}
      </p>
    );
  }
  if (!proposal) return null;
  return (
    <p className="dim grouping" data-testid="report-grouping">
      {proposal.state === "held"
        ? "Held for individual review."
        : proposal.group
          ? `AI suggests the group “${proposal.group.title}”.`
          : "AI suggests this report stands alone."}{" "}
      <Link href="/inbox/groups">Review suggested groups</Link>
    </p>
  );
}
