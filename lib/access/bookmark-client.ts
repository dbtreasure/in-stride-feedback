/**
 * Browser side of the demo bookmark (see ./bookmark.ts).
 *
 * `captureBookmark` runs from instrumentation-client.ts, which Next.js
 * executes before the app hydrates and which is also the only place analytics
 * and session replay are started. It takes the code out of the address with
 * `history.replaceState` straight away, on every kind of visit, so nothing
 * that runs later can read it from the URL and no history entry keeps it.
 *
 * The code then exists only in this module's memory until the access form
 * claims it for its one submit. It is never logged, stored or rendered, and
 * it is dropped unclaimed when the page has no access form (the visitor is
 * already in, or the gate is locked or open).
 */
import { readBookmark } from "./bookmark";

/** Marks the access form in the server-rendered page. */
export const ACCESS_FORM_ATTRIBUTE = "data-demo-access-form";

/** One arrival by bookmark. `code` is null when it was empty or malformed. */
export interface BookmarkAttempt {
  code: string | null;
}

/** The parts of `window` this module uses. */
export type BookmarkWindow = Pick<Window, "addEventListener"> & {
  location: Pick<Location, "pathname" | "search" | "hash">;
  history: Pick<History, "state" | "replaceState">;
  document: Pick<Document, "readyState" | "querySelector" | "addEventListener">;
};

type Claim = (attempt: BookmarkAttempt) => void;

let pending: BookmarkAttempt | null = null;
let claim: Claim | null = null;

function take(win: BookmarkWindow): void {
  const bookmark = readBookmark(win.location.hash);
  if (!bookmark.found) return;

  // Replace, never push: the entry that held the code is gone, so refresh
  // and back cannot bring it back or submit it again.
  win.history.replaceState(
    win.history.state,
    "",
    `${win.location.pathname}${win.location.search}${bookmark.hash}`,
  );

  const attempt: BookmarkAttempt = { code: bookmark.code };
  if (claim) {
    claim(attempt);
    return;
  }
  pending = attempt;
  const forgetWithoutForm = () => {
    if (!win.document.querySelector(`[${ACCESS_FORM_ATTRIBUTE}]`)) pending = null;
  };
  if (win.document.readyState === "loading") {
    win.document.addEventListener("DOMContentLoaded", forgetWithoutForm, { once: true });
  } else {
    forgetWithoutForm();
  }
}

/**
 * Strips a bookmarked code from the address now, and again if one arrives
 * later without a page load. Call once, before anything reads the URL.
 */
export function captureBookmark(
  win: BookmarkWindow | undefined = typeof window === "undefined" ? undefined : window,
): void {
  if (!win) return;
  take(win);
  win.addEventListener("hashchange", () => take(win));
}

/**
 * The access form asks for a bookmarked code. An attempt is handed over at
 * most once, however many times the form mounts. Returns the release.
 */
export function claimBookmark(onAttempt: Claim): () => void {
  claim = onAttempt;
  const attempt = pending;
  pending = null;
  if (attempt) onAttempt(attempt);
  return () => {
    if (claim === onAttempt) claim = null;
  };
}

export function resetBookmarkForTests(): void {
  pending = null;
  claim = null;
}
