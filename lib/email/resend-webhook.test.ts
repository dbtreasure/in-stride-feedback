import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyResendWebhook } from "./resend-webhook";

// The worked example from Svix's documentation of its signature scheme, which
// Resend's webhooks are documented to use. Not a secret.
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const TIMESTAMP = "1614265330";
const BODY = '{"test": 2432232314}';
const SIGNATURE = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
const AT = new Date(Number(TIMESTAMP) * 1000);

const headers = (values: Record<string, string>) => new Headers(values);
const signed = (overrides: Record<string, string> = {}) =>
  headers({
    "svix-id": ID,
    "svix-timestamp": TIMESTAMP,
    "svix-signature": SIGNATURE,
    ...overrides,
  });

describe("verifying a Resend webhook signature", () => {
  it("accepts the documented example", () => {
    expect(verifyResendWebhook({ secret: SECRET, headers: signed(), body: BODY, now: AT })).toBe(true);
  });

  it("accepts when any one of several listed signatures is right", () => {
    const several = `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ${SIGNATURE} v2,ignored`;
    expect(
      verifyResendWebhook({
        secret: SECRET,
        headers: signed({ "svix-signature": several }),
        body: BODY,
        now: AT,
      }),
    ).toBe(true);
  });

  it("refuses a changed body, a changed id, and a signature made with another secret", () => {
    expect(
      verifyResendWebhook({ secret: SECRET, headers: signed(), body: '{"test": 1}', now: AT }),
    ).toBe(false);
    expect(
      verifyResendWebhook({
        secret: SECRET,
        headers: signed({ "svix-id": "msg_other" }),
        body: BODY,
        now: AT,
      }),
    ).toBe(false);
    const other = createHmac("sha256", Buffer.from("another secret"))
      .update(`${ID}.${TIMESTAMP}.${BODY}`)
      .digest("base64");
    expect(
      verifyResendWebhook({
        secret: SECRET,
        headers: signed({ "svix-signature": `v1,${other}` }),
        body: BODY,
        now: AT,
      }),
    ).toBe(false);
  });

  it("refuses a request with a header missing or malformed", () => {
    for (const name of ["svix-id", "svix-timestamp", "svix-signature"]) {
      const without = signed();
      without.delete(name);
      expect(verifyResendWebhook({ secret: SECRET, headers: without, body: BODY, now: AT })).toBe(false);
    }
    expect(
      verifyResendWebhook({
        secret: SECRET,
        headers: signed({ "svix-timestamp": "yesterday" }),
        body: BODY,
        now: AT,
      }),
    ).toBe(false);
    expect(
      verifyResendWebhook({
        secret: SECRET,
        headers: signed({ "svix-signature": "g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" }),
        body: BODY,
        now: AT,
      }),
    ).toBe(false);
  });

  it("refuses a correctly signed request more than five minutes old or from the future", () => {
    const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);
    expect(verifyResendWebhook({ secret: SECRET, headers: signed(), body: BODY, now: minutes(4) })).toBe(true);
    expect(verifyResendWebhook({ secret: SECRET, headers: signed(), body: BODY, now: minutes(6) })).toBe(false);
    expect(verifyResendWebhook({ secret: SECRET, headers: signed(), body: BODY, now: minutes(-6) })).toBe(false);
  });

  it("refuses everything when no secret is configured", () => {
    for (const secret of [undefined, "", "   ", "whsec_"]) {
      expect(verifyResendWebhook({ secret, headers: signed(), body: BODY, now: AT })).toBe(false);
    }
  });
});
