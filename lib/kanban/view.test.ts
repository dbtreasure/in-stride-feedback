import { describe, expect, it } from "vitest";
import {
  boardSummary,
  demandLabel,
  matchesQuery,
  originLabel,
  parseWorkItemKey,
  revenueLabel,
  decisionLabel,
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

  it("says how an item was placed", () => {
    expect(originLabel(item())).toBe("Single report");
    expect(originLabel(item({ kind: "group" }))).toBe("Feedback group");
    expect(originLabel(item({ lane: "not_now", savedLane: "not_now" }))).toBe("Saved internally");
    expect(originLabel(item({ lane: "to_do", draft: true }))).toBe("Draft · Only you see this");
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

  it("summarises the board for each role without telling a triager about drafts", () => {
    const items = [
      item(),
      item({ key: "a", lane: "not_now", savedLane: "not_now" }),
      item({ key: "b", lane: "to_do", draft: true }),
      item({ key: "c", kind: "group", counts: { reports: 9, firms: 8, monthlyRecurringRevenueCents: 0 } }),
    ];
    expect(boardSummary(items, "product_owner")).toBe("2 awaiting a decision · 1 saved internally · 1 draft");
    expect(boardSummary([item()], "product_owner")).toBe("1 awaiting a decision");
    expect(boardSummary(items, "triager")).toBe("12 reports · 1 approved group");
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

describe("the decision button", () => {
  it("says whether it stages a group or a report, or only saves internally", () => {
    expect(decisionLabel("group", "backlog")).toBe("Stage group for Backlog");
    expect(decisionLabel("report", "to_do")).toBe("Stage report for To do");
    expect(decisionLabel("group", "not_now")).toBe("Save in Not now · Internal only");
    expect(decisionLabel("report", "needs_decision")).toBe("Save in Needs decision · Internal only");
  });
});
