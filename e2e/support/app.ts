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

/** Switches demo persona with the top bar, the way a visitor does. */
export async function actAs(
  page: Page,
  persona: "Attorney" | "Triager" | "Product owner",
): Promise<void> {
  await page
    .getByRole("group", { name: "Demo persona" })
    .getByRole("button", { name: persona })
    .click();
  await expect(
    page.getByRole("group", { name: "Demo persona" }).getByRole("button", { name: persona }),
  ).toHaveAttribute("aria-pressed", "true");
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
