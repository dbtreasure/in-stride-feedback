import { afterEach, describe, expect, it, vi } from "vitest";
import { resetBookmarkForTests } from "@/lib/access/bookmark-client";
import { setAnalyticsCapture, track } from "./events";

// A made-up value: nothing here is, or resembles, a real access code.
const ENCODED = "made-up%23value%26for%2Btests";
const MARKERS = ["made-up", "democode", "value%26for"];

/** What analytics could read from the page at one moment. */
interface Seen {
  when: string;
  href: string;
  argument: string;
}

const seen: Seen[] = [];
let page: ReturnType<typeof bookmarkedPage>;

/** A window opened on a bookmark, with just enough behaviour to be stripped. */
function bookmarkedPage(hash: string) {
  const location = {
    origin: "https://demo.example",
    pathname: "/",
    search: "?from=bookmark",
    hash,
    get href() {
      return `${location.origin}${location.pathname}${location.search}${location.hash}`;
    },
  };
  return {
    location,
    history: {
      state: null,
      replaceState(_state: unknown, _unused: string, url: string) {
        const at = url.indexOf("#");
        location.hash = at < 0 ? "" : url.slice(at);
      },
    },
    document: {
      readyState: "loading",
      referrer: "",
      querySelector: () => ({}),
      addEventListener: () => undefined,
    },
    addEventListener: () => undefined,
  };
}

vi.mock("posthog-js", () => ({
  default: {
    // Stands in for the library: notes the address it could capture when it
    // starts (replay's first snapshot, the initial page view) and on events.
    init(_key: string, config: unknown) {
      seen.push({ when: "init", href: page.location.href, argument: JSON.stringify(config) });
    },
    capture(name: string, properties: unknown) {
      seen.push({
        when: `capture:${name}`,
        href: page.location.href,
        argument: JSON.stringify(properties),
      });
    },
  },
}));

async function loadInstrumentation(key: string, hash: string) {
  seen.length = 0;
  page = bookmarkedPage(hash);
  vi.stubGlobal("window", page);
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_SESSION_REPLAY", "true");
  await import("@/instrumentation-client");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  setAnalyticsCapture(null);
  resetBookmarkForTests();
});

describe("client instrumentation and the demo bookmark", () => {
  it("has already taken the code out of the address when analytics and replay start, and when the first event is captured", async () => {
    await loadInstrumentation("phc_test_double", `#notes&demoCode=${ENCODED}`);
    // The address is clean as soon as the module has run, before the
    // analytics library has even been fetched.
    expect(page.location.href).toBe("https://demo.example/?from=bookmark#notes");

    await vi.waitFor(() => expect(seen.map((entry) => entry.when)).toEqual(["init"]));
    track({ name: "demo_access_granted" });

    expect(seen.map((entry) => entry.when)).toEqual(["init", "capture:demo_access_granted"]);
    for (const entry of seen) {
      expect(entry.href).toBe("https://demo.example/?from=bookmark#notes");
      for (const marker of MARKERS) {
        expect(entry.href.toLowerCase()).not.toContain(marker);
        expect(entry.argument.toLowerCase()).not.toContain(marker);
      }
    }
  });

  it("keeps analytics and replay offline in fake provider mode even with a project key", async () => {
    vi.stubEnv("PROVIDER_MODE", "fake");
    const { default: config } = await import("@/next.config");
    for (const [name, value] of Object.entries(config.env ?? {})) vi.stubEnv(name, value);
    await loadInstrumentation("phc_test_double", `#demoCode=${ENCODED}`);
    await vi.dynamicImportSettled();
    expect(page.location.href).toBe("https://demo.example/?from=bookmark");
    expect(seen).toEqual([]);
  });

  it("takes the code out of the address when analytics is not configured", async () => {
    await loadInstrumentation("", `#demoCode=${ENCODED}`);
    expect(page.location.href).toBe("https://demo.example/?from=bookmark");
    expect(seen).toEqual([]);
  });

  it("still hands the code to the access form after stripping it", async () => {
    await loadInstrumentation("phc_test_double", `#demoCode=${ENCODED}`);
    // The instrumentation's copy of the bookmark module was loaded afresh.
    const fresh = await import("@/lib/access/bookmark-client");
    const received: unknown[] = [];
    fresh.claimBookmark((attempt) => received.push(attempt));
    expect(received).toEqual([{ code: "made-up#value&for+tests" }]);
  });
});
