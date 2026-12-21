import { describe, expect, it } from "vitest";
import { emailAddress, messageText, referencesIn, subjectLine } from "./text";

describe("what the app takes from a received email", () => {
  it("reads the sender's address from a From header with or without a name, in lower case", () => {
    expect(emailAddress("Owen Bell <Owen.Bell@Bell-Reed.example>")).toBe("owen.bell@bell-reed.example");
    expect(emailAddress("  owen.bell@bell-reed.example ")).toBe("owen.bell@bell-reed.example");
    expect(emailAddress('"owen.bell@bell-reed.example" <someone@elsewhere.example>')).toBe(
      "someone@elsewhere.example",
    );
  });

  it("finds no address in text that is not one", () => {
    expect(emailAddress("Owen Bell")).toBeNull();
    expect(emailAddress("<not an address>")).toBeNull();
    expect(emailAddress("")).toBeNull();
  });

  it("finds the report references a subject cites, in order and once each", () => {
    expect(referencesIn("Re: Follow-up on ESQ-7K2M9QXD")).toEqual(["ESQ-7K2M9QXD"]);
    expect(referencesIn("esq-7k2m9qxd and ESQ-00000000, again ESQ-7K2M9QXD")).toEqual([
      "ESQ-7K2M9QXD",
      "ESQ-00000000",
    ]);
    // I, L, O and U are never in a reference.
    expect(referencesIn("About ESQ-ILOUILOU and ESQ-123")).toEqual([]);
  });

  it("keeps the subject as one line of plain text, cut to size", () => {
    expect(subjectLine("  The export\r\n lost\tmy headings\u0000 ")).toBe("The export lost my headings");
    const long = subjectLine("x".repeat(1000));
    expect(Array.from(long)).toHaveLength(300);
    expect(long.endsWith("…")).toBe(true);
  });

  it("uses the plain-text body as the message, cut to the length of a comment", () => {
    expect(messageText({ text: "  Line one\r\nLine two\u0000  ", html: "<p>ignored</p>" })).toBe(
      "Line one\nLine two",
    );
    const long = messageText({ text: "é".repeat(5000), html: null });
    expect(Array.from(long ?? "")).toHaveLength(4000);
    expect(long?.endsWith("…")).toBe(true);
  });

  it("leaves markup as text when it arrives in the plain-text body", () => {
    expect(messageText({ text: "<script>alert(1)</script> <b>bold</b>", html: null })).toBe(
      "<script>alert(1)</script> <b>bold</b>",
    );
  });

  it("removes the tags of an HTML-only email and never keeps a script or style", () => {
    expect(
      messageText({
        text: null,
        html: "<style>p{color:red}</style><p>First <b>point</b>.</p><script>alert(1)</script><div>Second.</div>",
      }),
    ).toBe("First point .\nSecond.");
  });

  it("has no message for an email that says nothing", () => {
    expect(messageText({ text: " \n ", html: null })).toBeNull();
    expect(messageText({ text: null, html: "<p> </p>" })).toBeNull();
  });
});
