import { describe, expect, it } from "vitest";
import { lastReportCookie, reportInPath, reportToOpen } from "./last-report";

describe("the report the Inbox opens", () => {
  const references = ["ESQ-NEWEST01", "ESQ-W0RD0001", "ESQ-01DEST01"];

  it("is the remembered report when it exists", () => {
    expect(reportToOpen("ESQ-W0RD0001", references)).toBe("ESQ-W0RD0001");
  });

  it("is the newest when nothing usable is remembered", () => {
    expect(reportToOpen(undefined, references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("ESQ-G0NE0001", references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("groups", references)).toBe("ESQ-NEWEST01");
    expect(reportToOpen("../kanban", references)).toBe("ESQ-NEWEST01");
  });

  it.each(["I", "L", "O", "U"])("rejects %s in remembered references and report paths", (letter) => {
    const invalid = `ESQ-W${letter}RD0001`;
    expect(reportInPath(`/inbox/${invalid}`)).toBeNull();
    expect(reportToOpen(invalid, [...references, invalid])).toBe("ESQ-NEWEST01");
  });

  it("is nothing when there are no reports", () => {
    expect(reportToOpen("ESQ-W0RD0001", [])).toBeNull();
  });

  it("keeps a memory for each staff role", () => {
    expect(lastReportCookie("triager")).not.toBe(lastReportCookie("product_owner"));
  });

  it("reads a reference only from a report's own address", () => {
    expect(reportInPath("/inbox/ESQ-W0RD0001")).toBe("ESQ-W0RD0001");
    expect(reportInPath("/inbox")).toBeNull();
    expect(reportInPath("/inbox/groups")).toBeNull();
    expect(reportInPath("/kanban")).toBeNull();
  });
});
