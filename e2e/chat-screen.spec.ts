import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  currentConversationId,
  enterEsquire,
  queryDatabase,
  scriptClassifier,
  untilClassified,
} from "./support/app";

// The Esquire chat's rendered screen: the approved walkthrough's light
// palette whatever the operating system prefers, and nothing wider than a
// 390 px screen. Each state is also saved under e2e/.results/screen, to be
// set beside the walkthrough's matching state.

const SHOTS = "e2e/.results/screen";

// The walkthrough's colours, as the browser reports them.
const BASE = "rgb(255, 255, 255)";
const TEXT = "rgb(32, 42, 38)";
const QUIET = "rgb(244, 246, 245)";
const ACT = "rgb(18, 94, 70)";
const TINT = "rgb(234, 244, 238)";
const STROKE = "rgb(220, 227, 222)";

// The walkthrough's own measurements, read from its rendered attorney screen:
// the height of its header line, and at 390 x 844 how far down the screen its
// conversation starts (under its role tabs, caption and header).
const MOCK_HEADER_HEIGHT = { 1280: 64, 390: 91 } as const;
const MOCK_CONVERSATION_TOP_AT_390 = 240;
const TOLERANCE = 4;

const colours = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      text: style.color,
      border: style.borderTopColor,
    };
  });

/** Nothing on the page, and nothing in the conversation, scrolls sideways. */
async function expectNoSidewaysOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  expect(
    await page.getByLabel("Messages").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  // The sheet clips at its edge, so a control cut off there would not make
  // anything scroll: every button must lie inside the screen itself.
  const cutOff = await page.evaluate(() =>
    [...document.querySelectorAll("button, textarea, table, th, td")]
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.width > 0 && (box.left < 0 || box.right > window.innerWidth))
      .length,
  );
  expect(cutOff).toBe(0);
}

for (const scheme of ["light", "dark"] as const) {
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    test(`the chat keeps the walkthrough's light palette and fits at ${width} px, OS ${scheme}`, async ({
      browser,
    }) => {
      test.setTimeout(120_000);
      mkdirSync(SHOTS, { recursive: true });
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: scheme,
      });
      const page = await context.newPage();
      const state = async (name: string) => {
        await expect(page.getByText("The assistant is writing a reply.")).toHaveCount(0);
        if (width === 390) await expectNoSidewaysOverflow(page);
        // The sheet scrolls inside itself; the page never grows past the screen.
        expect(
          await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight),
        ).toBe(true);
        await page.screenshot({
          path: `${SHOTS}/actual-${name}-${width}-${scheme}.png`,
          fullPage: true,
        });
      };
      const card = page.getByTestId("feedback-prompt");
      const play = (name: string) =>
        untilClassified(page, () => page.getByRole("button", { name }).click());

      await enterEsquire(page);
      expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(
        scheme === "dark",
      );

      // The page and the sheet: white, with the walkthrough's ink and rule.
      expect(await colours(page, "body")).toMatchObject({ background: BASE, text: TEXT });
      expect(await colours(page, ".esquire")).toMatchObject({ background: BASE, border: STROKE });
      expect(await colours(page, ".compose textarea")).toMatchObject({
        background: BASE,
        text: TEXT,
        border: STROKE,
      });
      expect(await colours(page, ".compose .button-primary")).toMatchObject({
        background: ACT,
        text: BASE,
      });
      await state("welcome");

      // The header keeps the walkthrough's proportions: one title line, the
      // two scenario controls side by side, and no taller than the original.
      const header = await page.locator(".chatline").boundingBox();
      const starters = page.getByRole("list", { name: "Rehearsal scenarios" }).getByRole("button");
      await expect(starters).toHaveText([
        /^All five reviewed/,
        /^Two files missed/,
      ]);
      const [first, second] = await Promise.all([
        starters.nth(0).boundingBox(),
        starters.nth(1).boundingBox(),
      ]);
      const title = await page.locator(".chatline-title").boundingBox();
      if (!header || !first || !second || !title) throw new Error("Expected a rendered header.");
      expect(header.height).toBeLessThanOrEqual(MOCK_HEADER_HEIGHT[width] + TOLERANCE);
      expect(second.y).toBe(first.y);
      expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
      expect(title.height).toBeLessThan(30);
      if (width === 390) {
        // With the persona bar above it, the conversation still starts no
        // lower than the walkthrough's does.
        const conversation = await page.getByLabel("Messages").boundingBox();
        expect(conversation?.y).toBeLessThanOrEqual(MOCK_CONVERSATION_TOP_AT_390 + TOLERANCE);
      }

      // The missed-files path, turn by turn.
      await scriptClassifier(page, [
        { outcome: "incomplete_work", title: "Evidence matrix" },
        { outcome: "correction_begun", task: "latest" },
        { outcome: "complete_work", task: "latest" },
      ]);
      await play("Scenario: review that misses two files");
      await expect(page.getByRole("button", { name: "Continue scenario" })).toBeVisible();
      // The attorney's bubble is the quiet grey; Esquire's reply has none.
      expect(await colours(page, ".message-user .bubble")).toMatchObject({
        background: QUIET,
        text: TEXT,
      });
      expect(await colours(page, ".message-assistant .bubble")).toMatchObject({
        background: "rgba(0, 0, 0, 0)",
        text: TEXT,
      });
      await expect(page.locator(".message-assistant .author").first()).toHaveText("Esquire");
      // The scenario being played is the marked one.
      expect(
        await colours(page, '.scenarios button[aria-pressed="true"]'),
      ).toMatchObject({ background: ACT, text: BASE });
      // The reply is a real table that restates the stored text: three
      // files' worth of evidence, and not a word about the two it skipped.
      const matrix = page.getByRole("table", { name: "Evidence matrix" });
      await expect(matrix).toHaveCount(1);
      await expect(matrix.getByRole("columnheader")).toHaveText([
        "Allegation",
        "Supporting",
        "Contrary",
      ]);
      await expect(matrix.getByRole("rowheader")).toHaveCount(3);
      await expect(matrix.getByRole("rowheader").first()).toContainText(
        "Northline delivered the March consignment late.",
      );
      await expect(matrix).toContainText("The delivery log has no signed discrepancy note.");
      await expect(matrix).not.toContainText(/Amendment No\. 2|inspection report/);
      const stored = await queryDatabase<{ content: string }>(
        "select content from messages where conversation_id = $1 and role = 'assistant'",
        [await currentConversationId(page)],
      );
      expect(stored).toHaveLength(1);
      for (const cell of await matrix.locator("td").allInnerTexts()) {
        expect(stored[0]?.content).toContain(cell);
      }
      await matrix.scrollIntoViewIfNeeded();
      await state("missed-turn1");

      await play("Continue scenario");
      await expect(card).toHaveCount(1);
      expect(await colours(page, '[data-testid="feedback-prompt"]')).toMatchObject({
        background: TINT,
        text: TEXT,
      });
      await state("missed-prompt");

      await play("Continue scenario");
      await expect(page.getByText("Corrected. Evidence matrix")).toBeVisible();
      await expect(page.getByRole("button", { name: "Rate the earlier result" })).toBeVisible();
      await state("missed-turn3-reminder");
      // The corrected matrix covers all five files.
      await expect(matrix).toHaveCount(2);
      await expect(matrix.last()).toContainText("Amendment No. 2 moves the delivery date");
      await expect(matrix.last()).toContainText("The inspection report records 9°C in bay 4");
      await page.getByText("Corrected. Evidence matrix").scrollIntoViewIfNeeded();
      await state("missed-turn3-matrix");
      // Back at the end of the conversation, the way to the prompt returns.
      await page.getByLabel("Messages").evaluate((el) => el.scrollTo(0, el.scrollHeight));

      await page.getByRole("button", { name: "Rate the earlier result" }).click();
      await card.getByRole("button", { name: "Not good" }).click();
      await expect(card.getByText("Thanks, your rating is saved.")).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await state("missed-rated");

      await card.getByRole("button", { name: "Send comment" }).click();
      await expect(card.getByText("Thanks, we added your comment.")).toBeVisible();
      await state("missed-commented");

      // The complete path, with a first save that fails.
      await page.getByRole("button", { name: "New conversation" }).click();
      await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
      await play("Scenario: complete five-file review");
      await expect(card).toHaveCount(1);
      await page.getByText("Files reviewed: 5 of 5").scrollIntoViewIfNeeded();
      await state("complete-matrix");
      await card.scrollIntoViewIfNeeded();
      await state("complete-prompt");

      await page.route("**/api/reports", (route) => route.abort("failed"));
      await card.getByRole("button", { name: "Great" }).click();
      await expect(card.getByText("Not saved.")).toBeVisible();
      expect(await colours(page, '[data-testid="feedback-prompt"]')).toMatchObject({
        background: TINT,
      });
      await card.scrollIntoViewIfNeeded();
      await state("complete-save-failed");

      await page.unroute("**/api/reports");
      await card.getByRole("button", { name: "Try again" }).click();
      await expect(card.getByText("Thanks, your rating is saved.")).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await state("complete-rated");

      // The feedback form, opened over the chat.
      await page.getByRole("button", { name: "Feedback", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "How is Esquire working for you?" }),
      ).toBeVisible();
      expect(await colours(page, ".feedback-panel")).toMatchObject({
        background: BASE,
        text: TEXT,
      });
      await state("form-open");

      await context.close();
    });
  }
}
