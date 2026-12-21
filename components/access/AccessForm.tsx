"use client";

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { ACCESS_FORM_ATTRIBUTE, claimBookmark } from "@/lib/access/bookmark-client";
import { track } from "@/lib/analytics/events";

const WRONG_CODE = "That access code is not correct.";

/** Asks for the shared demo access code and reloads once it is accepted. */
export function AccessForm() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();

  /** The one way in: the same request for a typed code and a bookmarked one. */
  const submit = useCallback(async (submitted: string) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: submitted }),
      });
      if (response.ok) {
        track({ name: "demo_access_granted" });
        window.location.reload();
        return;
      }
      setError(
        response.status === 401
          ? WRONG_CODE
          : "The demo is not available right now. Please try again later.",
      );
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }, []);

  // A visitor who arrived by demo bookmark is signed in without typing. The
  // code was already taken out of the address (lib/access/bookmark-client.ts)
  // and is handed over at most once; it goes straight into the request and
  // never into state, so it is never rendered. Anything wrong with it leaves
  // this form as the fallback.
  useEffect(
    () =>
      claimBookmark((attempt) => {
        if (attempt.code === null) setError(WRONG_CODE);
        else void submit(attempt.code);
      }),
    [submit],
  );

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || busy) return;
    void submit(code);
  }

  return (
    <form className="access" onSubmit={onSubmit} {...{ [ACCESS_FORM_ATTRIBUTE]: "" }}>
      <h2>Enter the demo access code</h2>
      <p>This demo is private. Ask the person who shared it for the code.</p>
      <label htmlFor={inputId}>Access code</label>
      <input
        id={inputId}
        type="password"
        autoComplete="off"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoFocus
      />
      {error && (
        <p id={errorId} className="access-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="button button-primary"
        disabled={busy || !code.trim()}
      >
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}
