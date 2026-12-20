"use client";

import { useId, useState, type FormEvent } from "react";
import { track } from "@/lib/analytics/events";

/** Asks for the shared demo access code and reloads once it is accepted. */
export function AccessForm() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (response.ok) {
        track({ name: "demo_access_granted" });
        window.location.reload();
        return;
      }
      setError(
        response.status === 401
          ? "That access code is not correct."
          : "The demo is not available right now. Please try again later.",
      );
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <form className="access" onSubmit={onSubmit}>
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
