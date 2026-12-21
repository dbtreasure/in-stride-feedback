import { describe, expect, it } from "vitest";
import { authorRoleLabel, upvoteTallyLabel } from "./card-view";

describe("internal material wording", () => {
  it("always calls the tally internal upvotes, so it cannot pass for customer demand", () => {
    expect(upvoteTallyLabel(0)).toBe("0 internal upvotes");
    expect(upvoteTallyLabel(1)).toBe("1 internal upvote");
    expect(upvoteTallyLabel(2)).toBe("2 internal upvotes");
  });

  it("names the role of an internal comment's author", () => {
    expect(authorRoleLabel("triager")).toBe("Triager");
    expect(authorRoleLabel("product_owner")).toBe("Product owner");
  });
});
