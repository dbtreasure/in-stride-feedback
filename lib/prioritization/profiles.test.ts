import { describe, expect, it } from "vitest";
import { DEMO_FIRMS, demoAttorneys } from "@/lib/demo/data.mjs";
import { WORD_REPORTS } from "@/lib/demo/word-reports.mjs";
import type { WorkItem } from "@/lib/kanban/view";
import {
  fixedBy,
  inBoardOrder,
  pendingChanges,
  previewProfile,
  profileSummary,
  scopeLabel,
  withPreview,
} from "./profiles";

// The orderings with the seeded numbers: nine reports of lost headings from
// eight firms at $500 a month, two of a blocked download from the two large
// firms ($18,000 and $12,000), and one report of skipped files from the trial
// firm, which pays nothing. The figures are taken from the seed, never typed.

const attorneys = demoAttorneys({});
const firmOf = new Map(attorneys.map((attorney) => [attorney.id, attorney.firmId]));
const revenueOf = new Map(DEMO_FIRMS.map((firm) => [firm.id, firm.monthlyRecurringRevenueCents]));

function countsFor(attorneyIds: readonly string[]): WorkItem["counts"] {
  const firms = new Set(attorneyIds.map((id) => firmOf.get(id) as string));
  return {
    reports: attorneyIds.length,
    firms: firms.size,
    monthlyRecurringRevenueCents: [...firms].reduce((sum, firm) => sum + (revenueOf.get(firm) ?? 0), 0),
  };
}

function workItem(key: string, title: string, attorneyIds: readonly string[], over: Partial<WorkItem> = {}): WorkItem {
  return {
    key,
    kind: attorneyIds.length > 1 ? "group" : "report",
    groupId: null,
    title,
    fullTitle: title,
    reports: [],
    counts: countsFor(attorneyIds),
    internalUpvotes: 0,
    urgent: false,
    lane: "needs_decision",
    draft: false,
    savedLane: "needs_decision",
    locked: false,
    ranking: null,
    ...over,
  };
}

const SKIPPED = "report:ESQ-SK1PPED1";
const HEADINGS = "group:headings";
const BLOCKED = "group:blocked";

/** The seeded board in the order the Kanban lists it before any profile. */
function seeded(over: Record<string, Partial<WorkItem>> = {}): WorkItem[] {
  return [
    workItem(HEADINGS, "Word loses heading styles", WORD_REPORTS.slice(0, 9).map((r) => r.attorneyId), over[HEADINGS]),
    workItem(BLOCKED, "Word export never produces a file", WORD_REPORTS.slice(9).map((r) => r.attorneyId), over[BLOCKED]),
    workItem(SKIPPED, "Two files were skipped", [attorneys[0]?.id as string], over[SKIPPED]),
  ];
}

const places = (items: readonly WorkItem[], profile: "reach" | "revenue") =>
  previewProfile(items, profile).map((proposal) => [proposal.key, proposal.lane, proposal.position]);

describe("prioritization profiles with the seeded numbers", () => {
  it("has the seeded figures the orderings depend on", () => {
    expect(seeded().map((item) => item.counts)).toEqual([
      { reports: 9, firms: 8, monthlyRecurringRevenueCents: 400_000 },
      { reports: 2, firms: 2, monthlyRecurringRevenueCents: 3_000_000 },
      { reports: 1, firms: 1, monthlyRecurringRevenueCents: 0 },
    ]);
  });

  it("Reach orders by distinct firms and puts lost headings first", () => {
    expect(places(seeded(), "reach")).toEqual([
      [HEADINGS, "to_do", 1],
      [BLOCKED, "backlog", 2],
      [SKIPPED, "backlog", 3],
    ]);
  });

  it("Revenue orders by the summed monthly recurring revenue of distinct firms and puts blocked downloads first", () => {
    expect(places(seeded(), "revenue")).toEqual([
      [BLOCKED, "to_do", 1],
      [HEADINGS, "backlog", 2],
      [SKIPPED, "backlog", 3],
    ]);
  });

  it("gives each item the reason for its position, from its own figures", () => {
    expect(previewProfile(seeded(), "reach").map((proposal) => proposal.reason)).toEqual([
      "1st by reach: 8 distinct firms reported this.",
      "2nd by reach: 2 distinct firms reported this.",
      "3rd by reach: 1 firm reported this.",
    ]);
    expect(previewProfile(seeded(), "revenue").map((proposal) => proposal.reason)).toEqual([
      "1st by revenue: 2 firms represent $30,000 in monthly recurring revenue.",
      "2nd by revenue: 8 firms represent $4,000 in monthly recurring revenue.",
      "3rd by revenue: 1 firm represents $0 in monthly recurring revenue.",
    ]);
  });

  it("never counts internal upvotes or urgency: only firms and their revenue order the items", () => {
    const loud = seeded({ [SKIPPED]: { internalUpvotes: 40, urgent: true } });
    expect(places(loud, "reach")).toEqual(places(seeded(), "reach"));
    expect(places(loud, "revenue")).toEqual(places(seeded(), "revenue"));
  });

  it("counts a firm once: nine reports from eight firms rank as eight", () => {
    const [headings] = previewProfile(seeded(), "reach");
    expect(headings?.reason).toContain("8 distinct firms");
  });

  it("keeps equal items in the order they were in", () => {
    const twins = [
      workItem("report:ESQ-AAAAAAA1", "First", [attorneys[3]?.id as string]),
      workItem("report:ESQ-AAAAAAA2", "Second", [attorneys[4]?.id as string]),
    ];
    expect(places(twins, "reach").map(([key]) => key)).toEqual(["report:ESQ-AAAAAAA1", "report:ESQ-AAAAAAA2"]);
    expect(places(twins, "revenue").map(([key]) => key)).toEqual(["report:ESQ-AAAAAAA1", "report:ESQ-AAAAAAA2"]);
  });
});

describe("what a preview leaves alone", () => {
  it("an item the owner placed by hand stays where it is under either profile", () => {
    // The skipped-files investigation, moved to To do by hand: a draft with no ranking.
    const board = seeded({ [SKIPPED]: { lane: "to_do", draft: true } });
    expect(fixedBy(board[2] as WorkItem)).toBe("hand");
    for (const profile of ["reach", "revenue"] as const) {
      const proposals = previewProfile(board, profile);
      expect(proposals.map((proposal) => proposal.key)).not.toContain(SKIPPED);
      const shown = withPreview(board, proposals);
      const toDo = shown.filter((item) => item.lane === "to_do").map((item) => item.key);
      // First place: ahead of whatever the profile ranks first.
      expect(toDo).toEqual([SKIPPED, profile === "reach" ? HEADINGS : BLOCKED]);
    }
  });

  it("a ranked item with a hand draft over it is the owner's while the draft stands, and listed first", () => {
    const board = seeded({
      [HEADINGS]: { lane: "to_do", savedLane: "to_do", ranking: { profile: "reach", position: 1 } },
      [BLOCKED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 2 } },
      [SKIPPED]: { lane: "to_do", savedLane: "backlog", draft: true, ranking: { profile: "reach", position: 3 } },
    });
    expect(fixedBy(board[2] as WorkItem)).toBe("hand");
    expect(places(board, "revenue").map(([key]) => key)).toEqual([BLOCKED, HEADINGS]);
    expect(inBoardOrder(board).map((item) => item.key)).toEqual([SKIPPED, HEADINGS, BLOCKED]);
    expect(withPreview(board, []).map((item) => item.key)).toEqual([SKIPPED, HEADINGS, BLOCKED]);
    // Without the draft it is ranked and eligible again.
    const back = seeded({
      [SKIPPED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 3 } },
    });
    expect(fixedBy(back[2] as WorkItem)).toBeNull();
  });

  it("an item held in Not now by hand is not proposed anywhere", () => {
    const board = seeded({ [BLOCKED]: { lane: "not_now", savedLane: "not_now" } });
    expect(places(board, "revenue")).toEqual([
      [HEADINGS, "to_do", 1],
      [SKIPPED, "backlog", 2],
    ]);
  });

  it("an item whose lane follows delivery status never moves", () => {
    const board = seeded({ [HEADINGS]: { lane: "in_progress", savedLane: "in_progress", locked: true } });
    expect(fixedBy(board[0] as WorkItem)).toBe("delivery");
    expect(places(board, "reach")).toEqual([
      [BLOCKED, "to_do", 1],
      [SKIPPED, "backlog", 2],
    ]);
    const shown = withPreview(board, previewProfile(board, "reach"));
    expect(shown.find((item) => item.key === HEADINGS)).toMatchObject({ lane: "in_progress", fixed: "delivery", proposal: null });
  });

  it("an item an applied profile placed can be placed again by another profile", () => {
    const board = seeded({
      [HEADINGS]: { lane: "to_do", savedLane: "to_do", ranking: { profile: "reach", position: 1 } },
      [BLOCKED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 2 } },
      [SKIPPED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 3 } },
    });
    expect(board.map(fixedBy)).toEqual([null, null, null]);
    expect(places(board, "revenue")[0]).toEqual([BLOCKED, "to_do", 1]);
  });
});

describe("the board's order", () => {
  it("lists items placed by hand first, then ranked items by position", () => {
    const board = seeded({
      [HEADINGS]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "revenue", position: 2 } },
      [BLOCKED]: { lane: "to_do", savedLane: "to_do", ranking: { profile: "revenue", position: 1 } },
      [SKIPPED]: { lane: "backlog", savedLane: "backlog" },
    });
    expect(inBoardOrder(board).map((item) => item.key)).toEqual([SKIPPED, BLOCKED, HEADINGS]);
  });
});

describe("pending changes", () => {
  it("keeps AI flags separate from confirmed urgency without changing the saved lane", () => {
    const board = seeded({
      [HEADINGS]: { aiFlagged: true },
      [SKIPPED]: { urgent: true },
    });
    expect(pendingChanges(board, previewProfile(board, "reach"))).toMatchObject([
      { key: HEADINGS, from: "needs_decision", aiFlagged: true, urgent: false },
      { key: BLOCKED, from: "needs_decision", urgent: false },
      { key: SKIPPED, from: "needs_decision", urgent: true },
    ]);
  });

  it("only include profile proposals, even with legacy manual drafts", () => {
    const board = seeded({ [SKIPPED]: { lane: "to_do", draft: true } });
    expect(pendingChanges(board, previewProfile(board, "revenue"))).toEqual([
      expect.objectContaining({
        key: BLOCKED,
        from: "needs_decision",
        to: "to_do",
        by: "revenue",
        reason: "1st by revenue: 2 firms represent $30,000 in monthly recurring revenue.",
      }),
      expect.objectContaining({ key: HEADINGS, from: "needs_decision", to: "backlog", by: "revenue" }),
    ]);
  });

  it("are none on a board with nothing staged, and none for a preview that matches what is saved", () => {
    expect(pendingChanges(seeded())).toEqual([]);
    const saved = seeded({
      [HEADINGS]: { lane: "to_do", savedLane: "to_do", ranking: { profile: "reach", position: 1 } },
      [BLOCKED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 2 } },
      [SKIPPED]: { lane: "backlog", savedLane: "backlog", ranking: { profile: "reach", position: 3 } },
    });
    expect(pendingChanges(saved, previewProfile(saved, "reach"))).toEqual([]);
    expect(pendingChanges(saved, previewProfile(saved, "revenue")).map((change) => change.key)).toEqual([
      BLOCKED,
      HEADINGS,
    ]);
  });
});

describe("changes the board's filter hides", () => {
  it("are still listed, each marked as outside the filter, with its urgent cue, and counted in words", () => {
    const board = seeded({ [SKIPPED]: { urgent: true } });
    const changes = pendingChanges(board, previewProfile(board, "reach"), new Set([BLOCKED]));
    expect(changes.map((change) => [change.key, change.outsideFilter, change.urgent])).toEqual([
      [HEADINGS, true, false],
      [BLOCKED, false, false],
      [SKIPPED, true, true],
    ]);
    expect(scopeLabel(changes)).toBe("3 items change · 2 are outside the current filter");
    expect(scopeLabel(changes.slice(0, 2))).toBe("2 items change · 1 is outside the current filter");
    // With no filter nothing is outside it.
    const unfiltered = pendingChanges(board, previewProfile(board, "reach"));
    expect(unfiltered.every((change) => !change.outsideFilter)).toBe(true);
    expect(scopeLabel(unfiltered)).toBe("3 items change");
    expect(scopeLabel(unfiltered.slice(0, 1))).toBe("1 item changes");
  });

  it("carries the figure on its own for the preview's first line", () => {
    expect(previewProfile(seeded(), "reach")[0]?.figure).toBe("8 distinct firms reported this.");
    expect(previewProfile(seeded(), "revenue")[0]?.figure).toBe(
      "2 firms represent $30,000 in monthly recurring revenue.",
    );
  });
});

describe("what the dropdown says about a profile", () => {
  it("names the work it would put first, with the figure, from the board's own numbers", () => {
    expect(profileSummary(seeded(), "reach")).toBe(
      "Orders work by distinct firms. First: Word loses heading styles, 8 firms.",
    );
    expect(profileSummary(seeded(), "revenue")).toBe(
      "Orders work by the monthly recurring revenue of its distinct firms, each firm once. First: Word export never produces a file, $30,000.",
    );
    expect(profileSummary([], "reach")).toBe("Orders work by distinct firms. Nothing to order yet.");
  });
});
