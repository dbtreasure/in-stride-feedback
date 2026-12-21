import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { listInboxReports, type InboxReport } from "@/lib/inbox/list";
import { startDueJobs } from "@/lib/jobs/app";
import type { ListedReport } from "@/lib/reports/store";
import "./triage.css";
import "./inbox-flags.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox — In Stride (demo)" };

const RATING_LABEL: Record<ListedReport["rating"], string> = {
  terrible: "Terrible",
  not_good: "Not good",
  fine: "Fine",
  great: "Great",
};

const SOURCE_LABEL: Record<ListedReport["source"], string> = {
  prompt: "Feedback prompt",
  form: "Feedback form",
  email: "Email",
};

const COMMENT_SOURCE_LABEL: Record<NonNullable<ListedReport["commentSource"]>, string> = {
  accepted: "Suggested by Esquire, sent unchanged",
  edited: "Suggested by Esquire, edited by the attorney",
  written: "Written by the attorney",
};

async function loadReports(): Promise<InboxReport[] | null> {
  try {
    return await listInboxReports(getDb());
  } catch (error) {
    console.error("[inbox] could not list reports", error);
    return null;
  }
}

export default async function InboxPage() {
  const visitor = await currentVisitor();
  // The access gate comes first; its form lives on the front page.
  if (visitor.access !== "granted") redirect("/");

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

  const reports = await loadReports();
  // Using the Inbox is what moves waiting background jobs along (docs/adr/0002).
  startDueJobs();
  return (
    <div className="page page-wide">
      <header className="masthead">
        <h1>Inbox</h1>
        <p>In Stride · every report as it arrived, newest first</p>
      </header>
      <main>
        {reports === null && (
          <div className="notice notice-error" role="alert">
            <p>Reports could not be loaded right now. Reload to try again.</p>
          </div>
        )}
        {reports?.length === 0 && <p className="empty">No reports yet.</p>}
        {reports && reports.length > 0 && (
          <div className="table-scroll">
            <table className="reports">
              <caption className="visually-hidden">Reports, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Reference</th>
                  <th scope="col">Attorney</th>
                  <th scope="col">Firm</th>
                  <th scope="col">Rating</th>
                  <th scope="col">Comment</th>
                  <th scope="col">Source</th>
                  <th scope="col">Received</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <tr key={report.reference} data-testid="inbox-report">
                    <th scope="row">
                      <Link
                        className="report-link"
                        href={`/inbox/${report.reference}`}
                        title="Open the triage card"
                      >
                        <code>{report.reference}</code>
                      </Link>
                      {report.escalated && (
                        <span
                          className="inbox-urgent"
                          data-testid="inbox-urgent-review"
                          title="A triager asked for prompt review. The reason is on the triage card."
                        >
                          Urgent review
                        </span>
                      )}
                    </th>
                    <td>{report.attorneyName ?? "Not attributed"}</td>
                    <td>{report.firmName ?? "No firm"}</td>
                    <td>{RATING_LABEL[report.rating]}</td>
                    <td>
                      {report.comment ? (
                        <>
                          {report.comment}
                          {report.commentSource && (
                            <small className="report-authorship">
                              {COMMENT_SOURCE_LABEL[report.commentSource]}
                            </small>
                          )}
                        </>
                      ) : (
                        <span className="muted">No comment</span>
                      )}
                    </td>
                    <td>{SOURCE_LABEL[report.source]}</td>
                    <td>
                      <time dateTime={report.createdAt.toISOString()}>
                        {report.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
