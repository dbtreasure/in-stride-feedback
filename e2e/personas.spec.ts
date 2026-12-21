import { expect, test, type Page } from "@playwright/test";
import { actAs, enterEsquire } from "./support/app";

const REFUSAL = "In Stride is for triage and product staff.";

/** Sends one rating from the feedback form and returns its reference. */
async function sendRating(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Not good" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  return page.getByTestId("report-reference").innerText();
}

test("each persona lands in its home, and the attorney's report reaches the Inbox under her name and firm", async ({
  page,
}) => {
  // The access code alone makes the visitor the attorney, in Esquire.
  await enterEsquire(page);
  const switcher = page.getByRole("group", { name: "Demo persona" });
  await expect(switcher.getByRole("button", { name: "Attorney" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("navigation", { name: "In Stride" })).toHaveCount(0);
  const reference = await sendRating(page);

  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  const row = page.getByTestId("inbox-report").filter({ hasText: reference });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Northline Legal");
  // Opening the Inbox leaves this report unread until deliberately opened.
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await expect(row).toHaveClass(/unread/);
  await row.locator(".subject").click();
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  const card = page.getByTestId("triage-card");
  await expect(card.getByTestId("triage-card-reference")).toHaveText(reference);
  await expect(card.getByTestId("triage-card-customer")).toHaveText("Maya Chen");
  await expect(card.getByTestId("triage-card-firm")).toHaveText("Northline Legal");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Not good");

  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByRole("heading", { name: "Kanban", level: 1 })).toBeVisible();

  // Staff move between the two In Stride destinations.
  await page.getByRole("navigation", { name: "In Stride" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByTestId("inbox-report").filter({ hasText: reference })).toHaveCount(1);

  // Esquire is not a staff workspace: no chat, and no way to send a report.
  await page.goto("/");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByRole("heading", { name: "Kanban", level: 1 })).toBeVisible();
  await expect(page.getByLabel("Your question")).toHaveCount(0);
  const asStaff = await page.request.post("/api/reports", {
    data: { submissionKey: crypto.randomUUID(), rating: "fine", conversationId: crypto.randomUUID() },
  });
  expect(asStaff.status()).toBe(403);

  await actAs(page, "Attorney");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "What would you like to research?" }),
  ).toBeVisible();
});

test("the attorney is refused In Stride pages and data", async ({ page }) => {
  await enterEsquire(page);
  const reference = await sendRating(page);

  for (const path of ["/inbox", "/inbox?archived=1", "/inbox?groups=1", "/kanban"]) {
    await page.goto(path);
    await expect(page.getByText(REFUSAL)).toBeVisible();
    await expect(page.getByTestId("inbox-report")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Inbox|Kanban/ })).toHaveCount(0);
    // Not even her own report is shown to her here.
    await expect(page.getByText(reference)).toHaveCount(0);
  }

  const data = await page.request.get("/api/inbox/reports");
  expect(data.status()).toBe(403);
  expect(await data.text()).not.toContain(reference);

  for (const action of [
    { type: "read", reference, read: true },
    { type: "archive", references: [reference], archived: true },
    { type: "vote", key: `report:${reference}`, voted: true },
  ]) {
    expect((await page.request.post("/api/staff", { data: action })).status()).toBe(403);
  }

  // The same request is answered once she switches to a staff persona...
  await actAs(page, "Triager");
  const asTriager = await page.request.get("/api/inbox/reports");
  expect(asTriager.status()).toBe(200);
  expect(await asTriager.text()).toContain(reference);

  // ...but a staff cookie that has been edited is no persona at all.
  const cookies = await page.context().cookies();
  const persona = cookies.find((cookie) => cookie.name === "isf_persona");
  expect(persona?.httpOnly).toBe(true);
  expect(persona?.value).toMatch(/^triager\./);
  for (const value of [
    // Promote the triager's cookie to product owner, keeping its signature.
    (persona?.value ?? "").replace(/^triager/, "product_owner"),
    "product_owner",
    `${persona?.value}0`,
  ]) {
    await page.context().addCookies([{ ...persona!, value }]);
    expect((await page.request.get("/api/inbox/reports")).status()).toBe(403);
    await page.goto("/inbox");
    await expect(page.getByText(REFUSAL)).toBeVisible();
    await expect(page.getByTestId("inbox-report")).toHaveCount(0);
  }
});

test("without the access code there is no switcher, no persona and no In Stride", async ({
  page,
  request,
}) => {
  expect((await request.get("/api/inbox/reports")).status()).toBe(401);
  const choose = await request.post("/api/persona", {
    form: { persona: "product_owner" },
    maxRedirects: 0,
  });
  expect(choose.status()).toBe(401);
  expect(choose.headers()["set-cookie"]).toBeUndefined();

  for (const path of ["/inbox", "/inbox?archived=1", "/inbox?groups=1", "/kanban"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Access code")).toBeVisible();
    await expect(page.getByRole("group", { name: "Demo persona" })).toHaveCount(0);
  }
});
