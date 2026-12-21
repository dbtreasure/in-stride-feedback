import { getGlobalTraceProvider, setTracingDisabled } from "@openai/agents";
import { describe, expect, it } from "vitest";
import { getProviderMode } from "./provider-mode";
import {
  getClassifier,
  getGrouper,
  getTagger,
  MissingProviderConfigError,
  ProvidersRefusedError,
} from "./providers";

const LOCAL_DB = "postgres://user:pw@127.0.0.1:54329/dev";
const REMOTE_DB = "postgres://user:pw@db.example.com/prod";

describe("provider mode", () => {
  it.each([
    ["tagging", getTagger],
    ["grouping", getGrouper],
    ["classification", getClassifier],
  ] as const)(
    "disables SDK trace export when %s loads before any chat request",
    async (_, load) => {
      setTracingDisabled(false);
      await load({ OPENAI_API_KEY: "unused" });
      expect(getGlobalTraceProvider().createTrace({ name: "test" }).toJSON()).toBeNull();
    },
  );

  it("uses the real providers unless told otherwise", () => {
    expect(getProviderMode({})).toEqual({ mode: "real" });
    expect(getProviderMode({ PROVIDER_MODE: " Real " })).toEqual({ mode: "real" });
  });

  it("allows fake providers only off Vercel with a local database", () => {
    expect(
      getProviderMode({ PROVIDER_MODE: "fake", DATABASE_URL: LOCAL_DB }),
    ).toEqual({ mode: "fake" });
    // A production build on this machine is how the browser checks run.
    expect(
      getProviderMode({
        PROVIDER_MODE: "fake",
        DATABASE_URL: LOCAL_DB,
        NODE_ENV: "production",
      }),
    ).toEqual({ mode: "fake" });
  });

  it.each([
    ["VERCEL", { VERCEL: "1" }],
    ["VERCEL_ENV", { VERCEL_ENV: "preview" }],
    ["VERCEL_URL", { VERCEL_URL: "demo.vercel.app" }],
  ])("refuses fake providers on a deployment (%s)", (_, vercel) => {
    expect(
      getProviderMode({ PROVIDER_MODE: "fake", DATABASE_URL: LOCAL_DB, ...vercel }),
    ).toEqual({ mode: "refused", reason: "deployed" });
  });

  it.each([REMOTE_DB, undefined, "", "not a url"])(
    "refuses fake providers when the database is not local (%s)",
    (url) => {
      expect(getProviderMode({ PROVIDER_MODE: "fake", DATABASE_URL: url })).toEqual({
        mode: "refused",
        reason: "remote_database",
      });
    },
  );

  it("refuses an unknown mode instead of guessing", () => {
    expect(getProviderMode({ PROVIDER_MODE: "mock" })).toEqual({
      mode: "refused",
      reason: "unknown_mode",
    });
  });

  it("gives no classifier at all when refused, and never the fake", async () => {
    await expect(
      getClassifier({ PROVIDER_MODE: "fake", DATABASE_URL: LOCAL_DB, VERCEL: "1", OPENAI_API_KEY: "k" }),
    ).rejects.toBeInstanceOf(ProvidersRefusedError);
    await expect(
      getClassifier({ PROVIDER_MODE: "fake", DATABASE_URL: REMOTE_DB, OPENAI_API_KEY: "k" }),
    ).rejects.toBeInstanceOf(ProvidersRefusedError);
  });

  it("says so when the real classifier has no key", async () => {
    await expect(getClassifier({})).rejects.toBeInstanceOf(MissingProviderConfigError);
  });
});
