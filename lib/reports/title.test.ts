import { describe, expect, it } from "vitest";
import { MAX_REPORT_TITLE_CHARS, reportTitle, summaryTitle } from "./title";

describe("a report's title", () => {
  it("is the first sentence of the sender's comment", () => {
    expect(
      summaryTitle({
        comment: "  Two of the five files\n were skipped. I only noticed later.",
        emailSubject: "Ignored",
        taskTitle: "Evidence matrix",
      }),
    ).toBe("Two of the five files were skipped");
    expect(summaryTitle({ comment: "Why were two missing? Please fix.", taskTitle: null })).toBe(
      "Why were two missing?",
    );
  });

  it("does not end a sentence at a full stop inside a word", () => {
    expect(summaryTitle({ comment: "Amendment No.2 is absent from v1.2 of the matrix", taskTitle: null })).toBe(
      "Amendment No.2 is absent from v1.2 of the matrix",
    );
    expect(summaryTitle({ comment: "The matrix skipped Amendment No. 2. Please fix it.", taskTitle: null })).toBe(
      "The matrix skipped Amendment No. 2",
    );
  });

  it("cuts a long comment at a word, with an ellipsis", () => {
    const title = summaryTitle({
      comment: "Every heading in my Word export came out as plain body text and the outline was empty",
      taskTitle: null,
    });
    expect(title).toBe("Every heading in my Word export came out as plain body text…");
    expect(title?.length).toBeLessThanOrEqual(MAX_REPORT_TITLE_CHARS + 1);
    const unbroken = summaryTitle({ comment: "x".repeat(300), taskTitle: null });
    expect(unbroken).toBe(`${"x".repeat(MAX_REPORT_TITLE_CHARS - 1)}…`);
  });

  it("falls back to the email subject, then the task", () => {
    expect(
      summaryTitle({ comment: null, emailSubject: " The export lost my headings ", taskTitle: "Brief" }),
    ).toBe("The export lost my headings");
    expect(summaryTitle({ comment: "  ", emailSubject: null, taskTitle: "Evidence matrix" })).toBe(
      "Evidence matrix",
    );
    expect(summaryTitle({ comment: null, taskTitle: null })).toBeNull();
  });

  it("names the source and the rating when the report has no words of its own", () => {
    expect(reportTitle({ comment: null, taskTitle: null, source: "form", rating: "fine" })).toBe(
      "Feedback form report · Fine",
    );
    expect(reportTitle({ comment: null, taskTitle: null, source: "email", rating: null })).toBe("Email report");
    expect(reportTitle({ comment: "Too slow.", taskTitle: "Brief", source: "prompt", rating: "not_good" })).toBe(
      "Too slow",
    );
  });
});
