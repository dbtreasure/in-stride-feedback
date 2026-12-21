import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { actAs, enterEsquire } from "./support/app";
import { E2E_ACCESS_CODE, E2E_BASE_URL } from "./support/env.mjs";

// Only the test server's fixed, non-secret code is used here, and wrong codes
// derived from it. Reserved characters and a non-ASCII letter are covered by
// the wrong code: the test server's own code has none.
const WRONG_CODE = `${E2E_ACCESS_CODE} wrong#&+%=é`;
const RESEARCH = "What would you like to research?";
const NOT_CORRECT = "That access code is not correct.";

/** The access form's error. The page also has the framework's route announcer. */
const formError = (page: Page) => page.locator("form").getByRole("alert");

const bookmark = (code: string, path = "/", rest = "") =>
  `${path}#${rest}demoCode=${encodeURIComponent(code)}`;

/** Every way a code could show up in text: as typed and as encoded in a URL. */
function spellings(code: string): string[] {
  return [...new Set([code, encodeURIComponent(code), encodeURI(code), "demoCode", "democode"])];
}

/** Records everything the browser sends and prints while a check runs. */
function watch(context: BrowserContext, page: Page) {
  const requests: Request[] = [];
  const consoleLines: string[] = [];
  context.on("request", (request) => requests.push(request));
  page.on("console", (message) => consoleLines.push(message.text()));
  page.on("pageerror", (error) => consoleLines.push(String(error)));

  return {
    accessPosts: () =>
      requests.filter(
        (request) =>
          request.method() === "POST" && new URL(request.url()).pathname === "/api/access",
      ),
    /** No request line, Referer header or console line ever carried the code. */
    async expectNeverLeaked(code: string) {
      expect(requests.length).toBeGreaterThan(0);
      for (const request of requests) {
        const referer = (await request.allHeaders().catch(() => request.headers())).referer ?? "";
        for (const spelling of spellings(code)) {
          expect(request.url()).not.toContain(spelling);
          expect(referer).not.toContain(spelling);
        }
      }
      for (const line of consoleLines) {
        for (const spelling of spellings(code)) expect(line).not.toContain(spelling);
      }
    },
  };
}

/** The page, its form fields, browser storage and cookies hold no trace of the code. */
async function expectNotKept(page: Page, code: string) {
  const kept = await page.evaluate(async () => ({
    html: document.documentElement.outerHTML,
    values: [...document.querySelectorAll("input, textarea")].map(
      (field) => (field as HTMLInputElement).value,
    ),
    local: JSON.stringify({ ...window.localStorage }),
    session: JSON.stringify({ ...window.sessionStorage }),
    cookie: document.cookie,
    databases: (await window.indexedDB.databases()).length,
    href: window.location.href,
  }));
  const cookies = JSON.stringify(await page.context().cookies());
  for (const spelling of spellings(code)) {
    for (const text of [kept.html, kept.local, kept.session, kept.cookie, kept.href, cookies]) {
      expect(text).not.toContain(spelling);
    }
    for (const value of kept.values) expect(value).not.toContain(spelling);
  }
  expect(kept.databases).toBe(0);
}

/** Refresh, back and forward: the code never returns and nothing is submitted. */
async function expectHistoryIsClean(page: Page, code: string, url: string) {
  const urls: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) urls.push(frame.url());
  });
  await page.reload();
  expect(page.url()).toBe(url);
  await page.goBack();
  urls.push(page.url());
  await page.goForward();
  expect(page.url()).toBe(url);
  for (const seen of urls) {
    for (const spelling of spellings(code)) expect(seen).not.toContain(spelling);
  }
}

test("a demo bookmark signs the visitor in as the attorney with one request, and the code is gone from the address", async ({
  page,
  context,
}) => {
  const seen = watch(context, page);
  await page.goto(bookmark(E2E_ACCESS_CODE));

  await expect(page.getByRole("heading", { name: RESEARCH })).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Demo persona" }).getByRole("button", { name: "Attorney" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(page.url()).toBe(`${E2E_BASE_URL}/`);
  expect(seen.accessPosts()).toHaveLength(1);
  await expectNotKept(page, E2E_ACCESS_CODE);

  await expectHistoryIsClean(page, E2E_ACCESS_CODE, `${E2E_BASE_URL}/`);
  await expect(page.getByRole("heading", { name: RESEARCH })).toBeVisible();
  expect(seen.accessPosts()).toHaveLength(1);
  await seen.expectNeverLeaked(E2E_ACCESS_CODE);
});

test("the code is out of the address as soon as the app's first script has run, by replacing the history entry", async ({
  page,
}) => {
  // Watches the address from before any of the page's scripts: at every
  // history change and when the page has finished loading.
  await page.addInitScript(() => {
    const store = window as unknown as { __addresses: string[]; __pushed: number };
    store.__addresses = [];
    store.__pushed = 0;
    const note = () => store.__addresses.push(window.location.href);
    window.addEventListener("load", note);
    const replace = window.history.replaceState.bind(window.history);
    window.history.replaceState = (...args) => {
      replace(...args);
      note();
    };
    const push = window.history.pushState.bind(window.history);
    window.history.pushState = (...args) => {
      store.__pushed += 1;
      push(...args);
    };
  });
  // The gate answers slowly, so the visitor is still on the form.
  await page.route("**/api/access", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
  });
  await page.goto(bookmark(WRONG_CODE, "/", "notes&"), { waitUntil: "load" });

  const { addresses, pushed } = await page.evaluate(() => {
    const store = window as unknown as { __addresses: string[]; __pushed: number };
    return { addresses: store.__addresses, pushed: store.__pushed };
  });
  expect(addresses.length).toBeGreaterThanOrEqual(2);
  // Other fragment content survives; the code is gone at every observation.
  for (const address of addresses) expect(address).toBe(`${E2E_BASE_URL}/#notes`);
  // No entry was added: the one that held the code was replaced.
  expect(pushed).toBe(0);
});

test("a wrong code with reserved characters falls back to the form without echoing it", async ({
  page,
  context,
}) => {
  const seen = watch(context, page);
  await page.goto(bookmark(WRONG_CODE));

  // The gate's delay still applies; meanwhile the form can be used.
  const field = page.getByLabel("Access code");
  await expect(page.getByRole("button", { name: "Checking…" })).toBeVisible();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue("");
  expect(page.url()).toBe(`${E2E_BASE_URL}/`);

  await expect(formError(page)).toHaveText(NOT_CORRECT);
  await expect(field).toHaveValue("");
  await expect(page.getByRole("heading", { name: RESEARCH })).toHaveCount(0);

  // One request, carrying exactly the decoded code, in its body only.
  expect(seen.accessPosts()).toHaveLength(1);
  expect(seen.accessPosts().map((request) => request.postDataJSON())).toEqual([{ code: WRONG_CODE }]);
  await expectNotKept(page, WRONG_CODE);

  await expectHistoryIsClean(page, WRONG_CODE, `${E2E_BASE_URL}/`);
  await expect(field).toBeVisible();
  await expect(formError(page)).toHaveCount(0);
  expect(seen.accessPosts()).toHaveLength(1);
  await seen.expectNeverLeaked(WRONG_CODE);

  // The manual form is still the way in.
  await field.fill(E2E_ACCESS_CODE);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: RESEARCH })).toBeVisible();
});

for (const [name, fragment] of [
  ["an empty", "#demoCode="],
  ["a malformed", "#demoCode=%E0%A4%A"],
] as const) {
  test(`${name} code shows the form with the usual error and submits nothing`, async ({
    page,
    context,
  }) => {
    const seen = watch(context, page);
    await page.goto(`/${fragment}`);

    await expect(formError(page)).toHaveText(NOT_CORRECT);
    await expect(page.getByLabel("Access code")).toHaveValue("");
    expect(page.url()).toBe(`${E2E_BASE_URL}/`);
    await expectNotKept(page, "%E0%A4%A");

    await expectHistoryIsClean(page, "%E0%A4%A", `${E2E_BASE_URL}/`);
    await expect(page.getByLabel("Access code")).toBeVisible();
    expect(seen.accessPosts()).toHaveLength(0);
    await seen.expectNeverLeaked("%E0%A4%A");
  });
}

test("a visitor who is already in keeps their persona: the code is stripped and nothing is submitted", async ({
  page,
  context,
}) => {
  await enterEsquire(page);
  await actAs(page, "Triager");
  const persona = async () =>
    (await context.cookies()).find((cookie) => cookie.name === "isf_persona")?.value;
  const before = await persona();
  expect(before).toMatch(/^triager\./);

  const visit = await context.newPage();
  const seen = watch(context, visit);
  for (const [path, landed] of [
    // With a report to show, the Inbox goes on to that report's own address;
    // either way the query and the rest of the fragment are kept.
    ["/inbox?view=recent", "/inbox(/ESQ-[0-9A-Z]{8})?\\?view=recent#keep"],
    ["/", "/#keep"],
  ]) {
    await visit.goto(bookmark(E2E_ACCESS_CODE, path, "keep&"));
    await expect(
      visit.getByRole("group", { name: "Demo persona" }).getByRole("button", { name: "Triager" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => visit.url()).toMatch(new RegExp(`^${E2E_BASE_URL}${landed}$`));
    await expectNotKept(visit, E2E_ACCESS_CODE);
  }
  await visit.reload();
  await expect(visit.getByText("Esquire is the attorney’s workspace.")).toBeVisible();

  expect(seen.accessPosts()).toHaveLength(0);
  expect(await persona()).toBe(before);
  await seen.expectNeverLeaked(E2E_ACCESS_CODE);
});

test("a bookmark opened on the page already showing the form signs in once", async ({
  page,
  context,
}) => {
  const seen = watch(context, page);
  await page.goto("/");
  await expect(page.getByLabel("Access code")).toBeVisible();

  // Same document: only the fragment changes, so there is no page load.
  await page.goto(bookmark(E2E_ACCESS_CODE));
  await expect(page.getByRole("heading", { name: RESEARCH })).toBeVisible();
  expect(page.url()).toBe(`${E2E_BASE_URL}/`);
  expect(seen.accessPosts()).toHaveLength(1);

  await expectHistoryIsClean(page, E2E_ACCESS_CODE, `${E2E_BASE_URL}/`);
  expect(seen.accessPosts()).toHaveLength(1);
  await seen.expectNeverLeaked(E2E_ACCESS_CODE);
});

test("when the gate cannot answer, the bookmark leaves the form with the unavailable message", async ({
  page,
  context,
}) => {
  // What a locked gate answers; see lib/access/bookmark-handler.test.ts.
  await page.route("**/api/access", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "access_locked", message: "locked" } }),
    }),
  );
  const seen = watch(context, page);
  await page.goto(bookmark(E2E_ACCESS_CODE));

  await expect(formError(page)).toHaveText(
    "The demo is not available right now. Please try again later.",
  );
  expect(page.url()).toBe(`${E2E_BASE_URL}/`);
  expect(seen.accessPosts()).toHaveLength(1);
  await expectNotKept(page, E2E_ACCESS_CODE);
  await seen.expectNeverLeaked(E2E_ACCESS_CODE);
});
