// Optional PostHog analytics. Does nothing unless NEXT_PUBLIC_POSTHOG_KEY is
// set, and the library is only downloaded in that case.
import { setRecordingReader } from "@/lib/analytics/replay";
import { captureBookmark } from "@/lib/access/bookmark-client";
import { scrubEvent, setAnalyticsCapture } from "@/lib/analytics/events";

// First, and with or without analytics: a demo bookmark's access code is
// taken out of the address before anything below can read the URL. Analytics
// and session replay start only further down this file, so they never see it
// (proved by lib/analytics/instrumentation.test.ts).
captureBookmark();

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
const host =
  process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || "https://us.i.posthog.com";
const replay = process.env.NEXT_PUBLIC_POSTHOG_SESSION_REPLAY === "true";

if (key && process.env.NEXT_PUBLIC_DISABLE_ANALYTICS !== "true") {
  import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(key, {
        api_host: host,
        person_profiles: "identified_only",

        // Explicit events only: nothing is inferred from clicks, typing,
        // page text or errors.
        autocapture: false,
        capture_pageview: true,
        capture_pageleave: false,
        capture_exceptions: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_performance: false,
        disable_surveys: true,
        mask_all_text: true,
        mask_all_element_attributes: true,

        // Session replay is off unless explicitly enabled, and when enabled
        // every piece of text and every input is masked in the browser before
        // anything is sent. Network payloads are never recorded.
        disable_session_recording: !replay,
        enable_recording_console_log: false,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "*",
          recordHeaders: false,
          recordBody: false,
        },

        before_send: scrubEvent,
      });
      if (replay) {
        setRecordingReader(() =>
          posthog.sessionRecordingStarted() ? posthog.get_session_id() : undefined,
        );
      }
      setAnalyticsCapture((name, properties) =>
        posthog.capture(name, properties),
      );
    })
    .catch(() => {
      // Blocked or offline: the app works without analytics.
    });
}
