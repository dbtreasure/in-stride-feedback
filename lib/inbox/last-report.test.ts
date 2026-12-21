import { describe, expect, it } from "vitest";
import { lastReportCookie, reportInPath, reportToOpen } from "./last-report";

describe("the report the Inbox opens", () => {
  const references = ["ESQ-NEWEST01", "ESQ-MIDDLE01", "ESQ-0LDEST01"];

  it("is the remembered report when it exists", () => {
    expect(reportToOpen("ESQ-MIDDLE01", references)).toBe("ESQ-MIDDLE01");
  });

  it("is the newest when nothing usable is remembered", () => {
    expect(reportToOpen(undefined, references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("ESQ-G0NE0001", references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("groups", references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("../kanban", references)).toBe("ESQ-NEWEST01");
  });

  it("is nothing when there are no reports", () => {
    expect(reportToOpen("ESQ-MIDDLE01", [])).toBeNull();
  });

  it("keeps a memory for each staff role", () => {
    expect(lastReportCookie("triager")).not.toBe(lastReportCookie("product_owner"));
  });

  it("reads a reference only from a report's own address", () => {
    expect(reportInPath("/inbox/ESQ-MIDDLE01")).toBe("ESQ-MIDDLE01");
    expect(reportInPath("/inbox")).toBeNull();
    expect(reportInPath("/inbox/groups")).toBeNull();
    expect(reportInPath("/kanban")).toBeNull();
  });
});
