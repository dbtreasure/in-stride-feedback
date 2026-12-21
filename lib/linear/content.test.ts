import { describe, expect, it } from "vitest";
import { standAloneFullTitle, standAloneTitle } from "@/lib/kanban/view";
import { MAX_DRAFT_TITLE_CHARS, draftContent } from "./content";

const counts = { reports: 1, firms: 1 };
const MISSED = "I didn’t realize two files were skipped until I checked the results myself.";

describe("the title a Linear draft starts with", () => {
  it("is a stand-alone report's whole sentence, not the board's short title", () => {
    const words = { reference: "ESQ-0123ABCD", taskTitle: null, comment: MISSED };
    expect(standAloneTitle(words)).toBe("I didn’t realize two files were skipped until I checked the…");
    const draft = draftContent({ kind: "report", fullTitle: standAloneFullTitle(words), counts }, []);
    expect(draft.title).toBe(MISSED);
  });

  it("is a group's own title", () => {
    const draft = draftContent({ kind: "group", fullTitle: "Word loses heading styles", counts }, []);
    expect(draft.title).toBe("Word loses heading styles");
  });

  it("is cut at a word, without an ellipsis, only past Linear's real limit", () => {
    const long = `${"word ".repeat(40)}end`;
    expect(long.length).toBeGreaterThan(MAX_DRAFT_TITLE_CHARS);
    const draft = draftContent(
      { kind: "report", fullTitle: standAloneFullTitle({ reference: "ESQ-0123ABCD", taskTitle: null, comment: long }), counts },
      [],
    );
    expect(draft.title).toBe("word ".repeat(36).trimEnd());
    expect(draft.title).toHaveLength(179);
    expect(draft.title).not.toContain("…");
  });
});
