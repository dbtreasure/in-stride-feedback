import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  actAs,
  addTag,
  enterEsquire,
  scriptClassifier,
  scriptTagger,
  untilClassified,
} from "./support/app";

// The staff Inbox as the approved walkthrough lays it out: navigation, the
// list that stays beside the selected report, and the order of the triage
// card. Run against the actual app with the fake classifier and tagging
// model; nothing here is evidence of how a real model behaves.

const COMMENT = "Two of the five files were skipped without a word.";

test.afterEach(async ({ page }) => {
  await scriptTagger(page, { release: true });
});

/**
 * The attorney sends one rating from the feedback form, in a conversation of
 * its own, with a comment when one is given. Returns its reference.
 */
async function sendFormReport(
  page: Page,
  rating: "terrible" | "fine" | "great",
  comment?: string,
): Promise<string> {
  const conversationId = crypto.randomUUID();
  const response = await page.request.post("/api/reports", {
    data: { submissionKey: crypto.randomUUID(), rating, conversationId },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { report: { reference: string } };
  if (comment !== undefined) {
    const commented = await page.request.post("/api/reports/comment", {
      data: { reference: body.report.reference, conversationId, comment, basis: "own" },
    });
    expect(commented.status()).toBe(201);
  }
  return body.report.reference;
}

/** Whether the element's box lies wholly inside the window. */
async function inWindow(target: Locator): Promise<boolean> {
  const box = await target.boundingBox();
  const size = target.page().viewportSize();
  return (
    box !== null &&
    size !== null &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= size.width &&
    box.y + box.height <= size.height
  );
}

/** The attorney is prompted about a task, rates it and comments. Returns the reference. */
async function sendPromptedReport(page: Page): Promise<string> {
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  const prompt = page.getByTestId("feedback-prompt");
  await prompt.getByRole("button", { name: "Not good" }).click();
  await expect(prompt.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await prompt.getByTestId("report-reference").innerText();
  await prompt.getByLabel("What didn't work for you?").fill(COMMENT);
  await prompt.getByRole("button", { name: "Send comment" }).click();
  await expect(prompt.getByText("Thanks, we added your comment.")).toBeVisible();
  return reference;
}

/** True when `first` comes before `second` in the document. */
async function precedes(first: Locator, second: Locator): Promise<boolean> {
  const other = await second.elementHandle();
  return first.evaluate(
    (node, later) =>
      later !== null &&
      Boolean(node.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING),
    other,
  );
}

test("staff move between Inbox and Kanban on every In Stride screen; the attorney is offered neither", async ({
  page,
}) => {
  await enterEsquire(page);
  const nav = page.getByRole("navigation", { name: "In Stride" });
  const reference = await sendFormReport(page, "fine");
  for (const path of ["/", "/inbox", `/inbox/${reference}`, "/kanban"]) {
    await page.goto(path);
    await expect(nav).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Kanban" })).toHaveCount(0);
  }

  for (const persona of ["Triager", "Product owner"] as const) {
    await actAs(page, persona);
    await page.goto("/inbox");
    await expect(nav.getByRole("link", { name: "Inbox" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Kanban" })).not.toHaveAttribute("aria-current");

    // A report's own address is still the Inbox.
    await page.goto(`/inbox/${reference}`);
    await expect(nav.getByRole("link", { name: "Inbox" })).toHaveAttribute("aria-current", "page");

    await nav.getByRole("link", { name: "Kanban" }).click();
    await expect(page).toHaveURL(/\/kanban$/);
    await expect(nav.getByRole("link", { name: "Kanban" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Inbox" })).not.toHaveAttribute("aria-current");
    // The board has the whole workspace: the Inbox list is not beside it.
    await expect(page.getByTestId("inbox-report")).toHaveCount(0);

    // Back in the Inbox, on the report that was open when it was left.
    await nav.getByRole("link", { name: "Inbox" }).click();
    await expect(page).toHaveURL(new RegExp(`/inbox/${reference}$`));
    await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
    await expect(page.getByTestId("inbox-report").first()).toBeVisible();
  }
});

test("the list stays beside the selected report, marks it, and switches between Recent and Needs triage", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const older = await sendFormReport(page, "fine");
  const newer = await sendFormReport(page, "great");

  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  const rows = page.getByTestId("inbox-report");
  const row = (reference: string) => rows.filter({ hasText: reference });
  const card = page.getByTestId("triage-card");
  const current = page.getByTestId("inbox-list").locator('a[aria-current="page"]');

  // The Inbox opens with the newest report selected beside the list.
  await expect(card.getByTestId("triage-card-reference")).toHaveText(newer);
  await expect(current).toHaveCount(1);
  await expect(current).toContainText(newer);
  await expect(row(newer)).toContainText("Needs triage");

  // Choosing another report keeps the list and moves the mark.
  await row(older).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${older}$`));
  await expect(card.getByTestId("triage-card-reference")).toHaveText(older);
  await expect(current).toHaveCount(1);
  await expect(current).toContainText(older);
  await expect(row(newer)).toHaveCount(1);

  // Tagging it by hand makes it triaged, on its row and in the count.
  const waiting = page.getByTestId("inbox-needs-triage-count");
  const before = Number(await waiting.innerText());
  const tagging = page.getByTestId("tagging");
  await addTag(tagging, "Slow");
  await expect(row(older)).toContainText("Triaged");
  await expect(card.getByTestId("triage-card-status")).toHaveText("Triaged");
  await expect(waiting).toHaveText(String(before - 1));

  // Needs triage leaves it out; Recent brings it back. The selection holds.
  const recent = page.getByRole("button", { name: "Recent" });
  const needs = page.getByRole("button", { name: /^Needs triage/ });
  await expect(recent).toHaveAttribute("aria-pressed", "true");
  await needs.click();
  await expect(needs).toHaveAttribute("aria-pressed", "true");
  await expect(row(older)).toHaveCount(0);
  await expect(row(newer)).toHaveCount(1);
  await expect(card.getByTestId("triage-card-reference")).toHaveText(older);

  // The view chosen survives moving to another report.
  await row(newer).getByRole("link").click();
  await expect(card.getByTestId("triage-card-reference")).toHaveText(newer);
  await expect(needs).toHaveAttribute("aria-pressed", "true");
  await expect(row(older)).toHaveCount(0);
  await recent.click();
  await expect(row(older)).toHaveCount(1);
  await expect(row(older).locator("a")).not.toHaveAttribute("aria-current");
});

test("the report leads with title, customer, rating, quote and wording source, then tag review, context, the staff action row and private discussion", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page, {
    steps: [{ tags: [] }],
    fallback: {
      tags: [
        { tagId: "incomplete_work", reason: "The comment says files were skipped." },
        { tagId: "slow", reason: "From the rating." },
      ],
    },
  });
  const reference = await sendPromptedReport(page);

  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);
  const card = page.getByTestId("triage-card");
  const tagging = page.getByTestId("tagging");
  const internal = page.getByTestId("internal");
  const section = (name: string) => card.getByRole("region", { name, exact: true });

  // The lead: a title from her own words, then who, the rating, her words and their source.
  await expect(card.getByRole("heading", { level: 2 })).toHaveText(
    "Two of the five files were skipped without a word",
  );
  await expect(card.getByTestId("triage-card-customer")).toHaveText("Maya Chen");
  await expect(card.getByTestId("triage-card-firm")).toHaveText("Northline Legal");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Not good");
  await expect(card.getByTestId("triage-card-comment")).toHaveText(COMMENT);
  await expect(card.getByTestId("triage-card-authorship")).toHaveText("Written by the attorney");
  await expect(card).toContainText("Esquire · Feedback prompt");
  expect(await precedes(card.getByTestId("triage-card-title"), card.getByTestId("triage-card-comment"))).toBe(true);

  // Tag review comes next, before any context; then the staff row and discussion.
  await expect(tagging.getByTestId("tagging-job-state")).toHaveAttribute("data-state", "done");
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");
  await expect(proposals).toHaveText([
    /Incomplete work.*The comment says files were skipped\./,
    /Slow.*From the rating\./,
  ]);
  expect(await precedes(card.getByTestId("triage-card-authorship"), tagging)).toBe(true);
  expect(await precedes(tagging, section("What happened"))).toBe(true);
  expect(await precedes(section("What happened"), section("Why we asked"))).toBe(true);
  expect(await precedes(section("Why we asked"), section("Who they are"))).toBe(true);
  expect(await precedes(section("Who they are"), internal)).toBe(true);
  expect(
    await precedes(
      internal.getByRole("button", { name: "Upvote", exact: true }),
      internal.getByRole("heading", { name: "Private discussion · 0" }),
    ),
  ).toBe(true);

  // Tag review as the walkthrough has it: ticked chips and one green action.
  // No footer says "Done", and nothing repeats counts or per-row buttons.
  await expect(tagging.getByRole("heading", { name: "Review suggested triage labels" })).toBeVisible();
  const incomplete = tagging.getByRole("checkbox", { name: "Incomplete work" });
  const slow = tagging.getByRole("checkbox", { name: "Slow" });
  await expect(incomplete).toBeChecked();
  await expect(slow).toBeChecked();
  await expect(tagging.getByRole("button", { name: /^(Approve|Dismiss)/ })).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Confirm labels" })).toHaveCSS(
    "background-color",
    "rgb(20, 103, 75)",
  );
  await expect(page.getByTestId("tagging-job")).toHaveCount(1);
  await expect(tagging.getByTestId("tagging-job")).toHaveCount(1);
  await expect(tagging.getByTestId("tagging-job")).toBeHidden();
  await expect(page.getByRole("region", { name: "Background work" })).toHaveCount(0);
  await expect(card.getByText("Done", { exact: true })).toHaveCount(0);
  await expect(card).not.toContainText(/awaiting review|tags? confirmed/i);
  await expect(tagging.getByTestId("tagging-no-tags")).toHaveCount(0);
  await expect(card).not.toContainText("Not tags until you approve them");
  await expect(tagging.getByLabel("Add a tag")).toBeVisible();

  // Each reason can be inspected from its chip: by keyboard focus, and it is
  // the checkbox's description for a screen reader.
  await expect(incomplete).toHaveAccessibleDescription(
    "Suggested because: The comment says files were skipped.",
  );
  await slow.focus();
  await expect(tagging.getByTestId("tagging-reason")).toHaveText("Slow: From the rating.");
  await incomplete.focus();
  await expect(tagging.getByTestId("tagging-reason")).toHaveText(
    "Incomplete work: The comment says files were skipped.",
  );

  // A tag added by hand is a chip with a compact × named for the tag.
  await addTag(tagging, "Praise");
  const chips = tagging.getByTestId("tagging-tags").getByRole("listitem");
  await expect(chips).toHaveText([/Praise/]);
  const remove = tagging.getByRole("button", { name: "Remove tag Praise", exact: true });
  await expect(remove).toHaveText("×");
  expect((await remove.boundingBox())?.width).toBeLessThanOrEqual(44);
  await remove.click();
  await expect(chips).toHaveCount(0);

  // Unticking dismisses on confirm; the ticked one becomes a tag. The panel
  // then reads "Labels confirmed", once, and stays directly editable: each
  // tag a chip with its own ×, the picker right there, no "Edit labels" gate.
  await slow.uncheck();
  await tagging.getByRole("button", { name: "Confirm labels" }).click();
  await expect(tagging.getByRole("heading", { name: "Labels confirmed" })).toBeVisible();
  await expect(chips).toHaveText([/Incomplete work/]);
  await expect(tagging.getByText(/confirmed/i)).toHaveCount(1);
  await expect(tagging.getByRole("checkbox")).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Confirm labels" })).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Edit labels" })).toHaveCount(0);
  await expect(tagging.getByTestId("tagging-job-state")).toHaveText("");
  await expect(card.getByTestId("triage-card-status")).toHaveText("Triaged");
  const chip = chips.first();
  await expect(chip).toHaveCSS("background-color", "rgb(246, 248, 247)");
  await expect(
    chip.getByRole("button", { name: "Remove tag Incomplete work", exact: true }),
  ).toHaveText("×");
  await expect(tagging.getByRole("combobox", { name: "Add a tag" })).toBeVisible();
  await addTag(tagging, "Praise");
  await expect(chips).toHaveText([/Incomplete work/, /Praise/]);
  await tagging.getByRole("button", { name: "Remove tag Praise", exact: true }).click();
  await expect(chips).toHaveText([/Incomplete work/]);
  await expect(tagging.getByRole("heading", { name: "Labels confirmed" })).toBeVisible();

  // Context: three short sections from what was recorded.
  await expect(section("What happened").getByTestId("triage-card-what-happened")).toHaveText(
    /^Maya Chen asked Esquire: “.+” Esquire answered with “Evidence matrix” and then asked for feedback\.$/,
  );
  await expect(section("Why we asked").getByTestId("triage-card-trigger-outcome")).toHaveText(
    "Esquire delivered complete work",
  );
  await expect(section("Who they are").getByTestId("triage-card-who")).toHaveText(
    "Maya Chen · Northline Legal · Account: Trial, no paid revenue",
  );

  // The four branded actions open previews that say they are demos, and call nobody.
  const outside: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith(new URL(page.url()).origin)) outside.push(request.url());
  });
  const previews: [string, string, string, string][] = [
    ["What happened", "PostHog Replay session", "PostHog session · Demo", "PostHog is not connected"],
    ["Why we asked", "Logfire View trigger trace", "Logfire event trace · Demo", "Logfire is not connected"],
    ["Who they are", "PostHog User activity", "PostHog user activity · Demo", "PostHog is not connected"],
    ["Who they are", "HubSpot Contact", "HubSpot contact · Demo", "HubSpot is not connected"],
  ];
  for (const [where, action, title, says] of previews) {
    const button = section(where).getByRole("button", { name: action });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.click();
    const preview = section(where).getByTestId("triage-demo-preview");
    await expect(preview).toContainText(title);
    await expect(preview).toContainText(says);
    await expect(preview).not.toContainText(/Maya|Northline/);
    await preview.getByRole("button", { name: "Close preview" }).click();
    await expect(section(where).getByTestId("triage-demo-preview")).toHaveCount(0);
  }
  await expect(page).toHaveURL(new RegExp(`/inbox/${reference}$`));
  expect(outside).toEqual([]);

  // The conversation is not on the page until asked for; it opens over the
  // report, bounded, and closing it returns to the same place.
  const excerpt = page.getByTestId("triage-card-excerpt");
  const open = section("What happened").getByRole("button", { name: /^Conversation \d+ messages?$/ });
  await expect(card.locator("details")).toHaveCount(0);
  await expect(excerpt).toBeHidden();
  const pane = page.locator(".stride-context main");
  await pane.evaluate((node) => node.scrollTo(0, 120));
  const scrolled = await pane.evaluate((node) => node.scrollTop);
  await open.click();
  const dialog = page.getByRole("dialog", { name: `Conversation for report ${reference}` });
  await expect(dialog).toBeVisible();
  await expect(excerpt.getByRole("listitem").first()).toContainText("Attorney");
  await expect(excerpt.getByTestId("triage-card-earned-prompt")).toHaveCount(1);
  const dialogBox = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(dialogBox && viewport && dialogBox.height <= viewport.height).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect(await pane.evaluate((node) => node.scrollTop)).toBe(scrolled);
  await expect(card.getByTestId("triage-card-reference")).toHaveText(reference);

  // The staff action row: the request is a plain button beside the upvote,
  // and the reason is asked for only once it is pressed.
  const request = internal.getByRole("button", { name: "Request urgent product review" });
  const upvote = internal.getByRole("button", { name: "Upvote", exact: true });
  const [requestBox, upvoteBox] = [await request.boundingBox(), await upvote.boundingBox()];
  expect(requestBox && upvoteBox && Math.abs(requestBox.y - upvoteBox.y) < 4).toBe(true);
  await expect(internal.locator("details, summary")).toHaveCount(0);
  await expect(internal.getByLabel("Why does this need urgent review?")).toHaveCount(0);
  await request.click();
  await expect(internal.getByLabel("Why does this need urgent review?")).toBeFocused();
  await expect(internal.getByRole("button", { name: "Send to product owner" })).toBeDisabled();
  await internal.getByRole("button", { name: "Cancel" }).click();
  await expect(internal.getByLabel("Why does this need urgent review?")).toHaveCount(0);

  // Private discussion follows, and says whose it is.
  await expect(internal.getByRole("heading", { name: "Private discussion · 0" })).toBeVisible();
  await expect(internal).toContainText("Visible to staff only");
  await internal.getByRole("button", { name: /^Show internal voters/ }).click();
  await expect(internal.getByText("Staff support, not customer demand")).toBeVisible();
});

test("the tag picker searches saved tags by typing and never offers to create one that exists", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const reference = await sendFormReport(page, "fine");
  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);
  const tagging = page.getByTestId("tagging");
  const picker = tagging.getByRole("combobox", { name: "Add a tag" });
  const options = tagging.getByRole("option");
  const chips = tagging.getByTestId("tagging-tags").getByRole("listitem");

  // Typing narrows the saved tags, whatever the case; the keyboard applies one.
  await picker.fill("EXPORT");
  await expect(picker).toHaveAttribute("aria-expanded", "true");
  // "Export" is part of a saved tag's name but not itself one, so it may be created.
  await expect(options).toHaveText(["Word export", "Create “EXPORT”"]);
  await picker.fill("o");
  expect(await options.count()).toBeGreaterThan(1);
  await picker.fill("  word   EXPORT ");
  await expect(options).toHaveText(["Word export"]);
  await picker.press("Enter");
  await expect(chips).toHaveText([/Word export/]);
  await expect(picker).toHaveValue("");
  await expect(picker).toBeFocused();

  // A tag already on the report cannot be added or created again.
  await picker.fill("word export");
  await expect(options).toHaveCount(0);
  await expect(tagging.getByText("“Word export” is already on this report")).toBeVisible();

  // Arrow keys move the mark; Escape closes the list without applying.
  await picker.fill("s");
  const first = await options.nth(0).innerText();
  await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
  await picker.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(options.nth(0)).toHaveAttribute("aria-selected", "false");
  await picker.press("Escape");
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await expect(chips).toHaveCount(1);
  expect(first.length).toBeGreaterThan(0);

  // A name no saved tag has is offered as a new tag, once.
  await picker.fill("Billing question");
  await expect(options).toHaveText(["Create “Billing question”"]);
});

test("a triager creates a tag by name, and it is saved for reuse without duplicates", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const first = await sendFormReport(page, "fine");
  const second = await sendFormReport(page, "great");
  const name = `Billing ${crypto.randomUUID().slice(0, 8)}`;
  await actAs(page, "Triager");
  await page.goto(`/inbox/${first}`);
  const tagging = page.getByTestId("tagging");
  const picker = tagging.getByRole("combobox", { name: "Add a tag" });
  const chips = tagging.getByTestId("tagging-tags").getByRole("listitem");

  await picker.fill(`  ${name.toLowerCase()}  `);
  await tagging.getByRole("option", { name: `Create “${name.toLowerCase()}”` }).click();
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText([new RegExp(name, "i")]);
  await expect(
    tagging.getByRole("button", { name: new RegExp(`^Remove tag ${name}$`, "i") }),
  ).toBeVisible();

  // On another report the saved tag is found by typing, and not offered again as new.
  await page.goto(`/inbox/${second}`);
  await picker.fill(name.toUpperCase());
  await expect(tagging.getByRole("option")).toHaveCount(1);
  await expect(tagging.getByRole("option", { name: /^Create/ })).toHaveCount(0);
  await picker.press("Enter");
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText([new RegExp(name, "i")]);

  // The attorney may not create tags.
  await actAs(page, "Attorney");
  const refused = await page.request.post(`/api/inbox/reports/${first}/tags`, {
    data: { label: "From the attorney" },
  });
  expect(refused.status()).toBe(403);
});

test("at 390 wide the Inbox stacks a compact list above the report and nothing is cut off", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const oldest = await sendFormReport(page, "fine");
  await sendFormReport(page, "great");
  const newest = await sendFormReport(page, "terrible");

  // The attorney's Feedback button sits clear of the top bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const feedback = await page.getByRole("button", { name: "Feedback", exact: true }).boundingBox();
  const bar = await page.getByRole("group", { name: "Demo persona" }).boundingBox();
  expect(feedback && bar && feedback.y >= bar.y + bar.height).toBe(true);

  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  // Staff screens carry no Feedback button to get in the way of the bar.
  await expect(page.getByRole("button", { name: "Feedback", exact: true })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "In Stride" });
  await expect(nav.getByRole("link", { name: "Kanban" })).toBeVisible();

  // The list comes first and is compact: two rows until the rest is asked for.
  const rows = page.getByTestId("inbox-report");
  const card = page.getByTestId("triage-card");
  await expect(card.getByTestId("triage-card-reference")).toHaveText(newest);
  const visibleRows = () => rows.filter({ visible: true }).count();
  expect(await visibleRows()).toBe(2);
  const list = await page.getByTestId("inbox-list").boundingBox();
  const title = await card.getByTestId("triage-card-title").boundingBox();
  expect(list && title && list.y + list.height <= title.y).toBe(true);

  await page.getByRole("button", { name: /^Show all \d+ in inbox$/ }).click();
  expect(await visibleRows()).toBeGreaterThanOrEqual(3);
  await rows.filter({ hasText: oldest }).getByRole("link").click();
  await expect(card.getByTestId("triage-card-reference")).toHaveText(oldest);
  await page.getByRole("button", { name: "Show recent reports" }).click();
  // Collapsed again, the selected report's row still shows.
  await expect(rows.filter({ hasText: oldest })).toBeVisible();

  // Nothing runs off the side, and every control of the card can be reached.
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && (box.right > window.innerWidth + 1 || box.left < -1);
      })
      .filter((node) => !node.closest(".visually-hidden"))
      .map((node) => `${node.tagName}.${node.className}`),
  );
  expect(overflow).toEqual([]);
  const tagging = page.getByTestId("tagging");
  await addTag(tagging, "Slow");
  await expect(tagging.getByRole("button", { name: "Remove tag Slow", exact: true })).toBeVisible();
  const internal = page.getByTestId("internal");
  await internal.getByLabel("Add an internal comment").fill("Readable at phone width.");
  await internal.getByRole("button", { name: "Add private comment" }).click();
  await expect(internal.getByTestId("internal-thread").getByRole("listitem")).toHaveCount(1);
});

test("a late comment shows on the already-open report without a reload, and unsent staff work stays", async ({
  page,
  browser,
}) => {
  // The attorney is prompted and rates; she has not commented yet.
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  await scriptTagger(page, {
    steps: [
      {
        tags: [
          { tagId: "slow", reason: "From the rating alone." },
          { tagId: "praise", reason: "From the rating alone." },
        ],
      },
      {
        tags: [
          { tagId: "slow", reason: "Again." },
          { tagId: "incomplete_work", reason: "The comment says files were skipped." },
        ],
      },
    ],
  });
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  const prompt = page.getByTestId("feedback-prompt");
  await prompt.getByRole("button", { name: "Not good" }).click();
  await expect(prompt.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await prompt.getByTestId("report-reference").innerText();

  // A triager, in her own browser, has the rating-only report open.
  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await enterEsquire(staff);
  await actAs(staff, "Triager");
  await staff.getByTestId("inbox-report").filter({ hasText: reference }).getByRole("link").click();
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}$`));
  const card = staff.getByTestId("triage-card");
  const tagging = staff.getByTestId("tagging");
  const internal = staff.getByTestId("internal");
  const jobState = tagging.getByTestId("tagging-job-state");
  const tags = tagging.getByTestId("tagging-tags").getByRole("listitem");
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");
  const row = staff.getByTestId("inbox-report").filter({ hasText: reference });
  const needs = staff.getByRole("button", { name: /^Needs triage/ });

  // She approves one suggestion, leaves the other, and is part-way through
  // three things: the Needs triage view, a tag chosen by hand, and a note.
  await expect(jobState).toHaveAttribute("data-state", "done");
  await expect(card.getByTestId("triage-card-comment")).toHaveText("No comment");
  // Typing a suggested label in the picker approves that suggestion alone.
  await addTag(tagging, "Slow");
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);
  await expect(proposals).toHaveText([/Praise.*From the rating alone\./]);
  await needs.click();
  await tagging.getByLabel("Add a tag").fill("Lost form");
  await internal.getByRole("button", { name: "Request urgent product review" }).click();
  await internal.getByLabel("Why does this need urgent review?").fill("Half a reason");
  const draft = internal.getByLabel("Add an internal comment");
  await draft.fill("Unsent note about the rating");
  await expect(draft).toBeFocused();
  await expect(card.getByTestId("triage-card-updated")).toBeEmpty();
  await staff.evaluate(() => {
    (window as unknown as { neverReloaded: boolean }).neverReloaded = true;
  });

  // Only now does the attorney add her comment, in her own words.
  await prompt.getByLabel("What didn't work for you?").fill(COMMENT);
  await prompt.getByRole("button", { name: "Send comment" }).click();
  await expect(prompt.getByText("Thanks, we added your comment.")).toBeVisible();

  // With no navigation and no reload, the open card catches up and says so.
  await expect(card.getByTestId("triage-card-comment")).toHaveText(COMMENT, { timeout: 20_000 });
  await expect(card.getByTestId("triage-card-authorship")).toHaveText("Written by the attorney");
  await expect(proposals).toHaveText([/Incomplete work.*The comment says files were skipped\./], {
    timeout: 20_000,
  });
  await expect(jobState).toHaveAttribute("data-state", "done");
  await expect(jobState).toHaveText("Suggestions ready");
  await expect(card.getByTestId("triage-card-updated")).toContainText("Updated while open");
  await expect(row).toContainText("Needs triage");

  // What she decided and what she had not sent are as she left them.
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);
  await expect(draft).toHaveValue("Unsent note about the rating");
  await expect(draft).toBeFocused();
  await expect(internal.getByLabel("Why does this need urgent review?")).toHaveValue("Half a reason");
  await expect(tagging.getByLabel("Add a tag")).toHaveValue("Lost form");
  await expect(needs).toHaveAttribute("aria-pressed", "true");
  await expect(row.locator("a")).toHaveAttribute("aria-current", "page");
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}$`));
  expect(
    await staff.evaluate(() => (window as unknown as { neverReloaded?: boolean }).neverReloaded),
  ).toBe(true);

  // The attorney's own browser is told nothing about any of it.
  expect((await page.request.get(`/api/inbox/reports/${reference}/changes`)).status()).toBe(403);

  await staffContext.close();
});

/** Whether two boxes overlap by more than a hair. */
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

test("the urgent cue on an Inbox row is one intact line that overlaps nothing, wide and narrow", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const reference = await sendFormReport(page, "terrible");
  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);
  const internal = page.getByTestId("internal");
  await internal.getByRole("button", { name: "Request urgent product review" }).click();
  await internal.getByLabel("Why does this need urgent review?").fill("The customer may be misled.");
  await internal.getByRole("button", { name: "Send to product owner" }).click();
  await expect(internal.getByTestId("internal-escalation")).toBeVisible();

  const row = page.getByTestId("inbox-report").filter({ hasText: reference });
  const badge = row.getByTestId("inbox-urgent");
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(badge).toHaveText("Urgent review");
    await expect(badge).toHaveAccessibleName("Urgent review requested");
    await expect(row).toContainText("Northline Legal · Needs triage");
    const geometry = await row.evaluate((node) => {
      const box = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const flag = node.querySelector('[data-testid="inbox-urgent"]')!;
      const style = getComputedStyle(flag);
      return {
        row: box(node.querySelector("a")!),
        flag: box(flag),
        lines: flag.getClientRects().length,
        lineHeight: parseFloat(style.lineHeight),
        border: style.borderTopWidth,
        siblings: [node.querySelector(".rtitle")!, node.querySelector("small")!].map(box),
      };
    });
    // One line, no leaked box styling, inside the row, clear of the row's text.
    expect(geometry.lines).toBe(1);
    expect(geometry.border).toBe("0px");
    expect(geometry.flag.height).toBeLessThanOrEqual(geometry.lineHeight + 1);
    expect(geometry.flag.x).toBeGreaterThanOrEqual(geometry.row.x);
    expect(geometry.flag.x + geometry.flag.width).toBeLessThanOrEqual(geometry.row.x + geometry.row.width);
    expect(geometry.flag.y).toBeGreaterThanOrEqual(geometry.row.y);
    expect(geometry.flag.y + geometry.flag.height).toBeLessThanOrEqual(geometry.row.y + geometry.row.height);
    for (const sibling of geometry.siblings) expect(overlap(geometry.flag, sibling)).toBe(false);
  }
});

test("a dark OS still gets the light Inbox, persona switcher included", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const reference = await sendFormReport(page, "fine");
  await actAs(page, "Triager");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByTestId("triage-card")).toBeVisible();

  const WHITE = "rgb(255, 255, 255)";
  const INK = "rgb(32, 41, 37)";
  const frame = page.locator(".stride-context");
  await expect(page.locator("body")).toHaveCSS("background-color", WHITE);
  await expect(frame).toHaveCSS("background-color", WHITE);
  await expect(frame).toHaveCSS("color", INK);
  await expect(page.getByRole("complementary", { name: "Reports" })).toHaveCSS(
    "background-color",
    "rgb(246, 248, 247)",
  );
  await expect(page.locator('[data-testid="inbox-report"] a[aria-current]')).toHaveCSS(
    "background-color",
    "rgb(226, 230, 231)",
  );
  await expect(page.getByTestId("triage-card").locator(".quote")).toHaveCSS(
    "background-color",
    "rgb(246, 248, 247)",
  );
  // Persona buttons: the inactive ones stay dark text on white, the active one green.
  const personas = page.getByRole("group", { name: "Demo persona" });
  const inactive = personas.getByRole("button", { name: /Attorney/ });
  await expect(inactive).toHaveAttribute("aria-pressed", "false");
  await expect(inactive).toHaveCSS("background-color", WHITE);
  await expect(inactive).toHaveCSS("color", INK);
  await expect(personas.getByRole("button", { name: /Triager/ })).toHaveCSS(
    "background-color",
    "rgb(18, 94, 70)",
  );
  // The conversation-less card's fields and buttons are light too.
  await expect(page.getByTestId("internal").getByRole("button", { name: "Upvote", exact: true })).toHaveCSS(
    "background-color",
    WHITE,
  );
  await expect(page.getByTestId("tagging").getByRole("combobox")).toHaveCSS("background-color", WHITE);
});

test("Next report follows the list as it is filtered, and is absent when there is none", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const oldest = await sendFormReport(page, "fine");
  const middle = await sendFormReport(page, "great");
  const newest = await sendFormReport(page, "terrible");
  await actAs(page, "Triager");
  await page.goto(`/inbox/${middle}`);
  const tagging = page.getByTestId("tagging");
  const card = page.getByTestId("triage-card");
  const next = tagging.getByRole("link", { name: "Next report →" });

  // Tag the middle report: confirmed, with the next row of Recent on offer.
  await expect(tagging.getByTestId("tagging-job-state")).toHaveAttribute("data-state", "done");
  await expect(next).toHaveCount(0);
  await addTag(tagging, "Slow");
  await expect(tagging.getByRole("heading", { name: "Labels confirmed" })).toBeVisible();
  await expect(next).toHaveAttribute("href", `/inbox/${oldest}`);
  // The list offers the group review too, by name.
  await expect(page.getByTestId("inbox-groups-link")).toHaveAttribute("href", "/inbox/groups");

  // Under Needs triage the report has left the list: next is that list's first.
  await page.getByRole("button", { name: /^Needs triage/ }).click();
  await expect(next).toHaveAttribute("href", `/inbox/${newest}`);
  await next.click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${newest}$`));
  await expect(card.getByTestId("triage-card-reference")).toHaveText(newest);
  await expect(page.getByRole("button", { name: /^Needs triage/ })).toHaveAttribute("aria-pressed", "true");

  // The last report of the list offers no next one.
  await page.getByRole("button", { name: "Recent" }).click();
  const last = await page.getByTestId("inbox-report").last().locator("a").getAttribute("href");
  await page.goto(last ?? "/inbox");
  await addTag(tagging, "Slow");
  await expect(tagging.getByRole("heading", { name: "Labels confirmed" })).toBeVisible();
  await expect(next).toHaveCount(0);
});

test("reports are titled by the sender's own words, in the list and on the report, with the reference beside", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const long = await sendFormReport(
    page,
    "terrible",
    "Every heading in my Word export came out as plain body text and the outline was empty. Please look.",
  );
  const short = await sendFormReport(page, "fine", "The matrix skipped Amendment No. 2.");
  const silent = await sendFormReport(page, "great");

  await actAs(page, "Triager");
  const rows = page.getByTestId("inbox-report");
  const row = (reference: string) => rows.filter({ hasText: reference });
  const title = page.getByTestId("triage-card-title");
  const expected: [string, string][] = [
    [long, "Every heading in my Word export came out as plain body text…"],
    [short, "The matrix skipped Amendment No. 2"],
    // No words of its own: where it came from and its rating, nothing invented.
    [silent, "Feedback form report · Great"],
  ];
  for (const [reference, words] of expected) {
    await expect(row(reference).locator(".rtitle")).toHaveText(words);
    await expect(row(reference).getByTestId("inbox-report-reference")).toHaveText(reference);
    await row(reference).getByRole("link").click();
    await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
    await expect(title).toHaveText(words);
  }
  // No two of them share a title.
  const titles = await Promise.all(expected.map(([reference]) => row(reference).locator(".rtitle").innerText()));
  expect(new Set(titles).size).toBe(3);
});

for (const [width, height] of [
  [390, 844],
  [1280, 800],
] as const) {
  test(`Next report starts the new report at its title, in view and focused, at ${width}x${height}`, async ({
    page,
  }) => {
    await enterEsquire(page);
    await scriptTagger(page);
    const older = await sendFormReport(page, "fine", "The older report, about a slow export.");
    const newer = await sendFormReport(page, "great", "The newer report, about a missing file.");
    await page.setViewportSize({ width, height });
    await actAs(page, "Triager");
    await page.goto(`/inbox/${newer}`);
    const tagging = page.getByTestId("tagging");
    const title = page.getByTestId("triage-card-title");
    await expect(title).toHaveText("The newer report, about a missing file");
    // Opening a report does not move focus to its title.
    await expect(title).not.toBeFocused();

    await addTag(tagging, "Slow");
    const next = tagging.getByRole("link", { name: "Next report →" });
    await expect(next).toHaveAttribute("href", `/inbox/${older}`);
    // Work down the report first, so the page is scrolled as it is in use.
    await page.getByTestId("internal").getByLabel("Add an internal comment").scrollIntoViewIfNeeded();
    await next.click();

    await expect(page).toHaveURL(new RegExp(`/inbox/${older}$`));
    await expect(title).toHaveText("The older report, about a slow export");
    await expect(title).toBeFocused();
    await expect.poll(() => inWindow(title)).toBe(true);
    // The quote under it shows too, and the way back to the list is still there.
    await expect.poll(() => inWindow(page.getByTestId("triage-card-comment"))).toBe(true);
    await expect(page.getByTestId("inbox-list").locator('a[aria-current="page"]')).toContainText(older);
    if (width >= 1280) {
      await expect.poll(() => inWindow(page.getByTestId("inbox-list").locator('a[aria-current="page"]'))).toBe(true);
    }

    // A change on the open report does not take focus back to the title.
    await page.getByTestId("internal").getByLabel("Add an internal comment").fill("Still typing");
    await addTag(tagging, "Slow");
    await expect(page.getByTestId("internal").getByLabel("Add an internal comment")).toHaveValue("Still typing");
    await expect(title).not.toBeFocused();
  });
}

test("the way to the group review shows without scrolling a long list at 1280x720", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  for (let count = 0; count < 11; count += 1) {
    await sendFormReport(page, "fine", `Report ${count + 1} of a long list.`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await actAs(page, "Triager");
  const sidebar = page.getByRole("complementary", { name: "Reports" });
  const link = page.getByTestId("inbox-groups-link");
  // The list is longer than the sidebar, and has not been scrolled.
  const scroll = await sidebar.evaluate((aside) => ({
    hidden: aside.scrollHeight - aside.clientHeight,
    top: aside.scrollTop,
  }));
  expect(scroll.hidden).toBeGreaterThan(0);
  expect(scroll.top).toBe(0);
  await expect(link).toBeVisible();
  expect(await inWindow(link)).toBe(true);
  // It is what a click at its middle reaches, and no row is hidden behind it for good.
  const reached = await link.evaluate((anchor) => {
    const box = anchor.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && anchor.contains(hit);
  });
  expect(reached).toBe(true);
  await sidebar.evaluate((aside) => aside.scrollTo(0, aside.scrollHeight));
  const last = await page.getByTestId("inbox-report").filter({ visible: true }).last().boundingBox();
  const foot = await link.boundingBox();
  expect(last && foot && last.y + last.height <= foot.y).toBe(true);
  await link.click();
  await expect(page).toHaveURL(/\/inbox\/groups$/);
});

test("at 390 wide the persona switcher is one row and a tag's × is an easy target", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const reference = await sendFormReport(page, "fine", "A report to tag at phone width.");
  await page.setViewportSize({ width: 390, height: 844 });
  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);

  const personas = page.getByRole("group", { name: "Demo persona" }).getByRole("button");
  const tops = await personas.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
  expect(tops).toHaveLength(3);
  expect(new Set(tops.map((top) => Math.round(top))).size).toBe(1);

  const tagging = page.getByTestId("tagging");
  await addTag(tagging, "Slow");
  await addTag(tagging, "Praise");
  const remove = tagging.getByRole("button", { name: /^Remove tag / });
  await expect(remove).toHaveCount(2);
  const boxes = await remove.evaluateAll((buttons) =>
    buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, width: box.width, height: box.height };
    }),
  );
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  // The two targets do not touch each other.
  const [first, second] = boxes;
  if (!first || !second) throw new Error("two tags were expected");
  expect(first.top !== second.top || second.left - first.right >= 8 || first.left - second.right >= 8).toBe(true);
  await remove.first().click();
  await expect(remove).toHaveCount(1);
});

test("coming back to the Inbox returns to the report last open, and a named report still wins", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const chosen = await sendFormReport(page, "fine", "The report the triager is working on.");
  const other = await sendFormReport(page, "great", "Another report, named in a link.");
  const newest = await sendFormReport(page, "terrible", "The newest report in the Inbox.");
  await actAs(page, "Triager");
  const reference = page.getByTestId("triage-card-reference");
  const current = page.getByTestId("inbox-list").locator('a[aria-current="page"]');
  const nav = page.getByRole("navigation", { name: "In Stride" });

  // With nothing remembered, the Inbox opens on the newest report.
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  await expect(reference).toHaveText(newest);

  await page.getByTestId("inbox-report").filter({ hasText: chosen }).getByRole("link").click();
  await expect(reference).toHaveText(chosen);

  // From the board.
  await nav.getByRole("link", { name: "Kanban" }).click();
  await expect(page).toHaveURL(/\/kanban$/);
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${chosen}$`));
  await expect(reference).toHaveText(chosen);
  await expect(current).toContainText(chosen);

  // From the group review.
  await page.getByTestId("inbox-groups-link").click();
  await expect(page).toHaveURL(/\/inbox\/groups$/);
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${chosen}$`));
  await expect(reference).toHaveText(chosen);

  // From Esquire, by way of the persona switcher.
  await actAs(page, "Attorney");
  await expect(page).toHaveURL(/\/$/);
  await actAs(page, "Triager");
  await expect(page).toHaveURL(new RegExp(`/inbox/${chosen}$`));
  await expect(reference).toHaveText(chosen);

  // A report named in the address is the one shown, and becomes the one remembered.
  await page.goto(`/inbox/${other}`);
  await expect(reference).toHaveText(other);
  await expect(page).toHaveURL(new RegExp(`/inbox/${other}$`));
  await page.goto("/kanban");
  await page.goto("/inbox");
  await expect(page).toHaveURL(new RegExp(`/inbox/${other}$`));
  await expect(reference).toHaveText(other);

  // Choosing Inbox while on a report asks for the Inbox itself, newest first,
  // and that is then what coming back returns to.
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  await expect(reference).toHaveText(newest);
  await nav.getByRole("link", { name: "Kanban" }).click();
  await expect(page).toHaveURL(/\/kanban$/);
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  await expect(reference).toHaveText(newest);

  // Each role has its own: the product owner is not taken to the triager's report.
  await page.goto(`/inbox/${chosen}`);
  await expect(reference).toHaveText(chosen);
  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
  await expect(reference).toHaveText(newest);
});

test("choosing the report the Inbox already shows keeps what was typed on it", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const older = await sendFormReport(page, "fine", "An older report.");
  const newest = await sendFormReport(page, "great", "The newest report, shown by default.");
  await actAs(page, "Triager");
  // The Inbox opens the newest report at that report's own address.
  await expect(page).toHaveURL(new RegExp(`/inbox/${newest}$`));
  const reference = page.getByTestId("triage-card-reference");
  await expect(reference).toHaveText(newest);
  const tagField = page.getByTestId("tagging").getByLabel("Add a tag");
  const note = page.getByTestId("internal").getByLabel("Add an internal comment");
  await tagField.fill("half a tag");
  await note.fill("An unsent note.");
  // Mark the report's own element: a report loaded again would be a new one.
  await page.getByTestId("triage-card").evaluate((card) => card.setAttribute("data-same", "yes"));

  await page.getByTestId("inbox-report").filter({ hasText: newest }).getByRole("link").click();
  // Long enough for a navigation to have landed, had one replaced the report.
  await page.waitForTimeout(1_500);
  await expect(page).toHaveURL(new RegExp(`/inbox/${newest}$`));
  await expect(reference).toHaveText(newest);
  await expect(tagField).toHaveValue("half a tag");
  await expect(note).toHaveValue("An unsent note.");
  await expect(page.getByTestId("triage-card")).toHaveAttribute("data-same", "yes");

  // Another row is still a real choice.
  await page.getByTestId("inbox-report").filter({ hasText: older }).getByRole("link").click();
  await expect(reference).toHaveText(older);
  await expect(page).toHaveURL(new RegExp(`/inbox/${older}$`));
});
