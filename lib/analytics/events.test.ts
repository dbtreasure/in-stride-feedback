import { afterEach, describe, expect, it, vi } from "vitest";
import {
  safeProperties,
  scrubEvent,
  scrubUrl,
  setAnalyticsCapture,
  track,
} from "./events";

afterEach(() => setAnalyticsCapture(null));

describe("analytics privacy guards", () => {
  it("keeps counts, flags and short codes, and drops anything like free text", () => {
    expect(
      safeProperties({
        turn: 3,
        stopped: false,
        error_code: "upstream_error",
        message: "My client Jane Roe is being sued by Acme",
        prompt: "What defences apply?",
        nested: { text: "hidden" },
        list: ["a"],
        "Bad Key": 1,
        not_finite: Number.NaN,
      }),
    ).toEqual({ turn: 3, stopped: false, error_code: "upstream_error" });
  });

  it("strips query strings and fragments from URLs", () => {
    expect(scrubUrl("https://demo.example/chat?matter=roe-v-acme#notes")).toBe(
      "https://demo.example/chat",
    );
    expect(scrubUrl("/chat?code=abc")).toBe("/chat");
    expect(scrubUrl(undefined)).toBeUndefined();
  });

  it("scrubs URL properties on outgoing events", () => {
    const event = scrubEvent({
      event: "$pageview",
      properties: {
        $current_url: "https://demo.example/?access=secret",
        $referrer: "https://mail.example/inbox?id=42",
        turn: 1,
      },
      $set_once: { $initial_current_url: "https://demo.example/?access=secret" },
    });
    expect(event?.properties).toEqual({
      $current_url: "https://demo.example/",
      $referrer: "https://mail.example/inbox",
      turn: 1,
    });
    expect(event?.$set_once).toEqual({
      $initial_current_url: "https://demo.example/",
    });
  });

  it.each(["$autocapture", "$copy_autocapture", "$rageclick", "$exception"])(
    "blocks %s events, which can carry page text",
    (name) => {
      expect(scrubEvent({ event: name, properties: {} })).toBeNull();
    },
  );

  it("does nothing when analytics is not configured", () => {
    expect(() =>
      track({ name: "chat_message_sent", properties: { turn: 1, source: "typed" } }),
    ).not.toThrow();
  });

  it("sends only sanitised properties and survives a failing client", () => {
    const capture = vi.fn();
    setAnalyticsCapture(capture);
    track({ name: "chat_reply_failed", properties: { turn: 2, error_code: "network" } });
    expect(capture).toHaveBeenCalledWith("chat_reply_failed", {
      turn: 2,
      error_code: "network",
    });

    setAnalyticsCapture(() => {
      throw new Error("blocked by browser");
    });
    expect(() => track({ name: "demo_access_granted" })).not.toThrow();
  });
});
