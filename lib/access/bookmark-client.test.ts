import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_FORM_ATTRIBUTE,
  captureBookmark,
  claimBookmark,
  resetBookmarkForTests,
  type BookmarkAttempt,
  type BookmarkWindow,
} from "./bookmark-client";

// A made-up value: nothing here is, or resembles, a real access code.
const CODE = "made-up#value&for+tests";
const ENCODED = "made-up%23value%26for%2Btests";

/** The few parts of a browser window the capture touches. */
function fakeWindow(options: {
  hash: string;
  path?: string;
  search?: string;
  form?: boolean;
  loading?: boolean;
  state?: unknown;
}) {
  const listeners = new Map<string, (() => void)[]>();
  const on = (type: string, listener: () => void) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  };
  const emit = (type: string) => listeners.get(type)?.forEach((listener) => listener());
  const replaced: { state: unknown; url: string }[] = [];
  const pushState = vi.fn();
  const win = {
    location: {
      pathname: options.path ?? "/",
      search: options.search ?? "",
      hash: options.hash,
    },
    history: {
      state: options.state ?? null,
      replaceState(state: unknown, _unused: string, url: string) {
        replaced.push({ state, url });
        const at = url.indexOf("#");
        win.location.hash = at < 0 ? "" : url.slice(at);
      },
      pushState,
    },
    document: {
      readyState: options.loading ? "loading" : "interactive",
      querySelector: (selector: string) =>
        options.form !== false && selector === `[${ACCESS_FORM_ATTRIBUTE}]` ? {} : null,
      addEventListener: on,
    },
    addEventListener: on,
  };
  return {
    win: win as unknown as BookmarkWindow,
    location: win.location,
    replaced,
    pushState,
    finishParsing() {
      win.document.readyState = "interactive";
      emit("DOMContentLoaded");
    },
    changeHash(hash: string) {
      win.location.hash = hash;
      emit("hashchange");
    },
  };
}

function claims() {
  const received: BookmarkAttempt[] = [];
  const release = claimBookmark((attempt) => received.push(attempt));
  return { received, release };
}

beforeEach(() => resetBookmarkForTests());

describe("demo bookmark capture", () => {
  it("replaces the address with one that has no code, keeping path, query, other fragment parts and history state", () => {
    const state = { from: "router" };
    const page = fakeWindow({
      hash: `#notes&demoCode=${ENCODED}`,
      path: "/inbox",
      search: "?view=recent",
      state,
    });
    captureBookmark(page.win);
    expect(page.replaced).toEqual([{ state, url: "/inbox?view=recent#notes" }]);
    expect(page.pushState).not.toHaveBeenCalled();
  });

  it("leaves the address alone when the fragment carries no code", () => {
    const page = fakeWindow({ hash: "#notes" });
    captureBookmark(page.win);
    expect(page.replaced).toEqual([]);
    expect(claims().received).toEqual([]);
  });

  it("hands the decoded code to the access form exactly once", () => {
    const page = fakeWindow({ hash: `#demoCode=${ENCODED}` });
    captureBookmark(page.win);

    // React strict mode mounts, unmounts and mounts the form again.
    const first = claims();
    first.release();
    const second = claims();

    expect(first.received).toEqual([{ code: CODE }]);
    expect(second.received).toEqual([]);
  });

  it("holds the code while the page is still arriving and the form is in it", () => {
    const page = fakeWindow({ hash: `#demoCode=${ENCODED}`, loading: true });
    captureBookmark(page.win);
    expect(page.replaced).toHaveLength(1);
    page.finishParsing();
    expect(claims().received).toEqual([{ code: CODE }]);
  });

  it("strips and then forgets the code when the page has no access form: already authorised, locked or open", () => {
    const page = fakeWindow({ hash: `#demoCode=${ENCODED}`, form: false, loading: true });
    captureBookmark(page.win);
    expect(page.replaced).toEqual([{ state: null, url: "/" }]);
    page.finishParsing();
    expect(claims().received).toEqual([]);
  });

  it("reports an empty or malformed code as an attempt without a code, and still strips it", () => {
    for (const hash of ["#demoCode=", "#demoCode=%E0%A4%A"]) {
      resetBookmarkForTests();
      const page = fakeWindow({ hash });
      captureBookmark(page.win);
      expect(page.replaced).toEqual([{ state: null, url: "/" }]);
      expect(claims().received).toEqual([{ code: null }]);
    }
  });

  it("strips a code that arrives later on the same page and hands it to a waiting form once", () => {
    const page = fakeWindow({ hash: "" });
    captureBookmark(page.win);
    const form = claims();
    page.changeHash(`#demoCode=${ENCODED}`);
    expect(page.replaced).toEqual([{ state: null, url: "/" }]);
    expect(page.location.hash).toBe("");
    expect(form.received).toEqual([{ code: CODE }]);

    // Its own replaceState fires no second delivery, and nothing is left over.
    page.changeHash("");
    expect(form.received).toHaveLength(1);
    form.release();
    expect(claims().received).toEqual([]);
  });

  it("does nothing outside a browser", () => {
    expect(() => captureBookmark(undefined)).not.toThrow();
  });
});
