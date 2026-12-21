import { expect, test, type Page } from "@playwright/test";
import { actAs, enterEsquire, scriptClassifier, scriptTagger, untilClassified } from "./support/app";

// Every screen is a frame that fills the window and scrolls inside itself.
// The document must never be taller than the window: when it was, scrolling
// past the end of a report moved the whole app, navigation included, out of
// view and left a blank page, which a reload then restored blank.

const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
] as const;

test.afterEach(async ({ page }) => {
  await scriptTagger(page, { release: true });
});

/** The attorney is prompted, rates and comments, so the report is a long one. */
async function sendPromptedReport(page: Page): Promise<string> {
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  const prompt = page.getByTestId("feedback-prompt");
  await prompt.getByRole("button", { name: "Not good" }).click();
  await expect(prompt.getByText("Thanks, your rating is saved.")).toBeVisible();
  await prompt.getByLabel("What didn't work for you?").fill("Two of the five files were skipped.");
  await prompt.getByRole("button", { name: "Send comment" }).click();
  await expect(prompt.getByText("Thanks, we added your comment.")).toBeVisible();
  return prompt.getByTestId("report-reference").innerText();
}

/** The document's height beyond the window, and how far the document is scrolled. */
async function documentOverflow(page: Page): Promise<{ beyond: number; scrolled: number }> {
  return page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return { beyond: root.scrollHeight - window.innerHeight, scrolled: window.scrollY };
  });
}

/** Scrolls as far as a reader can, by wheel and by keyboard, over the middle of the window. */
async function scrollPastTheEnd(page: Page): Promise<void> {
  const size = page.viewportSize();
  if (!size) throw new Error("no viewport");
  await page.mouse.move(size.width / 2, size.height / 2);
  for (let turn = 0; turn < 10; turn += 1) {
    await page.mouse.wheel(0, size.height);
  }
  await page.keyboard.press("End");
  await page.keyboard.press("PageDown");
  await page.keyboard.press("PageDown");
}

async function expectTheAppStaysPut(page: Page, screen: string): Promise<void> {
  expect(await documentOverflow(page), `${screen}: before scrolling`).toEqual({ beyond: 0, scrolled: 0 });
  await scrollPastTheEnd(page);
  expect(await documentOverflow(page), `${screen}: after scrolling past the end`).toEqual({
    beyond: 0,
    scrolled: 0,
  });
  // The staff navigation collapses into the menu on a phone. Esquire keeps its own top bar.
  const landmark = screen === "Esquire"
    ? page.getByRole("group", { name: "Demo persona" })
    : page.getByRole("navigation", { name: "In Stride" }).or(page.getByRole("button", { name: "Menu", exact: true }));
  await expect(landmark, `${screen}: navigation stays in view`).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const size of SIZES) {
  test(`no screen can be scrolled out of the window at ${size.width}x${size.height}, before or after a reload`, async ({
    page,
  }) => {
    await enterEsquire(page);
    await scriptTagger(page);
    const reference = await sendPromptedReport(page);
    // A second standalone report lets us exercise the real grouping dialog.
    const saved = await page.request.post("/api/reports", {
      data: { submissionKey: crypto.randomUUID(), conversationId: crypto.randomUUID(), rating: "fine" },
    });
    expect(saved.ok()).toBeTruthy();
    const second = (await saved.json()).report.reference as string;
    await page.setViewportSize(size);

    // Esquire, with a conversation long enough to scroll.
    await expectTheAppStaysPut(page, "Esquire");

    // The Inbox report, read through to the receipt and beyond.
    await actAs(page, "Triager");
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByTestId("triage-card")).toHaveCount(0);
    const row = (ref: string) => page.getByTestId("inbox-report").filter({ hasText: ref });
    await row(reference).locator(".subject").click();
    await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
    await page.getByText(/^Conversation ·/).click();
    await expect(page.getByTestId("triage-card-excerpt")).toBeVisible();
    await expectTheAppStaysPut(page, "Inbox report");
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    if (await menu.isVisible()) await menu.click();
    const nav = page.getByRole("navigation", { name: "In Stride" });
    await expect(nav.getByRole("link", { name: "Kanban" })).toBeInViewport();

    // A reload keeps the app in view too.
    await page.reload();
    await expect(page.getByTestId("triage-card")).toBeVisible();
    await expectTheAppStaysPut(page, "Inbox report after a reload");

    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expectTheAppStaysPut(page, "Inbox table");
    for (const ref of [reference, second]) await row(ref).getByRole("checkbox").check();
    await page.getByRole("button", { name: "Group reports" }).click();
    const dialog = page.getByRole("dialog", { name: "Review grouping" });
    await dialog.locator("button.expand").first().click();
    await expect(dialog.locator(".evidence:visible")).toHaveCount(1);
    await expectTheAppStaysPut(page, "Group review");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await page.goto("/kanban");
    await expect(page.getByTestId("kanban")).toBeVisible();
    await expectTheAppStaysPut(page, "Kanban");

    await actAs(page, "Product owner");
    await page.goto("/kanban");
    await expect(page.getByTestId("kanban")).toBeVisible();
    await expectTheAppStaysPut(page, "Kanban as the product owner");
  });
}
