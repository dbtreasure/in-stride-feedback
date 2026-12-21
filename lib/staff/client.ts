import type { StaffAction } from "./types";

export async function staffAction(action: StaffAction): Promise<void> {
  const response = await fetch("/api/staff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || "Could not save this change. Try again.");
  }
  window.dispatchEvent(new Event("stride:updated"));
}
