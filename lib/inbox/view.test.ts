import { describe, expect, it } from "vitest";
import {
  accountLabel,
  needsTriage,
  reportTitle,
  rowsFor,
  triageStatusLabel,
  requestBehindPrompt,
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
  const excerpt = [
    { role: "user", content: "Review these five files\n and build an evidence matrix.", earnedPrompt: false },
    { role: "assistant", content: "Evidence matrix: three files reviewed.", earnedPrompt: true },
    { role: "user", content: "Why are two missing?", earnedPrompt: false },
  ];

  it("finds what the attorney asked for before the reply that earned the prompt", () => {
    expect(requestBehindPrompt(excerpt)).toBe("Review these five files and build an evidence matrix.");
  });

  it("finds no request when no reply earned a prompt or nothing precedes it", () => {
    expect(requestBehindPrompt(excerpt.map((message) => ({ ...message, earnedPrompt: false })))).toBeNull();
    expect(requestBehindPrompt(excerpt.slice(1))).toBeNull();
    expect(requestBehindPrompt([])).toBeNull();
  });

  it("shortens a long request", () => {
    const long = requestBehindPrompt([
      { role: "user", content: "word ".repeat(100), earnedPrompt: false },
      { role: "assistant", content: "Done.", earnedPrompt: true },
    ]);
    expect(long).toHaveLength(180);
    expect(long?.endsWith("…")).toBe(true);
  });

  it("tells the task and the request of a prompted report, without repeating the rating", () => {
    expect(
      whatHappened({
        source: "prompt",
        taskTitle: "Evidence matrix",
        customerName: "Maya Chen",
        request: "Review these five files and build an evidence matrix.",
      }),
    ).toBe(
      "Maya Chen asked Esquire: “Review these five files and build an evidence matrix.” Esquire answered with “Evidence matrix” and then asked for feedback.",
    );
  });

  it("names only the task when the request is not recorded", () => {
    expect(
      whatHappened({ source: "prompt", taskTitle: "Evidence matrix", customerName: "Maya Chen", request: null }),
    ).toBe("Maya Chen was working with Esquire on “Evidence matrix” when Esquire asked for feedback.");
  });

  it("says plainly that a form report is tied to no task", () => {
    expect(whatHappened({ source: "form", taskTitle: null, customerName: "Maya Chen", request: null })).toBe(
      "Maya Chen sent this from the feedback form in Esquire, not in answer to a feedback prompt. It is not tied to a task.",
    );
  });

  it("does not name a sender an emailed report lacks", () => {
    expect(whatHappened({ source: "email", taskTitle: null, customerName: null, request: null })).toBe(
      "This report arrived by email, attributed to nobody. It is not tied to a task in Esquire.",
    );
  });
});
