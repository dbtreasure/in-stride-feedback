import { describe, expect, it } from "vitest";
import {
  accountLabel,
  needsTriage,
  reportTitle,
  rowsFor,
  triageStatusLabel,
  whatHappened,
} from "./view";

describe("a report's title", () => {
  it("is the title of the task it is about", () => {
    expect(reportTitle({ taskTitle: "Evidence matrix", source: "prompt" })).toBe("Evidence matrix");
  });

  it("names where the report came from when it is about no task", () => {
    expect(reportTitle({ taskTitle: null, source: "form" })).toBe("Feedback form report");
    expect(reportTitle({ taskTitle: null, source: "email" })).toBe("Email report");
    expect(reportTitle({ taskTitle: null, source: "prompt" })).toBe("Feedback prompt report");
  });
});

describe("needs triage", () => {
  it("is true while the report has no tag", () => {
    expect(needsTriage({ tagCount: 0, undecidedProposalCount: 0 })).toBe(true);
  });

  it("is true while an AI proposal waits for a decision, whatever tags it has", () => {
    expect(needsTriage({ tagCount: 2, undecidedProposalCount: 1 })).toBe(true);
  });

  it("is false once the report has a tag and nothing waits", () => {
    expect(needsTriage({ tagCount: 1, undecidedProposalCount: 0 })).toBe(false);
    expect(triageStatusLabel(false)).toBe("Triaged");
    expect(triageStatusLabel(true)).toBe("Needs triage");
  });
});

describe("the list's two views", () => {
  const rows = [
    { reference: "ESQ-00000003", needsTriage: true },
    { reference: "ESQ-00000002", needsTriage: false },
    { reference: "ESQ-00000001", needsTriage: true },
  ];

  it("Recent keeps every report in the order given", () => {
    expect(rowsFor(rows, "recent").map((row) => row.reference)).toEqual([
      "ESQ-00000003",
      "ESQ-00000002",
      "ESQ-00000001",
    ]);
  });

  it("Needs triage keeps only reports that still need it, in the same order", () => {
    expect(rowsFor(rows, "needs_triage").map((row) => row.reference)).toEqual([
      "ESQ-00000003",
      "ESQ-00000001",
    ]);
  });
});

describe("the account line", () => {
  it("calls a firm with no recurring revenue a trial", () => {
    expect(accountLabel(0)).toBe("Trial, no paid revenue");
  });

  it("calls a firm with recurring revenue a paid customer, without the amount", () => {
    expect(accountLabel(50_000)).toBe("Paid customer");
  });

  it("says nothing for a report attributed to no firm", () => {
    expect(accountLabel(null)).toBeNull();
  });
});

describe("what happened", () => {
  it("names the task and the feedback prompt for a prompted report", () => {
    expect(
      whatHappened({ source: "prompt", taskTitle: "Evidence matrix", customerName: "Maya Chen", rating: "not_good" }),
    ).toBe("Maya Chen rated “Evidence matrix” Not good when Esquire asked about it.");
  });

  it("says a form report was sent from the feedback form", () => {
    expect(
      whatHappened({ source: "form", taskTitle: null, customerName: "Maya Chen", rating: "fine" }),
    ).toBe("Maya Chen opened the feedback form in Esquire and chose Fine.");
  });

  it("does not name a sender or a rating an emailed report lacks", () => {
    expect(
      whatHappened({ source: "email", taskTitle: null, customerName: null, rating: null }),
    ).toBe("This report arrived by email, attributed to nobody, with no rating.");
  });
});
