import { expect, test } from "@playwright/test";
import { actAs, enterEsquire, queryDatabase } from "./support/app";

test("a triager can open the report’s linked recording from Source and account details", async ({
  page,
  baseURL,
}) => {
  // Never visit PostHog, even if analytics is accidentally enabled in the test build.
  const externalRequests: string[] = [];
  await page.route((url) => url.origin !== baseURL, (route) => {
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });

  await enterEsquire(page);
  const recordingId = crypto.randomUUID();
  const submissionKey = crypto.randomUUID();
  try {
    const response = await page.request.post("/api/reports", {
      data: {
        submissionKey,
        conversationId: crypto.randomUUID(),
        rating: "fine",
        recordingId,
      },
    });
    expect(response.status()).toBe(201);
    const { report } = await response.json();

    await actAs(page, "Triager");
    await page.goto(`/inbox/${report.reference}`);
    const details = page.getByTestId("triage-card").locator("details").filter({
      hasText: "Source and account details",
    });
    const replay = details.getByRole("link", { name: "PostHog Replay session" });
    await expect(replay).toBeVisible();
    await expect(replay).toHaveAttribute("href", `https://us.posthog.com/project/phc_e2e/replay/${recordingId}`);
    await expect(replay).toHaveAttribute("target", "_blank");
    await expect(replay).toHaveAttribute("rel", "noopener noreferrer");
    await expect(details.getByRole("button", { name: "PostHog Replay session" })).toHaveCount(0);
    expect(externalRequests).toEqual([]);
  } finally {
    await queryDatabase("delete from reports where submission_key = $1", [submissionKey]);
  }
});
