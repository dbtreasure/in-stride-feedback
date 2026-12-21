import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createResendReader } from "./resend-reader";

// The adapter against a stubbed fetch only. Nothing here calls Resend. The
// answer it is given is a fixture CONSTRUCTED FROM DOCUMENTATION, NOT
// CAPTURED (lib/inbound/fixtures/README.md): it is not evidence that Resend
// answers this way.

const FIXTURE = JSON.parse(
  readFileSync(new URL("../inbound/fixtures/constructed-received-email.json", import.meta.url), "utf8"),
) as Record<string, unknown> & { id: string };

type Call = { url: string; init: RequestInit };

function stub(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  };
  return { calls, fetchStub };
}

describe("the Resend received-email adapter (stubbed fetch, constructed fixture)", () => {
  it("gets the email once from the receiving endpoint with the key, and reads its fields", async () => {
    const { calls, fetchStub } = stub(() => Response.json(FIXTURE));
    const reader = createResendReader({ apiKey: "re_test_placeholder", fetch: fetchStub });

    await expect(reader.getReceivedEmail(FIXTURE.id)).resolves.toEqual({
      emailId: "56761188-7520-42d8-8898-ff6fc54ce618",
      from: "Owen Bell <owen.bell@bell-reed.example>",
      to: ["feedback@in-stride.example"],
      receivedFor: ["feedback@in-stride.example"],
      subject: "The export lost my headings",
      text: "When I export a memo to Word, every heading comes out as plain text.",
      html: "<p>When I export a memo to Word, every heading comes out as <b>plain text</b>.</p>",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api.resend.com/emails/receiving/56761188-7520-42d8-8898-ff6fc54ce618",
    );
    expect(calls[0]?.init.method).toBe("GET");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer re_test_placeholder");
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it("reads an email with no text body, no subject and no delivery list", async () => {
    const { fetchStub } = stub(() =>
      Response.json({ id: "abc123", from: "someone@elsewhere.example", to: ["a@b.example", 7], text: null }),
    );
    const reader = createResendReader({ apiKey: "re_test_placeholder", fetch: fetchStub });
    await expect(reader.getReceivedEmail("abc123")).resolves.toEqual({
      emailId: "abc123",
      from: "someone@elsewhere.example",
      to: ["a@b.example"],
      receivedFor: [],
      subject: "",
      text: null,
      html: null,
    });
  });

  it("has no email when Resend answers 404", async () => {
    const { fetchStub } = stub(() => Response.json({ name: "not_found" }, { status: 404 }));
    const reader = createResendReader({ apiKey: "re_test_placeholder", fetch: fetchStub });
    await expect(reader.getReceivedEmail(FIXTURE.id)).resolves.toBeNull();
  });

  it("never puts an id that is not one URL path segment into the request", async () => {
    const { calls, fetchStub } = stub(() => Response.json(FIXTURE));
    const reader = createResendReader({ apiKey: "re_test_placeholder", fetch: fetchStub });
    for (const id of ["../domains", "a/b", "a?b=c", "", "x".repeat(101)]) {
      await expect(reader.getReceivedEmail(id)).resolves.toBeNull();
    }
    expect(calls).toEqual([]);
  });

  it("throws without the key or the cause when Resend fails, cannot be reached or answers something else", async () => {
    const failing = createResendReader({
      apiKey: "re_test_placeholder",
      fetch: stub(() => Response.json({ name: "internal_server_error" }, { status: 500 })).fetchStub,
    });
    await expect(failing.getReceivedEmail(FIXTURE.id)).rejects.toThrow(
      "Resend did not return the received email (500).",
    );

    const unreachable = createResendReader({
      apiKey: "re_test_placeholder",
      fetch: async () => {
        throw new Error("connect failed with Bearer re_test_placeholder");
      },
    });
    const error = await unreachable.getReceivedEmail(FIXTURE.id).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Resend could not be reached.");
    expect((error as Error).cause).toBeUndefined();

    const other = createResendReader({
      apiKey: "re_test_placeholder",
      fetch: stub(() => Response.json({ ...FIXTURE, id: "some-other-email" })).fetchStub,
    });
    await expect(other.getReceivedEmail(FIXTURE.id)).rejects.toThrow("not the received email asked for");
  });
});
