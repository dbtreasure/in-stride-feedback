import { describe, expect, it } from "vitest";
import { readBookmark } from "./bookmark";

// Made-up values. Nothing here is, or resembles, a real access code.
describe("demo bookmark fragment", () => {
  it("finds nothing in a fragment that carries no demo code", () => {
    for (const hash of ["", "#", "#notes", "#a=1&b=2", "#demoCodes=x", "#xdemoCode=x"]) {
      expect(readBookmark(hash)).toEqual({ found: false });
    }
  });

  it("takes the code out and leaves an empty fragment behind", () => {
    expect(readBookmark("#demoCode=plain-made-up-value")).toEqual({
      found: true,
      code: "plain-made-up-value",
      hash: "",
    });
  });

  it("percent-decodes reserved characters and UTF-8", () => {
    expect(
      readBookmark("#demoCode=a%23b%26c%2Bd%25e%3Df%20g%C3%A9%E2%9C%93"),
    ).toMatchObject({ code: "a#b&c+d%e=f gé✓" });
  });

  it("reads a literal plus as a plus, not a space", () => {
    expect(readBookmark("#demoCode=one+two")).toMatchObject({ code: "one+two" });
  });

  it("keeps everything after the first equals sign as the value", () => {
    expect(readBookmark("#demoCode=a=b==")).toMatchObject({ code: "a=b==" });
  });

  it("treats malformed percent-encoding as an invalid code without throwing", () => {
    for (const hash of ["#demoCode=abc%", "#demoCode=%E0%A4%A", "#demoCode=%zz", "#demoCode=%C3"]) {
      expect(readBookmark(hash)).toEqual({ found: true, code: null, hash: "" });
    }
  });

  it("treats an empty or blank code as invalid", () => {
    for (const hash of ["#demoCode=", "#demoCode", "#demoCode=%20%20"]) {
      expect(readBookmark(hash)).toEqual({ found: true, code: null, hash: "" });
    }
  });

  it("preserves the other parts of the fragment, in order", () => {
    expect(readBookmark("#section-2&demoCode=made-up&view=wide")).toEqual({
      found: true,
      code: "made-up",
      hash: "#section-2&view=wide",
    });
    expect(readBookmark("#demoCode=made-up&section-2")).toMatchObject({ hash: "#section-2" });
    expect(readBookmark("#section-2&demoCode=made-up")).toMatchObject({ hash: "#section-2" });
  });

  it("removes every copy of the parameter and uses the first", () => {
    expect(readBookmark("#demoCode=first&x=1&demoCode=second")).toEqual({
      found: true,
      code: "first",
      hash: "#x=1",
    });
  });

  it("also removes the parameter when its name is written in another case or encoded", () => {
    for (const hash of ["#democode=made-up", "#DEMOCODE=made-up", "#demo%43ode=made-up"]) {
      expect(readBookmark(hash)).toEqual({ found: true, code: "made-up", hash: "" });
    }
  });

  it("never leaves the code, encoded or decoded, in the remaining fragment", () => {
    const encoded = "s3cr%23t%26v%2Balue%25%3D%20%C3%A9";
    for (const hash of [
      `#demoCode=${encoded}`,
      `#a=1&demoCode=${encoded}&b=2`,
      `#demoCode=${encoded}&demoCode=${encoded}`,
    ]) {
      const result = readBookmark(hash);
      expect(result.found).toBe(true);
      if (!result.found) continue;
      expect(result.hash).not.toContain("s3cr");
      expect(result.hash.toLowerCase()).not.toContain("democode");
    }
  });
});
