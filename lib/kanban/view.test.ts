import { describe, expect, it } from "vitest";
import {
  boardSummary,
  demandLabel,
  matchesQuery,
  parseWorkItemKey,
  revenueLabel,
  columnOf,
  detailHref,
  sortItems,
  urgency,
  standAloneTitle,
  upvotesLabel,
  type WorkItem,
} from "./view";

const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  key: "report:ESQ-0123ABCD",
  kind: "report",
  groupId: null,
  title: "Evidence review skipped two files",
  fullTitle: "Evidence review skipped two files",
  reports: [{ reference: "ESQ-0123ABCD", firmName: "Northline Legal", customerName: "Maya Chen", urgent: false }],
  counts: { reports: 1, firms: 1, monthlyRecurringRevenueCents: 0 },
  internalUpvotes: 0,
  urgent: false,
  lane: "needs_decision",
  draft: false,
  savedLane: "needs_decision",
  locked: false,
  ranking: null,
  ...over,
});

describe("the board's wording", () => {
  it("states reports, firms, revenue and internal upvotes as separate figures", () => {
    const counts = { reports: 9, firms: 8, monthlyRecurringRevenueCents: 4_000_00 };
    expect(demandLabel(counts)).toBe("9 reports · 8 firms");
    expect(demandLabel({ ...counts, reports: 1, firms: 1 })).toBe("1 report · 1 firm");
    expect(revenueLabel(counts)).toBe("$4,000 MRR");
    expect(revenueLabel({ ...counts, monthlyRecurringRevenueCents: 0 })).toBe("$0 MRR");
    expect(revenueLabel({ ...counts, monthlyRecurringRevenueCents: 30_000_50 })).toBe("$30,000.50 MRR");
    expect(upvotesLabel(1)).toBe("1 internal upvote");
    expect(upvotesLabel(0)).toBe("0 internal upvotes");
  });

  it("titles a lone report by the start of its comment, else its task, else its reference", () => {
    const reference = "ESQ-0123ABCD";
    expect(standAloneTitle({ reference, taskTitle: "Evidence matrix", comment: "  Two files\n skipped " })).toBe(
      "Two files skipped",
    );
    expect(standAloneTitle({ reference, taskTitle: "Evidence matrix", comment: null })).toBe("Evidence matrix");
    expect(standAloneTitle({ reference, taskTitle: null, comment: null })).toBe("Report ESQ-0123ABCD");
    const long = standAloneTitle({ reference, taskTitle: null, comment: "x".repeat(300) });
    expect(long).toHaveLength(60);
    expect(long.endsWith("…")).toBe(true);
  });

  it("searches titles, references, firms and customers", () => {
    for (const query of ["skipped", "esq-0123", "#ESQ-0123ABCD", "northline", "maya", "  "]) {
      expect(matchesQuery(item(), query)).toBe(true);
    }
    expect(matchesQuery(item(), "greybridge")).toBe(false);
  });

  it("finds a linked work item by its Linear identifier and by the issue's own title", () => {
    const linked = item({
      linear: {
        identifier: "CORE-143",
        url: "https://linear.app/fake-workspace/issue/CORE-143",
        stateName: "Todo",
        title: "Preserve Word headings",
        priority: 4,
        unapplied: null,
      },
    });
    for (const query of ["CORE-143", "core-143", "preserve word", "Headings"]) {
      expect(matchesQuery(linked, query)).toBe(true);
    }
    expect(matchesQuery(item(), "CORE-143")).toBe(false);
    expect(matchesQuery(item(), "preserve word")).toBe(false);
  });

  it("summarises the board as items and the reports behind them", () => {
    const items = [
      item(),
      item({ key: "a", lane: "not_now", savedLane: "not_now" }),
      item({ key: "c", kind: "group", counts: { reports: 9, firms: 8, monthlyRecurringRevenueCents: 0 } }),
    ];
    expect(boardSummary(items)).toBe("3 items · 11 reports");
    expect(boardSummary([item()])).toBe("1 item · 1 report");
  });

  it("reads only well-formed work item keys", () => {
    expect(parseWorkItemKey("report:ESQ-0123ABCD")).toEqual({ kind: "report", reference: "ESQ-0123ABCD" });
    expect(parseWorkItemKey("group:0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e")).toEqual({
      kind: "group",
      groupId: "0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e",
    });
    for (const bad of ["group:1", "report:nope", "ESQ-0123ABCD", "", 3, null]) {
      expect(parseWorkItemKey(bad)).toBeNull();
    }
  });
});

describe("the board's columns", () => {
  it("puts flagged and urgent work that still needs a decision in Urgent, and keeps the two apart", () => {
    expect(columnOf(item())).toBe("needs_decision");
    expect(columnOf(item({ aiFlagged: true }))).toBe("urgent");
    expect(columnOf(item({ urgent: true }))).toBe("urgent");
    expect(urgency(item({ aiFlagged: true }))).toBe(1);
    expect(urgency(item({ urgent: true, aiFlagged: true }))).toBe(2);
    expect(urgency(item())).toBe(0);
  });

  it("leaves decided work in its lane, whatever its flag", () => {
    expect(columnOf(item({ urgent: true, lane: "to_do" }))).toBe("to_do");
    expect(columnOf(item({ aiFlagged: true, lane: "not_now" }))).toBe("not_now");
    expect(columnOf(item({ urgent: true, lane: "completed" }))).toBe("completed");
  });

  it("links a report to its Inbox page and a group to its reports", () => {
    expect(detailHref(item())).toBe("/inbox/ESQ-0123ABCD");
    expect(detailHref(item({ kind: "group", groupId: "0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e" }))).toBe(
      "/inbox?group=0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e",
    );
  });
});

describe("sorting a column for viewing", () => {
  const a = item({ key: "report:A", internalUpvotes: 2, newestAt: "2026-12-01T00:00:00.000Z" });
  const b = item({ key: "report:B", internalUpvotes: 5, newestAt: "2026-12-03T00:00:00.000Z", aiFlagged: true });
  const c = item({ key: "report:C", internalUpvotes: 2, newestAt: "2026-12-02T00:00:00.000Z", urgent: true });
  const keys = (items: WorkItem[]) => items.map((each) => each.key);

  it("lists the newest first by default", () => {
    expect(keys(sortItems([a, b, c], "newest"))).toEqual(["report:B", "report:C", "report:A"]);
  });

  it("lists the most staff votes first, ties in the same fixed order however they arrive", () => {
    expect(keys(sortItems([a, b, c], "votes"))).toEqual(["report:B", "report:C", "report:A"]);
    expect(keys(sortItems([c, a, b], "votes"))).toEqual(["report:B", "report:C", "report:A"]);
  });

  it("lists confirmed urgent before AI flagged before the rest", () => {
    expect(keys(sortItems([a, b, c], "urgency"))).toEqual(["report:C", "report:B", "report:A"]);
  });

  it("keeps a saved profile's order ahead of arrival time, and changes nothing it is given", () => {
    const ranked = item({ key: "report:R", ranking: { profile: "reach", position: 1 }, newestAt: "2026-11-01T00:00:00.000Z" });
    const given = [a, ranked];
    expect(keys(sortItems(given, "newest"))).toEqual(["report:R", "report:A"]);
    expect(keys(given)).toEqual(["report:A", "report:R"]);
    expect(sortItems(given, "votes")[0]).toBe(a);
  });
});
