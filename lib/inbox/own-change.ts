// Browser only. How a section of an open triage card says "I just saved a
// change", so the rest of the screen (the list row, the card's top line) can
// catch up at once instead of at the next look.
const OWN_CHANGE = "in-stride:own-change";

export function announceOwnChange(): void {
  window.dispatchEvent(new Event(OWN_CHANGE));
}

/** Calls `listener` on every own change. Returns how to stop listening. */
export function onOwnChange(listener: () => void): () => void {
  window.addEventListener(OWN_CHANGE, listener);
  return () => window.removeEventListener(OWN_CHANGE, listener);
}
