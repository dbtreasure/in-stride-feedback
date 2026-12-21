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
async function sendPromptedReport(page: Page): Promise<void> {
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
  // The persona switcher at the top of every screen is still where it was.
  const bar = await page.getByRole("group", { name: "Demo persona" }).boundingBox();
  expect(bar && bar.y >= 0, `${screen}: the top bar is still in view`).toBe(true);
}

for (const size of SIZES) {
  test(`no screen can be scrolled out of the window at ${size.width}x${size.height}, before or after a reload`, async ({
    page,
  }) => {
    await enterEsquire(page);
    await scriptTagger(page);
    await sendPromptedReport(page);
    await page.setViewportSize(size);

    // Esquire, with a conversation long enough to scroll.
    await expectTheAppStaysPut(page, "Esquire");

    // The Inbox report, read through to the receipt and beyond.
    await actAs(page, "Triager");
    await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
    await expect(page.getByTestId("triage-card")).toBeVisible();
    await expectTheAppStaysPut(page, "Inbox report");
    const nav = page.getByRole("navigation", { name: "In Stride" });
    await expect(nav.getByRole("link", { name: "Kanban" })).toBeInViewport();

    // A reload keeps the app in view too.
    await page.reload();
    await expect(page.getByTestId("triage-card")).toBeVisible();
    await expectTheAppStaysPut(page, "Inbox report after a reload");

    await page.goto("/inbox/groups");
    await expect(nav).toBeVisible();
    await expectTheAppStaysPut(page, "Group review");

    await page.goto("/kanban");
    await expect(page.getByTestId("kanban")).toBeVisible();
    await expectTheAppStaysPut(page, "Kanban");

    await actAs(page, "Product owner");
    await page.goto("/kanban");
    await expect(page.getByTestId("kanban")).toBeVisible();
    await expectTheAppStaysPut(page, "Kanban as the product owner");
  });
}
