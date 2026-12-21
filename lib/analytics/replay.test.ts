import { afterEach, expect, it, vi } from "vitest";
import { currentRecording, recordingUrl, setRecordingReader } from "./replay";

afterEach(() => {
  vi.unstubAllEnvs();
  setRecordingReader(undefined);
});

it("links only a recording ID in the configured project, never a supplied URL", () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_ID", "23");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://us.i.posthog.com");
  const id = "01234567-1234-4567-a123-0123456789ab";
  setRecordingReader(() => id);
  expect(recordingUrl(currentRecording())).toBe("https://us.posthog.com/project/23/replay/" + id);
  expect(recordingUrl("https://elsewhere.example")).toBeNull();
  expect(recordingUrl(id + "?secret")).toBeNull();
  expect(recordingUrl(undefined)).toBeNull();
});

it("keeps the form usable when capture is missing or fails", () => {
  expect(currentRecording()).toBeUndefined();
  setRecordingReader(() => { throw new Error("blocked"); });
  expect(currentRecording()).toBeUndefined();
});
