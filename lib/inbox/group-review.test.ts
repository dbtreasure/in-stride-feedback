import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupDialog } from "@/components/inbox/GroupDialog";
import { inboxModel, type Review } from "@/components/inbox/model";
import { readView } from "@/components/inbox/navigation";
import type { StaffData, StaffReport } from "@/lib/staff/types";

function report(reference: string, identifier?: string): StaffReport {
  return {
    reference, title: reference, key: `report:${reference}`, source: "form", rating: "not_good",
    firmName: null, customerName: null, comment: null, commentSource: null, unknownSender: false,
    followUpOf: null, needsTriage: true, escalated: false, archived: false, aiFlagged: false,
    voters: [], hasVoted: false, lane: "needs_decision", tags: [], groupId: null,
    acknowledgedBy: null, createdAt: "2026-01-01T00:00:00Z",
    linear: identifier ? {
      identifier, title: "Word export", url: `https://example.test/${identifier}`,
      stateName: null, priority: 0, unapplied: null,
    } : null,
  };
}

function proposal(reports: StaffReport[]): StaffData {
  return {
    reports, groups: [],
    review: {
      standAlone: [], waitingJobs: 0,
      groups: [{
        id: "export", title: "Word export", status: "proposed", rehearsal: false,
        counts: { reports: 0, firms: 0, monthlyRecurringRevenueCents: 0 },
        rows: reports.map(({ reference, rating }) => ({
          reference, rating, comment: null, customerName: null, firmId: null, firmName: null,
          state: "proposed", reason: "Export failed", duplicateOf: null,
        })),
      }],
    },
  };
}

const suggested = { ...readView(new URLSearchParams()), filter: "Suggested group" };
const first = report("ESQ-00000001", "CORE-1");
const second = report("ESQ-00000002", "CORE-2");
const unlinked = report("ESQ-00000003");
const sameIssue = report("ESQ-00000004", "CORE-1");

function existing() {
  const data = proposal([first, second, unlinked]);
  data.review.groups[0]!.status = "approved";
  data.groups.push({
    id: "export", key: "group:export", title: "Word export", linear: first.linear,
    references: ["ESQ-00000005", "ESQ-00000006"], notes: [], archived: false, aiFlagged: false,
    escalated: false, voters: [], hasVoted: false, lane: "backlog",
  });
  return data;
}

function dialog(review: Review) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(GroupDialog, {
    reviews: [review], actions: { busy: false, save: noop }, now: 0, error: "",
    close: noop, approved: noop, openReport: noop,
  }));
}

describe("Inbox grouping review", () => {
  it("does not offer a suggested group with no pair that can share a Linear issue", () => {
    const model = inboxModel(proposal([first, second]), suggested);
    expect(model.rows).toHaveLength(0);
    expect(model.suggestions).toHaveLength(0);
  });

  it("offers an existing linked group only to reports on that issue or without a link", () => {
    const model = inboxModel(existing(), { ...suggested, filter: "Existing work" });
    expect(model.matches.map(({ report }) => report.reference)).toEqual([first.reference, unlinked.reference]);
  });

  it("identifies the conflicting issues and blocks approval even for a manually named group", () => {
    const html = dialog({
      kind: "manual", title: "Export", candidates: [first, second].map((report) => ({ report, reason: null })),
    });
    expect(html).toContain("CORE-1");
    expect(html).toContain("CORE-2");
    expect(html).toContain("different Linear issues");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Approve group/);
  });

  it("can review a matching pair without including or holding any hidden candidates", () => {
    const data = proposal([first, sameIssue, unlinked]);
    const result = inboxModel(data, { ...suggested, search: "CORE-1" });
    expect(result.visibleReviews).toHaveLength(1);
    const review = result.visibleReviews[0]!;
    expect(review.candidates.map(({ report }) => report.reference)).toEqual([first.reference, sameIssue.reference]);
    const html = dialog(review);
    expect(html).toContain("Approve group (2)");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Approve group/);
    expect(inboxModel(data, { ...suggested, search: "absent" }).visibleReviews).toEqual([]);
    expect(inboxModel(data, { ...suggested, search: first.reference }).visibleReviews).toEqual([]);
  });

  it("limits existing matches to visible reports, even when no report matches", () => {
    const view = { ...suggested, filter: "Existing work", search: unlinked.reference };
    const model = inboxModel(existing(), view);
    expect(model.visibleReviews[0]?.candidates.map(({ report }) => report.reference)).toEqual([unlinked.reference]);
    expect(inboxModel(existing(), { ...view, search: "absent" }).visibleReviews).toEqual([]);
  });

  it("keeps both options for an unlinked report but requires choosing one issue", () => {
    const data = proposal([first, second, unlinked]);
    const review = inboxModel(data, suggested).visibleReviews[0]!;
    expect(review.candidates).toHaveLength(3);
    expect(dialog(review)).toMatch(/<button[^>]*disabled[^>]*>Approve group/);

    data.review.groups[0]!.rows[1]!.state = "held";
    const html = dialog(inboxModel(data, suggested).visibleReviews[0]!);
    expect(html).toContain("Approve group (2)");
    expect(html).not.toContain("different Linear issues");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Approve group/);
  });

  it("checks issue conflicts separately for each existing destination", () => {
    const destination = { ...existing().groups[0]!, linear: null };
    const review: Review = {
      kind: "existing", title: "",
      candidates: [first, second].map((report) => ({ report, reason: null, destination })),
    };
    expect(dialog(review)).toMatch(/<button[^>]*disabled[^>]*>Confirm matches/);
    review.candidates[1]!.destination = { ...destination, id: "headings", title: "Headings" };
    expect(dialog(review)).not.toMatch(/<button[^>]*disabled[^>]*>Confirm matches/);
  });
});
