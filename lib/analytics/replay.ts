// Keep only the recording identifier, never an arbitrary URL from the client.
export function recordingId(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : undefined;
}

let readSession: (() => string | undefined) | undefined;

export function setRecordingReader(read: typeof readSession) {
  readSession = read;
}

export function currentRecording() {
  try {
    return recordingId(readSession?.());
  } catch {
    // Blocking analytics must never prevent a rating.
    return undefined;
  }
}

export function recordingUrl(id: unknown) {
  const session = recordingId(id);
  const project = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_ID?.trim() ||
    process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!session || !project || !/^(?:\d+|phc_[a-zA-Z0-9_]+)$/.test(project)) return null;
  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST === "https://eu.i.posthog.com"
    ? "eu.posthog.com" : "us.posthog.com";
  return `https://${host}/project/${project}/replay/${session}`;
}
