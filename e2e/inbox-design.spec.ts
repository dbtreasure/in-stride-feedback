import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  actAs,
  addTag,
  enterEsquire,
  scriptClassifier,
  scriptTagger,
  untilClassified,
} from "./support/app";

// Staff start on the full table. Reading, tagging, voting and grouping
// have independent effects. These checks use scripted local AI providers.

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

    await nav.getByRole("link", { name: "Archived reports" }).click();
    await expect(page).toHaveURL(/inbox[?]archived=1$/);
    await expect(nav.getByRole("link", { name: "Archived reports" })).toHaveAttribute("aria-current", "page");
    await nav.getByRole("link", { name: "Inbox" }).click();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByTestId("triage-card")).toHaveCount(0);
    await expect(page.getByTestId("inbox-report").filter({ hasText: reference })).toBeVisible();
  }
});

test("only opening a report acknowledges it, and tags are independent of read state", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const older = await sendFormReport(page, "fine");
  const newer = await sendFormReport(page, "great");

  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  const rows = page.getByTestId("inbox-report");
  const row = (reference: string) => rows.filter({ hasText: reference });
  const unread = page.getByRole("button", { name: /Unread reports/ });
  const filter = page.getByLabel("Filter", { exact: true });
  const back = page.getByRole("link", { name: "Back to Inbox" });
  const before = Number(await unread.locator("b").innerText());
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await expect(rows.first()).toContainText(newer);
  await unread.click();
  for (const ref of [older, newer]) await expect(row(ref)).toHaveClass(/unread/);
  await row(older).locator(".subject").click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByTestId("triage-card-reference")).toHaveText(older);
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  await addTag(page.getByTestId("tagging"), "Slow");
  await expect(page.getByRole("button", { name: "Remove tag Slow" })).toBeVisible();
  await back.click();
  await expect(filter).toHaveValue("Unread");
  await expect(unread.locator("b")).toHaveText(String(before - 1));
  await expect(row(older)).toHaveCount(0);
  await expect(row(newer)).toHaveCount(1);
  await filter.selectOption("Tag · Slow");
  await row(older).locator(".subject").click();
  await page.getByRole("button", { name: "Mark unread" }).click();
  await expect(page.getByTestId("triage-card-status")).toHaveText("Unread");
  await back.click();
  await expect(filter).toHaveValue("Tag · Slow");
  await expect(row(older)).toHaveClass(/unread/);
  await expect(unread.locator("b")).toHaveText(String(before));
  await page.getByRole("button", { name: /Clear filters/ }).click();
  await expect(filter).toHaveValue("All reports");
  await expect(row(newer)).toBeVisible();
});

test("report detail shows original feedback, editable tags, evidence and staff actions", async ({ page }) => {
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
  await expect(card.getByRole("heading", { level: 1 })).toHaveText(
    "Two of the five files were skipped without a word",
  );
  await expect(card.getByTestId("triage-card-customer")).toHaveText("Maya Chen");
  await expect(card.getByTestId("triage-card-firm")).toHaveText("Northline Legal");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Not good");
  await expect(card.getByTestId("triage-card-comment")).toHaveText(COMMENT);
  await expect(card.getByTestId("triage-card-authorship")).toHaveText("Written by the attorney");
  await expect(card.getByTestId("report-source")).toHaveText("Feedback prompt");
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
  expect(await precedes(section("What happened"), section("Private discussion"))).toBe(true);
  await expect(internal.getByRole("heading", { name: "Staff support" })).toBeVisible();
  await expect(internal.getByRole("heading", { name: "Product decision" })).toBeVisible();
  await expect(tagging.getByRole("heading", { name: "Tags" })).toBeVisible();
  const incomplete = tagging.getByRole("checkbox", { name: "Incomplete work" });
  const slow = tagging.getByRole("checkbox", { name: "Slow" });
  await expect(incomplete).toBeChecked();
  await expect(slow).toBeChecked();
  await expect(tagging.getByRole("button", { name: /^(Approve|Dismiss)/ })).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Confirm tags" })).toBeEnabled();
  await expect(page.getByTestId("tagging-job")).toHaveCount(1);
  await expect(tagging.getByTestId("tagging-job")).toHaveCount(1);
  await expect(tagging.getByTestId("tagging-job")).toBeHidden();
  await expect(page.getByRole("region", { name: "Background work" })).toHaveCount(0);
  await expect(tagging.getByLabel("Add a tag")).toBeVisible();

  // Each reason can be inspected from its chip: by keyboard focus, and it is
  // the checkbox's description for a screen reader.
  await expect(incomplete).toHaveAccessibleDescription(
    "Suggested because The comment says files were skipped.",
  );
  await slow.focus();
  await expect(tagging.getByTestId("tagging-reason")).toHaveText("Slow · From the rating.");
  await incomplete.focus();
  await expect(tagging.getByTestId("tagging-reason")).toHaveText(
    "Incomplete work · The comment says files were skipped.",
  );

  // A tag added by hand is a chip with a compact × named for the tag.
  await addTag(tagging, "Praise");
  const chips = tagging.getByTestId("tagging-tags").getByRole("listitem");
  await expect(chips).toHaveText([/Praise/]);
  const remove = tagging.getByRole("button", { name: "Remove tag Praise", exact: true });
  await expect(remove).toContainText("×");
  await remove.click();
  await expect(chips).toHaveCount(0);

  await slow.uncheck();
  await tagging.getByRole("button", { name: "Confirm tags" }).click();
  await expect(chips).toHaveText([/Incomplete work/]);
  await expect(tagging.getByRole("checkbox")).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Confirm tags" })).toHaveCount(0);
  await expect(tagging.getByRole("button", { name: "Edit labels" })).toHaveCount(0);
  await expect(tagging.getByTestId("tagging-job-state")).toHaveText("");
  await expect(card.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  const chip = chips.first();
  await expect(
    chip.getByRole("button", { name: "Remove tag Incomplete work", exact: true }),
  ).toContainText("×");
  await expect(tagging.getByRole("combobox", { name: "Add a tag" })).toBeVisible();
  await addTag(tagging, "Praise");
  await expect(chips).toHaveText([/Incomplete work/, /Praise/]);
  await tagging.getByRole("button", { name: "Remove tag Praise", exact: true }).click();
  await expect(chips).toHaveText([/Incomplete work/]);

  await expect(card.locator("details").filter({ hasText: "Source and account details" }).getByRole("button", { name: "PostHog Replay session" })).toBeVisible();
  // Context: three short sections from what was recorded.
  await expect(section("What happened").getByTestId("triage-card-what-happened")).toHaveText(
    /^Maya Chen asked Esquire: “.+” Esquire answered with “Evidence matrix” and then asked for feedback\.$/,
  );
  await expect(card.getByTestId("triage-card-trigger-outcome")).toHaveText(
    "Esquire delivered complete work",
  );
  await expect(card.getByTestId("triage-card-who")).toHaveText(
    "Maya Chen · Northline Legal · Trial, no paid revenue",
  );

  // The four branded actions open previews that say they are demos, and call nobody.
  const outside: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith(new URL(page.url()).origin)) outside.push(request.url());
  });
  const previews: [string, string, string, string][] = [
    ["What happened", "PostHog Replay session", "PostHog session · Demo", "No PostHog recording is linked"],
    ["Why we asked", "Logfire View trigger trace", "Logfire event trace · Demo", "Logfire is not connected"],
    ["Who they are", "PostHog User activity", "PostHog user activity · Demo", "No PostHog user profile is linked"],
    ["Who they are", "HubSpot Contact", "HubSpot contact · Demo", "HubSpot is not connected"],
  ];
  for (const [, action, title, says] of previews) {
    const button = card.getByRole("button", { name: action });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.click();
    const preview = card.getByTestId("triage-demo-preview");
    await expect(preview).toContainText(title);
    await expect(preview).toContainText(says);
    await expect(preview).not.toContainText(/Maya|Northline/);
    await preview.getByRole("button", { name: "Close preview" }).click();
    await expect(card.getByTestId("triage-demo-preview")).toHaveCount(0);
  }
  await expect(page).toHaveURL(new RegExp(`/inbox/${reference}$`));
  expect(outside).toEqual([]);

  const excerpt = page.getByTestId("triage-card-excerpt");
  const open = card.getByTestId("triage-card-transcript").locator("summary");
  await expect(excerpt).toBeHidden();
  await open.click();
  await expect(excerpt.getByRole("listitem").first()).toContainText("Attorney");
  await expect(excerpt.getByTestId("triage-card-earned-prompt")).toHaveCount(1);
  await open.press("Enter");
  await expect(excerpt).toBeHidden();
  await expect(open).toBeFocused();
  await expect(card.getByTestId("triage-card-reference")).toHaveText(reference);
  await expect(internal.getByRole("button", { name: "Request urgent review" })).toBeEnabled();
  await expect(internal.getByRole("button", { name: /^Upvote / })).toHaveAttribute("aria-pressed", "false");
  await expect(internal.getByRole("heading", { name: "Private discussion" })).toBeVisible();
  await internal.getByRole("button", { name: "supporters", exact: true }).click();
  await expect(internal.getByText("No staff votes yet")).toBeVisible();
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
  await expect(picker).toBeEnabled();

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

test("the phone Inbox menu, report and private discussion fit without horizontal scrolling", async ({ page }) => {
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
  await expect(page).toHaveURL(/\/inbox$/);
  // Staff screens carry no Feedback button to get in the way of the bar.
  await expect(page.getByRole("button", { name: "Feedback", exact: true })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "In Stride" });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.click();
  await expect(nav.getByRole("link", { name: "Kanban" })).toBeVisible();
  await menu.click();
  const rows = page.getByTestId("inbox-report");
  await expect(rows.first()).toContainText(newest);
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await rows.filter({ hasText: oldest }).locator(".subject").click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(oldest);
  await expect(rows).toHaveCount(0);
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
  await internal.getByLabel("Private note").fill("Readable at phone width.");
  await internal.getByRole("button", { name: "Add note" }).click();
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
  await staff.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}[?]back=`));
  const card = staff.getByTestId("triage-card");
  const tagging = staff.getByTestId("tagging");
  const internal = staff.getByTestId("internal");
  const jobState = tagging.getByTestId("tagging-job-state");
  const tags = tagging.getByTestId("tagging-tags").getByRole("listitem");
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");
  await expect(card.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  await expect(jobState).toHaveAttribute("data-state", "done");
  await expect(card.getByTestId("triage-card-comment")).toHaveText("No comment");
  // Typing a suggested label in the picker approves that suggestion alone.
  await addTag(tagging, "Slow");
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);
  await expect(proposals).toHaveText([/Praise.*From the rating alone\./]);
  await tagging.getByLabel("Add a tag").fill("Lost form");
  const draft = internal.getByLabel("Private note");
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

  // What she decided and what she had not sent are as she left them.
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);
  await expect(draft).toHaveValue("Unsent note about the rating");
  await expect(draft).toBeFocused();
  await expect(tagging.getByLabel("Add a tag")).toHaveValue("Lost form");
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}[?]back=`));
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
  await internal.getByRole("button", { name: "Request urgent review" }).click();
  await expect(internal.getByTestId("internal-escalation")).toBeVisible();

  await page.getByRole("link", { name: "Back to Inbox" }).click();
  const row = page.getByTestId("inbox-report").filter({ hasText: reference });
  const badge = row.locator(".pill.confirmed");
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(badge).toHaveText("Urgent");
    await expect(row).toContainText("Northline Legal");
    const geometry = await row.evaluate((node) => {
      const box = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const flag = node.querySelector(".pill.confirmed")!;
      const style = getComputedStyle(flag);
      return {
        row: box(node),
        flag: box(flag),
        lines: flag.getClientRects().length,
        lineHeight: parseFloat(style.lineHeight),
        border: style.borderTopWidth,
        siblings: [node.querySelector(".subject")!, node.querySelector("small")!].map(box),
      };
    });
    // One line, no leaked box styling, inside the row, clear of the row's text.
    expect(geometry.lines).toBe(1);
    expect(geometry.border).toBe("1px");
    expect(geometry.flag.height).toBeLessThanOrEqual(geometry.lineHeight + 9);
    expect(geometry.flag.x).toBeGreaterThanOrEqual(geometry.row.x);
    expect(geometry.flag.x + geometry.flag.width).toBeLessThanOrEqual(geometry.row.x + geometry.row.width);
    expect(geometry.flag.y).toBeGreaterThanOrEqual(geometry.row.y);
    expect(geometry.flag.y + geometry.flag.height).toBeLessThanOrEqual(geometry.row.y + geometry.row.height);
    for (const sibling of geometry.siblings) expect(overlap(geometry.flag, sibling)).toBe(false);
  }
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
    await expect(row(reference).locator(".subject")).toHaveText(words);
    await expect(row(reference).getByTestId("inbox-report-reference")).toHaveText(reference);
    await row(reference).locator(".subject").click();
    await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
    await expect(title).toHaveText(words);
    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(page.getByTestId("inbox-list")).toBeVisible();
  }
  // No two of them share a title.
  const titles = await Promise.all(expected.map(([reference]) => row(reference).locator(".subject").innerText()));
  expect(new Set(titles).size).toBe(3);
});

test("the phone menu exposes every persona and tag controls have separate touch targets", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page);
  const reference = await sendFormReport(page, "fine", "A report to tag at phone width.");
  await page.setViewportSize({ width: 390, height: 844 });
  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);

  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.click();
  const personas = page.getByRole("combobox", { name: "Demo persona" });
  await expect(personas).toBeVisible();
  await expect(personas.locator("option")).toHaveText(["Attorney", "Triager", "Product owner"]);
  await menu.click();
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

test("light and dark themes keep AI flags distinct from confirmed urgency", async ({ page }) => {
  await enterEsquire(page);
  const script = await page.request.post("/api/test/providers", {
    data: { taggerFallback: { potentialUrgency: true } },
  });
  expect(script.ok()).toBe(true);
  const reference = await sendFormReport(page, "terrible");
  const dismissed = await sendFormReport(page, "fine");
  await actAs(page, "Triager");
  const row = page.getByTestId("inbox-report").filter({ hasText: reference });
  const other = page.getByTestId("inbox-report").filter({ hasText: dismissed });
  await expect.poll(async () => {
    await page.reload();
    return (await row.locator(".pill.flag").count()) + (await other.locator(".pill.flag").count());
  }).toBe(2);

  const palette = async (state: "flag" | "confirmed") => {
    const badge = row.locator(".pill." + state);
    const colors = [];
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const contrast = await badge.evaluate((el) => {
        const style = getComputedStyle(el);
        function luminance(rgb: string) {
          const values = rgb.match(/\d+/g)!.map((v) => {
            const c = Number(v) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!;
        }
        const fg = luminance(style.color);
        const bg = luminance(style.backgroundColor);
        return { ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05), color: style.color };
      });
      expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);
      colors.push(contrast.color);
      await page.screenshot({ path: `e2e/.results/inbox-screens/${state}-${colorScheme}.png` });
    }
    expect(colors[0]).not.toBe(colors[1]);
    return colors;
  };

  await page.getByRole("button", { name: /Potentially urgent/ }).click();
  await expect(row).toHaveClass(/unread/);
  const flagged = await palette("flag");
  await row.locator(".subject").click();
  await page.getByRole("button", { name: "Confirm urgency" }).click();
  await expect(page.getByRole("button", { name: "Clear urgency" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Inbox" }).click();
  await expect(page.getByLabel("Filter", { exact: true })).toHaveValue("AI flagged");
  await expect(row).toHaveCount(0);
  await other.locator(".subject").click();
  await page.getByRole("button", { name: "Dismiss flag" }).click();
  await expect(page.getByRole("button", { name: "Request urgent review" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Inbox" }).click();
  await page.getByLabel("Filter", { exact: true }).selectOption("Urgent");
  await expect(row.locator(".pill.confirmed")).toHaveText("Urgent");
  await expect(other).toHaveCount(0);
  expect(await palette("confirmed")).not.toEqual(flagged);
});

for (const width of [390, 1280]) {
  test(`at ${width}px opening a report replaces the list and returning restores its exact position`, async ({ page }) => {
    await enterEsquire(page);
    const token = crypto.randomUUID().slice(0, 8);
    // Keep the target above the bottom edge so acknowledging it can change
    // its line wrapping without reducing the maximum scroll offset below the saved position.
    for (let i = 0; i < 3; i++) await sendFormReport(page, "fine", `Earlier report ${i} · ${token}`);
    const targetRef = await sendFormReport(page, "fine", `Original report ${token}`);
    for (let i = 0; i < 10; i++) await sendFormReport(page, "fine", `Later report ${i} · ${token}`);
    await page.setViewportSize({ width, height: 650 });
    await actAs(page, "Triager");
    const search = page.getByLabel("Search reports");
    const filter = page.getByLabel("Filter", { exact: true });
    const sort = page.getByLabel("Sort");
    await search.fill(token);
    await filter.selectOption("Standalone");
    await sort.selectOption("Most votes");
    const item = page.getByTestId("inbox-report").filter({ hasText: targetRef });
    const pane = page.locator("main");
    await item.locator(".subject").scrollIntoViewIfNeeded();
    const position = await pane.evaluate((node) => node.scrollTop);
    expect(position).toBeGreaterThan(0);
    await item.locator(".subject").click();
    const title = page.getByTestId("triage-card-title");
    await expect(title).toHaveText(`Original report ${token}`);
    expect(await inWindow(title)).toBe(true);
    expect(await inWindow(page.getByTestId("triage-card-comment"))).toBe(true);
    await expect(page.getByTestId("inbox-list")).toHaveCount(0);
    await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
    const note = page.getByLabel("Private note");
    await note.fill("Still typing");
    await addTag(page.getByTestId("tagging"), "Slow");
    await expect(page.getByRole("button", { name: "Remove tag Slow" })).toBeVisible();
    await expect(note).toHaveValue("Still typing");
    await expect(title).not.toBeFocused();
    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(search).toHaveValue(token);
    await expect(filter).toHaveValue("Standalone");
    await expect(sort).toHaveValue("Most votes");
    await expect.poll(() => pane.evaluate((node) => node.scrollTop)).toBeCloseTo(position, 0);
    await expect(item).not.toHaveClass(/unread/);
  });
}

test("Needs attention stays discoverable above long lists and its filters clear fully", async ({ page }) => {
  await enterEsquire(page);
  for (let i = 0; i < 13; i++) await sendFormReport(page, "fine");
  await page.setViewportSize({ width: 1280, height: 720 });
  await actAs(page, "Triager");
  const pane = page.locator("main");
  const group = page.getByRole("button", { name: /May belong together/ });
  expect(await inWindow(group)).toBe(true);
  expect(await pane.evaluate((node) => node.scrollTop === 0 && node.scrollHeight > node.clientHeight)).toBe(true);
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(group).toBeHidden();
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(group).toBeVisible();
  await page.getByRole("button", { name: /Unread reports/ }).click();
  await page.getByLabel("Search reports").fill("no matching firm xyz");
  await expect(page.getByText("No matching reports")).toBeVisible();
  await page.getByRole("button", { name: /Clear filters/ }).click();
  await expect(page.getByLabel("Search reports")).toHaveValue("");
  const last = page.getByTestId("inbox-report").last();
  await last.scrollIntoViewIfNeeded();
  expect(await inWindow(last)).toBe(true);
});

test("a bookmarked report opens directly while each staff home stays unselected", async ({ page }) => {
  await enterEsquire(page);
  const chosen = await sendFormReport(page, "fine", "Chosen report for direct navigation.");
  const newest = await sendFormReport(page, "great", "Latest feedback for direct navigation.");
  for (const persona of ["Triager", "Product owner"] as const) {
    await actAs(page, persona);
    await page.goto(`/inbox/${chosen}`);
    await expect(page.getByTestId("triage-card-reference")).toHaveText(chosen);
    await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
    await page.getByRole("link", { name: "Kanban" }).click();
    await expect(page).toHaveURL(/\/kanban$/);
    await page.getByRole("link", { name: /Inbox/ }).click();
    await expect(page.getByTestId("inbox-report").first()).toContainText(newest);
    await expect(page.getByTestId("triage-card")).toHaveCount(0);
    await expect(page.getByTestId("inbox-report").first()).toHaveClass(/unread/);
  }
});
