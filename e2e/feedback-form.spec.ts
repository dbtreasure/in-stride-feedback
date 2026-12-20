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

  // Reload: the saved state comes back from the server.
  await page.reload();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  await expect(page.getByTestId("report-reference")).toHaveText(reference);
  await expect(page.getByTestId("saved-rating")).toHaveText("Not good");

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
