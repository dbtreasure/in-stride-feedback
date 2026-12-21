import { expect, test } from "@playwright/test";
import { enterEsquire, queryDatabase } from "./support/app";

const REFERENCE = /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/;

test("the access gate keeps reports closed to anyone without the code", async ({
  request,
}) => {
  const conversationId = crypto.randomUUID();
  const write = await request.post("/api/reports", {
    data: { submissionKey: crypto.randomUUID(), rating: "fine", conversationId },
  });
  expect(write.status()).toBe(401);
  const read = await request.get(`/api/reports?conversationId=${conversationId}`);
  expect(read.status()).toBe(401);
  expect(
    await queryDatabase("select 1 from reports where conversation_id = $1", [
      conversationId,
    ]),
  ).toHaveLength(0);
});

test("one rating from the feedback form is one report across retry and reload", async ({
  page,
}) => {
  await enterEsquire(page);

  // A draft in the chat must survive giving feedback.
  const draft = "Half-written question about the Harlow lease";
  await page.getByLabel("Your question").fill(draft);

  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  const submitted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/reports") &&
      response.request().method() === "POST",
  );
  // A double click is the commonest accidental repeat.
  await page.getByRole("button", { name: "Not good" }).dblclick();
  const response = await submitted;
  const submission = response.request().postDataJSON() as {
    submissionKey: string;
    rating: string;
    conversationId: string;
  };

  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await page.getByTestId("report-reference").innerText();
  expect(reference).toMatch(REFERENCE);
  await expect(page.getByTestId("saved-rating")).toHaveText("Not good");
  await expect(page.getByLabel("Your question")).toHaveValue(draft);

  // Reload: the form stays closed, however long the attorney waits. Nothing
  // opens by itself and nothing is announced about the earlier rating.
  const lookedUp = page.waitForResponse(
    (found) =>
      found.url().includes("/api/reports?conversationId=") &&
      found.request().method() === "GET",
  );
  await page.reload();
  expect((await (await lookedUp).json()) as unknown).toEqual({
    report: { reference, rating: "not_good" },
  });
  const toggle = page.getByRole("button", { name: "Feedback", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // Give a late render every chance to open the form before looking.
  await page.waitForTimeout(500);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("heading", { name: "How is Esquire working for you?" }),
  ).toBeHidden();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeHidden();
  await expect(page.getByTestId("report-reference")).toBeHidden();
  // No status or alert a screen reader could hear speaks of the rating.
  const heard = await page
    .locator('[role="status"], [role="alert"], [aria-live]')
    .evaluateAll((regions) =>
      regions
        .filter((region) => region.checkVisibility())
        .map((region) => region.textContent ?? "")
        .join(" "),
    );
  expect(heard).not.toMatch(/thanks|rating|rated|saved|ESQ-/i);
  await expect(page.getByLabel("Your question")).not.toBeFocused();

  // Asking for the form shows what was saved.
  await toggle.click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  await expect(page.getByTestId("report-reference")).toHaveText(reference);
  await expect(page.getByTestId("saved-rating")).toHaveText("Not good");
  // Saved before this page loaded: it may already have its comment.
  await expect(page.getByRole("button", { name: "Send comment" })).toHaveCount(0);
  // And closing it again is the attorney's to do.
  await toggle.click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeHidden();

  // Resubmit the very same submission, as a retry after a lost response would,
  // once unchanged and once carrying a different rating.
  for (const rating of [submission.rating, "great"]) {
    const repeat = await page.request.post("/api/reports", {
      data: { ...submission, rating },
    });
    expect(repeat.status()).toBe(200);
    expect(await repeat.json()).toEqual({
      report: { reference, rating: "not_good" },
    });
  }

  const rows = await queryDatabase<{
    reference: string;
    rating: string;
    source: string;
    comment: string | null;
  }>(
    "select reference, rating, source, comment from reports where conversation_id = $1",
    [submission.conversationId],
  );
  expect(rows).toEqual([
    { reference, rating: "not_good", source: "form", comment: null },
  ]);
});

test("a rating that failed to save can be retried after a reload, and is still one report", async ({
  page,
}) => {
  await enterEsquire(page);
  const toggle = page.getByRole("button", { name: "Feedback", exact: true });
  await toggle.click();

  // The first attempt never reaches the server.
  const keys: string[] = [];
  await page.route("**/api/reports", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push((route.request().postDataJSON() as { submissionKey: string }).submissionKey);
    await route.abort("failed");
  });
  await page.getByRole("button", { name: "Fine" }).click();
  await expect(page.getByText("Not saved.")).toBeVisible();
  await page.unroute("**/api/reports");

  // Nothing was saved, so after a reload nothing opens and nothing is shown.
  await page.reload();
  await expect(page.getByLabel("Your question")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // The retry repeats the same submission, and makes the one report.
  await toggle.click();
  const posted = page.waitForRequest(
    (request) => request.url().endsWith("/api/reports") && request.method() === "POST",
  );
  await page.getByRole("button", { name: "Fine" }).click();
  const retry = (await posted).postDataJSON() as { submissionKey: string; conversationId: string };
  expect(keys).toEqual([retry.submissionKey]);
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();

  await page.reload();
  await page.waitForTimeout(500);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(
    await queryDatabase("select 1 from reports where conversation_id = $1", [
      retry.conversationId,
    ]),
  ).toHaveLength(1);
});

test("sending other feedback makes a second, separate report", async ({ page }) => {
  await enterEsquire(page);
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Great" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  const first = await page.getByTestId("report-reference").innerText();

  // "Send other feedback" is a separate submission, so a separate report.
  await page.getByRole("button", { name: "Send other feedback" }).click();
  await page.getByRole("button", { name: "Fine" }).click();
  await expect(page.getByTestId("saved-rating")).toHaveText("Fine");
  const second = await page.getByTestId("report-reference").innerText();
  expect(second).toMatch(REFERENCE);
  expect(second).not.toBe(first);
});

for (const outcome of ["saves", "fails"] as const) {
  test(`a rating that ${outcome} after a new conversation began does not show in the new conversation`, async ({
    page,
  }) => {
    await enterEsquire(page);

    // "New conversation" appears once the conversation has a message. With no
    // assistant configured the reply is an error notice, which is enough.
    await page.getByLabel("Your question").fill("A question to start with");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "New conversation" })).toBeVisible();

    // Hold the rating's response back until we say so. When it "saves" the
    // write has already reached the database; when it "fails" it never does.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let settled!: () => void;
    const responded = new Promise<void>((resolve) => (settled = resolve));
    await page.route("**/api/reports", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (outcome === "saves") {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      } else {
        await held;
        await route.abort("failed");
      }
      settled();
    });

    await page.getByRole("button", { name: "Feedback", exact: true }).click();
    const posted = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/reports") && request.method() === "POST",
    );
    await page.getByRole("button", { name: "Terrible" }).click();
    const oldConversation = (
      (await posted).postDataJSON() as { conversationId: string }
    ).conversationId;
    await expect(page.getByText("Saving your rating…")).toBeVisible();

    // Start a new conversation while the old rating is still in flight, and
    // let the new conversation's own lookup come back empty.
    const lookup = page.waitForResponse(
      (response) =>
        response.url().includes("/api/reports?conversationId=") &&
        !response.url().includes(oldConversation),
    );
    await page.getByRole("button", { name: "New conversation" }).click();
    const newConversation = new URL((await lookup).url()).searchParams.get(
      "conversationId",
    );
    expect(newConversation).not.toBe(oldConversation);

    release();
    await responded;

    // The new conversation's form is untouched by the old outcome.
    const toggle = page.getByRole("button", { name: "Feedback", exact: true });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(page.getByRole("button", { name: "Terrible" })).toBeEnabled();
    await expect(page.getByText("Thanks, your rating is saved.")).toHaveCount(0);
    await expect(page.getByTestId("report-reference")).toHaveCount(0);
    await expect(page.getByText("Not saved.")).toHaveCount(0);
    await expect(page.getByText("Saving your rating…")).toHaveCount(0);

    const count = async (conversationId: string | null) =>
      (
        await queryDatabase("select 1 from reports where conversation_id = $1", [
          conversationId,
        ])
      ).length;
    expect(await count(newConversation)).toBe(0);
    expect(await count(oldConversation)).toBe(outcome === "saves" ? 1 : 0);
  });
}
