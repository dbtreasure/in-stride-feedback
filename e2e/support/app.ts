import { expect, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { E2E_ACCESS_CODE, e2eDatabaseUrl } from "./env.mjs";

/** Opens Esquire and passes the demo access gate the way a visitor does. */
export async function enterEsquire(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Access code").fill(E2E_ACCESS_CODE);
  await page.getByRole("button", { name: /continue|enter|unlock/i }).click();
  await expect(
    page.getByRole("heading", { name: "What would you like to research?" }),
  ).toBeVisible();
}

/** Staff create a group in one decision, with all of its original reports. */
export async function groupReports(page: Page, title: string, references: string[]): Promise<void> {
  const response = await page.request.post("/api/staff", {
    data: { type: "group", title, references },
  });
  expect(response.status()).toBe(204);
}

/** Runs one query against the browser-check database. */
export async function queryDatabase<Row extends pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** A scripted answer for the fake classifier; see lib/ai/fake-classifier.ts. */
export interface ClassifierStep {
  outcome: "none" | "incomplete_work" | "complete_work" | "correction_begun" | "complaint";
  task?: "new" | "latest";
  title?: string;
  fail?: boolean;
}

/** Scripts what the fake classifier answers for the next Esquire turns. */
export async function scriptClassifier(page: Page, steps: ClassifierStep[]): Promise<void> {
  const response = await page.request.post("/api/test/providers", {
    data: { classifier: steps },
  });
  expect(response.status()).toBe(200);
}

export async function currentConversationId(page: Page): Promise<string> {
  const id = await page.evaluate(() =>
    window.sessionStorage.getItem("esquire:conversation"),
  );
  expect(id).toBeTruthy();
  return id as string;
}

/**
 * Does something that makes Esquire reply, and waits until the server has
 * answered whether that reply earned a feedback prompt.
 */
export async function untilClassified(page: Page, action: () => Promise<void>): Promise<void> {
  const classified = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/prompts") &&
      response.request().method() === "POST",
  );
  await action();
  await classified;
}

/** The attorney uses the top bar. Staff use the sidebar's persona menu. */
export async function actAs(
  page: Page,
  persona: "Attorney" | "Triager" | "Product owner",
): Promise<void> {
  const sidebar = page.getByLabel("Demo persona", { exact: true }).and(page.locator("select"));
  const topBar = page.getByRole("group", { name: "Demo persona" });
  const id = { Attorney: "attorney", Triager: "triager", "Product owner": "product_owner" }[persona];
  if (await sidebar.count()) {
    if (!(await sidebar.isVisible())) await page.getByRole("button", { name: "Menu", exact: true }).click();
    await sidebar.selectOption(id);
  } else {
    await topBar.getByRole("button", { name: persona }).click();
  }
  if (persona === "Attorney") {
    await expect(topBar.getByRole("button", { name: persona })).toHaveAttribute("aria-pressed", "true");
  } else {
    await expect(sidebar).toHaveValue(id);
  }
}

/** A scripted answer for the fake tagging model; see lib/ai/fake-tagger.ts. */
export interface TaggerStep {
  tags?: { tagId: string; reason?: string }[];
  fail?: boolean;
  hold?: boolean;
}

/**
 * Scripts the fake tagging model: `steps` answer the next calls in order and
 * `fallback` answers every call after them. `release` first lets go of any
 * call being held. With no arguments the fake is back to proposing nothing.
 */
export async function scriptTagger(
  page: Page,
  script: { steps?: TaggerStep[]; fallback?: TaggerStep; release?: boolean } = {},
): Promise<void> {
  const response = await page.request.post("/api/test/providers", {
    data: {
      tagger: script.steps ?? [],
      taggerFallback: script.fallback ?? {},
      ...(script.release ? { releaseTagger: true } : {}),
    },
  });
  expect(response.status()).toBe(200);
}

/**
 * Adds a saved tag by hand with the tag picker of a triage card's tagging
 * section: type its name, then choose it from the matches.
 */
export async function addTag(tagging: Locator, label: string): Promise<void> {
  await tagging.getByLabel("Add a tag").fill(label);
  await tagging.getByRole("option", { name: label, exact: true }).click();
}

/** A scripted answer for the fake grouping model; see lib/ai/fake-grouper.ts. */
export interface GrouperStep {
  /** The group's title: the existing group with it, else a new one. Left out, stand alone. */
  group?: string;
  reason?: string;
  duplicateOf?: string;
  duplicateOfSameFirm?: boolean;
  fail?: boolean;
  hold?: boolean;
}

/**
 * Scripts the fake grouping model: `steps` answer the next calls in order;
 * after them a call is answered by the first of `rules` its report's comment
 * matches, else by `fallback`. `release` first lets go of any call being
 * held. With no arguments every report is proposed to stand alone.
 */
export async function scriptGrouper(
  page: Page,
  script: {
    steps?: GrouperStep[];
    rules?: { commentIncludes: string[]; step: GrouperStep }[];
    fallback?: GrouperStep;
    release?: boolean;
  } = {},
): Promise<void> {
  const response = await page.request.post("/api/test/providers", {
    data: {
      grouper: script.steps ?? [],
      grouperRules: script.rules ?? [],
      grouperFallback: script.fallback ?? {},
      ...(script.release ? { releaseGrouper: true } : {}),
    },
  });
  expect(response.status()).toBe(200);
}

/** A scripted answer for the fake Linear's next creation; see lib/linear/fake-linear.ts. */
export interface LinearStep {
  fail?: boolean;
  timeoutAfterSuccess?: boolean;
}

/** An issue the fake Linear holds, with exactly what it was sent. */
export interface FakeLinearIssue {
  id: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  priority: number;
  stateName: string;
  stateType: string;
  received: { id: string; title: string; description: string; priority: number; status: string };
}

/**
 * Scripts the fake Linear: `steps` answer the next creations in order, after
 * which every creation succeeds. `reset` first empties it; `unavailable`
 * makes every call fail, lookups included; `state` moves an issue to a status
 * of that type, as work in Linear would. No call is made to Linear.
 */
export async function scriptLinear(
  page: Page,
  script: {
    steps?: LinearStep[];
    reset?: boolean;
    unavailable?: boolean;
    state?: { issue: string; state: "backlog" | "unstarted" | "started" | "completed" | "canceled" };
  } = {},
): Promise<void> {
  const response = await page.request.post("/api/test/providers", {
    data: {
      ...(script.reset ? { resetLinear: true } : {}),
      ...(script.steps ? { linear: script.steps } : {}),
      ...(script.unavailable === undefined ? {} : { linearUnavailable: script.unavailable }),
      ...(script.state ? { linearState: script.state } : {}),
      linearIssues: true,
    },
  });
  expect(response.status()).toBe(200);
}

/** What the fake Linear holds, every payload it was sent (refused ones included), and every call made to it by name. */
export async function fakeLinearState(
  page: Page,
): Promise<{ issues: FakeLinearIssue[]; received: FakeLinearIssue["received"][]; calls: string[] }> {
  const response = await page.request.post("/api/test/providers", { data: { linearIssues: true } });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    linearIssues: FakeLinearIssue[];
    linearReceived: FakeLinearIssue["received"][];
    linearCalls: string[];
  };
  return { issues: body.linearIssues, received: body.linearReceived, calls: body.linearCalls };
}
