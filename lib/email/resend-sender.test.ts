import { describe, expect, it } from "vitest";
import { createResendSender } from "./resend-sender";

// The adapter against a stubbed fetch only. Nothing here calls Resend, and
// nothing here is evidence that Resend behaves as the stub does.

type Call = { url: string; init: RequestInit };

function stub(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  };
  return { calls, fetchStub };
}

const message = {
  to: "test-inbox@in-stride.example",
  subject: "Thank you for your feedback (ESQ-7K2M9QXD)",
  text: "Thank you.",
  html: "<p>Thank you.</p>",
  idempotencyKey: "receipt/0b0f6f5e-1111-4222-8333-444455556666",
};

describe("the Resend email adapter (stubbed fetch)", () => {
  it("posts the email once to Resend's send endpoint with the key and the idempotency key", async () => {
    const { calls, fetchStub } = stub(() => Response.json({ id: "re_email_1" }));
    const sender = createResendSender({ apiKey: "re_test_placeholder", fetch: fetchStub });

    await expect(sender.send(message)).resolves.toEqual({ providerEmailId: "re_email_1" });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer re_test_placeholder");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("idempotency-key")).toBe("receipt/0b0f6f5e-1111-4222-8333-444455556666");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      from: "Esquire Feedback <onboarding@resend.dev>",
      to: ["test-inbox@in-stride.example"],
      subject: "Thank you for your feedback (ESQ-7K2M9QXD)",
      text: "Thank you.",
      html: "<p>Thank you.</p>",
    });
  });

  it("fails, without the key in the error, when Resend refuses the email", async () => {
    const { fetchStub } = stub(() =>
      Response.json(
        { statusCode: 422, name: "validation_error", message: "Invalid `to` field." },
        { status: 422 },
      ),
    );
    const sender = createResendSender({ apiKey: "re_test_placeholder", fetch: fetchStub });

    const error = await sender.send(message).then(
      () => null,
      (reason: unknown) => reason as Error,
    );
    expect(error?.message).toBe("Resend did not accept the email (422 validation_error).");
    expect(String(error)).not.toContain("re_test_placeholder");
  });

  it("fails when the answer is not JSON, or carries no email id", async () => {
    const html = stub(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(
      createResendSender({ apiKey: "re_test_placeholder", fetch: html.fetchStub }).send(message),
    ).rejects.toThrow("Resend did not accept the email (502).");

    const empty = stub(() => Response.json({}));
    await expect(
      createResendSender({ apiKey: "re_test_placeholder", fetch: empty.fetchStub }).send(message),
    ).rejects.toThrow("Resend's answer carried no email id.");
  });

  it("fails when Resend cannot be reached", async () => {
    const { fetchStub } = stub(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      createResendSender({ apiKey: "re_test_placeholder", fetch: fetchStub }).send(message),
    ).rejects.toThrow("Resend could not be reached.");
  });
});
