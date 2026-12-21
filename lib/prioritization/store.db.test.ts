// Previewing and applying prioritization profiles against the real local
// Postgres, on a board built like the seeded one: nine reports of lost
// headings from eight firms, two of a blocked download from the two large
// firms, and one report of skipped files from the trial firm. Removes only the
// reports and groups it made.
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { feedbackGroups, reports, workItemPlacements, workItemRankings } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { WORD_REPORTS } from "@/lib/demo/word-reports.mjs";
import { placeReport } from "@/lib/groups/store";
import { discardDraftPlacements, listWorkItems, placeWorkItem, setDeliveryLane } from "@/lib/kanban/store";
import type { WorkItem } from "@/lib/kanban/view";
import { saveRating } from "@/lib/reports/store";
import { addInternalUpvote, escalate } from "@/lib/triage/internal";
import { pendingChanges, previewProfile, type Profile } from "./profiles";
import { saveChanges } from "./store";

let handle: DbHandle;
const made: string[] = [];
const marker = ` [${randomUUID().slice(0, 8)}]`;
const attorneys = demoAttorneys({});
const TRIAGER = "triager";
const OWNER = "product_owner";

let headings: string;
let blocked: string;
let skipped: string;
let skippedReference: string;
let skippedId: string;

async function report(attorneyId: string): Promise<{ id: string; reference: string }> {
  const { report: saved } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId,
  });
  made.push(saved.id);
  return saved;
}

/** A feedback group a triager made by hand from one report per attorney; its work item key. */
async function group(title: string, attorneyIds: readonly string[]): Promise<string> {
  let groupId: string | null = null;
  for (const attorneyId of attorneyIds) {
    const member = await report(attorneyId);
    const placement =
      groupId === null
        ? ({ kind: "new_group", title: title + marker } as const)
        : ({ kind: "group", groupId } as const);
    expect(
      await placeReport(handle.db, { reference: member.reference, placement, personaId: TRIAGER }),
    ).toEqual({ status: "ok" });
    if (groupId === null) {
      const [row] = await handle.db
        .select({ id: feedbackGroups.id })
        .from(feedbackGroups)
        .where(like(feedbackGroups.title, title + marker));
      groupId = row?.id as string;
    }
  }
  return `group:${groupId}`;
}

const board = (viewer: "product_owner" | "triager" = OWNER) => listWorkItems(handle.db, viewer);
const find = (items: readonly WorkItem[], key: string) => items.find((item) => item.key === key) as WorkItem;

/** Applies a profile to the board as the owner sees it, the way Review changes does. */
async function apply(profile: Profile | null) {
  const items = await board();
  const expected = profile === null ? [] : previewProfile(items, profile).map(({ key, lane }) => ({ item: key, lane }));
  return saveChanges(handle.db, { profile, expected, personaId: OWNER });
}

async function stored() {
  return {
    placements: await handle.db.select().from(workItemPlacements),
    rankings: await handle.db.select().from(workItemRankings),
  };
}

beforeAll(async () => {
  handle = connect(process.env.DATABASE_URL);
  // A profile orders the whole board, so these tests need it to themselves.
  expect(await board()).toEqual([]);
  // The seeded attorneys behind the seeded Word reports: Bell & Reed twice among the headings.
  headings = await group("Word loses heading styles", WORD_REPORTS.slice(0, 9).map((item) => item.attorneyId));
  blocked = await group("Word export never produces a file", WORD_REPORTS.slice(9).map((item) => item.attorneyId));
  const alone = await report(attorneys[0]?.id as string);
  await placeReport(handle.db, { reference: alone.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });
  skipped = `report:${alone.reference}`;
  skippedReference = alone.reference;
  skippedId = alone.id;
});

beforeEach(async () => {
  await handle.db.delete(workItemRankings);
  await handle.db.delete(workItemPlacements);
});

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `%${marker}`));
  await handle.close();
});

describe("prioritization profiles on the board (real Postgres)", () => {
  it("has the seeded figures: 8 firms and $4,000, 2 firms and $30,000, 1 trial firm and $0", async () => {
    const items = await board();
    expect(find(items, headings).counts).toEqual({ reports: 9, firms: 8, monthlyRecurringRevenueCents: 400_000 });
    expect(find(items, blocked).counts).toEqual({ reports: 2, firms: 2, monthlyRecurringRevenueCents: 3_000_000 });
    expect(find(items, skipped).counts).toEqual({ reports: 1, firms: 1, monthlyRecurringRevenueCents: 0 });
  });

  it("a preview saves nothing: Reach puts lost headings first, Revenue blocked downloads, and the board is as it was", async () => {
    const before = await board();
    expect(previewProfile(before, "reach").map((proposal) => [proposal.key, proposal.lane])).toEqual([
      [headings, "to_do"],
      [blocked, "backlog"],
      [skipped, "backlog"],
    ]);
    expect(previewProfile(before, "revenue").map((proposal) => [proposal.key, proposal.lane])).toEqual([
      [blocked, "to_do"],
      [headings, "backlog"],
      [skipped, "backlog"],
    ]);
    expect(await stored()).toEqual({ placements: [], rankings: [] });
    expect(await board()).toEqual(before);
    expect(await board(TRIAGER)).toEqual(before);
  });

  it("applying a preview saves its placements and order for every staff member", async () => {
    expect(await apply("reach")).toEqual({ status: "ok", saved: 3 });
    for (const viewer of [OWNER, TRIAGER] as const) {
      const items = await board(viewer);
      expect(find(items, headings)).toMatchObject({ lane: "to_do", savedLane: "to_do", draft: false, ranking: { profile: "reach", position: 1 } });
      expect(find(items, blocked)).toMatchObject({ lane: "backlog", draft: false, ranking: { profile: "reach", position: 2 } });
      expect(find(items, skipped)).toMatchObject({ lane: "backlog", draft: false, ranking: { profile: "reach", position: 3 } });
    }
    // Nothing is left to save, and saving again changes nothing.
    expect(pendingChanges(await board(), previewProfile(await board(), "reach"))).toEqual([]);
    expect(await apply("reach")).toEqual({ status: "ok", saved: 0 });

    // Another profile may place the same items again.
    expect(await apply("revenue")).toEqual({ status: "ok", saved: 2 });
    const items = await board(TRIAGER);
    expect(find(items, blocked)).toMatchObject({ lane: "to_do", ranking: { profile: "revenue", position: 1 } });
    expect(find(items, headings)).toMatchObject({ lane: "backlog", ranking: { profile: "revenue", position: 2 } });
    expect(find(items, skipped)).toMatchObject({ lane: "backlog", ranking: { profile: "revenue", position: 3 } });
  });

  it("a move by hand survives switching profiles, before and after saving", async () => {
    // The owner moves the skipped-files investigation to To do by hand.
    expect(await placeWorkItem(handle.db, { key: skipped, lane: "to_do", personaId: OWNER })).toEqual({ status: "ok" });
    for (const profile of ["reach", "revenue", "reach"] as const) {
      const items = await board();
      expect(previewProfile(items, profile).map((proposal) => proposal.key)).not.toContain(skipped);
      expect(find(items, skipped)).toMatchObject({ lane: "to_do", draft: false, ranking: null });
    }

    // Applying Revenue changes only the other two.
    expect(await apply("revenue")).toEqual({ status: "ok", saved: 2 });
    let items = await board(TRIAGER);
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", draft: false, ranking: null });
    expect(find(items, blocked)).toMatchObject({ lane: "to_do", ranking: { profile: "revenue", position: 1 } });
    expect(find(items, headings)).toMatchObject({ lane: "backlog", ranking: { profile: "revenue", position: 2 } });

    // Reach then reorders the other two and leaves it alone.
    expect(await apply("reach")).toEqual({ status: "ok", saved: 2 });
    items = await board(TRIAGER);
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", ranking: null });
    expect(find(items, headings)).toMatchObject({ lane: "to_do", ranking: { profile: "reach", position: 1 } });
    expect(find(items, blocked)).toMatchObject({ lane: "backlog", ranking: { profile: "reach", position: 2 } });
  });

  it("an item a profile placed becomes the owner's own once moved by hand", async () => {
    await apply("reach");
    expect(await placeWorkItem(handle.db, { key: blocked, lane: "not_now", personaId: OWNER })).toEqual({ status: "ok" });
    const items = await board();
    expect(find(items, blocked)).toMatchObject({ lane: "not_now", ranking: null });
    expect(previewProfile(items, "revenue").map((proposal) => proposal.key)).toEqual([headings, skipped]);
  });

  it("an item whose lane follows delivery status never moves", async () => {
    await placeWorkItem(handle.db, { key: headings, lane: "backlog", personaId: OWNER });
    expect(await setDeliveryLane(handle.db, { key: headings, lane: "in_progress" })).toEqual({ status: "ok" });
    expect(await apply("reach")).toEqual({ status: "ok", saved: 2 });
    const items = await board(TRIAGER);
    expect(find(items, headings)).toMatchObject({ lane: "in_progress", locked: true, ranking: null });
    expect(find(items, blocked)).toMatchObject({ lane: "to_do", ranking: { profile: "reach", position: 1 } });
  });

  it("still accepts legacy manual-only confirmation requests", async () => {
    await handle.db.insert(workItemPlacements).values({ reportId: skippedId, draftLane: "to_do", placedBy: OWNER });
    expect(await apply(null)).toEqual({ status: "ok", saved: 1 });
    const items = await board(TRIAGER);
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", draft: false });
    expect(find(items, headings)).toMatchObject({ lane: "needs_decision", ranking: null });
    expect((await stored()).rankings).toEqual([]);
  });

  it("saves nothing when the board is no longer the one that was reviewed", async () => {
    const reviewed = previewProfile(await board(), "reach").map(({ key, lane }) => ({ item: key, lane }));
    // Meanwhile the first-ranked item is held by hand, so the preview would now differ.
    await placeWorkItem(handle.db, { key: headings, lane: "not_now", personaId: OWNER });
    const before = await stored();
    expect(await saveChanges(handle.db, { profile: "reach", expected: reviewed, personaId: OWNER })).toEqual({
      status: "stale",
    });
    expect(await stored()).toEqual(before);
  });

  it("is not swayed by internal upvotes or escalation", async () => {
    await addInternalUpvote(handle.db, { reference: skippedReference, personaId: TRIAGER });
    await addInternalUpvote(handle.db, { reference: skippedReference, personaId: OWNER });
    await escalate(handle.db, { reference: skippedReference, personaId: TRIAGER, reason: "A deadline is at risk." });
    const items = await board();
    expect(find(items, skipped)).toMatchObject({ internalUpvotes: 2, urgent: true });
    expect(previewProfile(items, "reach").map((proposal) => proposal.key)).toEqual([headings, blocked, skipped]);
    expect(previewProfile(items, "revenue").map((proposal) => proposal.key)).toEqual([blocked, headings, skipped]);
  });

  it("discarding a legacy draft still restores its previous ranking and lane", async () => {
    await apply("reach");
    const before = await stored();
    const saved = await board(TRIAGER);

    // Reproduce a manual placement from an older version.
    await handle.db.update(workItemPlacements).set({ draftLane: "to_do" }).where(eq(workItemPlacements.reportId, skippedId));
    // The ranking row is still there; the owner sees a hand draft that previews leave alone.
    expect((await stored()).rankings).toEqual(before.rankings);
    let items = await board();
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", draft: true, savedLane: "backlog" });
    expect(previewProfile(items, "revenue").map((proposal) => proposal.key)).toEqual([blocked, headings]);
    // Both staff members can review the draft.
    expect(find(await board(TRIAGER), skipped)).toMatchObject({lane:"to_do",draft:true,savedLane:"backlog"});

    expect(await discardDraftPlacements(handle.db)).toBe(1);
    expect((await stored()).rankings).toEqual(before.rankings);
    items = await board();
    expect(find(items, skipped)).toMatchObject({
      lane: "backlog",
      savedLane: "backlog",
      draft: false,
      ranking: { profile: "reach", position: 3 },
    });
    expect(find(items, headings)).toMatchObject({ lane: "to_do", ranking: { profile: "reach", position: 1 } });
    expect(await board(TRIAGER)).toEqual(saved);
    // It is eligible for Revenue again, exactly as before the draft.
    expect(previewProfile(items, "revenue").map((proposal) => [proposal.key, proposal.lane])).toEqual([
      [blocked, "to_do"],
      [headings, "backlog"],
      [skipped, "backlog"],
    ]);
  });

  it("a manual move clears the ranking immediately and later previews skip the item", async () => {
    await apply("reach");
    await placeWorkItem(handle.db, { key: skipped, lane: "to_do", personaId: OWNER });
    expect(await discardDraftPlacements(handle.db)).toBe(0);
    let items = await board(TRIAGER);
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", savedLane: "to_do", draft: false, ranking: null });
    expect((await stored()).rankings.map((row) => row.position).sort()).toEqual([1, 2]);
    expect(previewProfile(await board(), "revenue").map((proposal) => proposal.key)).toEqual([blocked, headings]);
    expect(await apply("revenue")).toEqual({ status: "ok", saved: 2 });
    items = await board(TRIAGER);
    expect(find(items, skipped)).toMatchObject({ lane: "to_do", ranking: null });

    // Applying another profile also preserves an override on the second item.
    await handle.db.delete(workItemRankings);
    await handle.db.delete(workItemPlacements);
    await apply("reach");
    await placeWorkItem(handle.db, { key: blocked, lane: "to_do", personaId: OWNER });
    // Only the third item changes position.
    expect(await apply("revenue")).toEqual({ status: "ok", saved: 1 });
    items = await board(TRIAGER);
    expect(find(items, blocked)).toMatchObject({ lane: "to_do", draft: false, ranking: null });
    expect(find(items, headings)).toMatchObject({ lane: "to_do", ranking: { profile: "revenue", position: 1 } });
    expect(find(items, skipped)).toMatchObject({ lane: "backlog", ranking: { profile: "revenue", position: 2 } });
  });

  it("a hold in Not now, or a return to Needs decision, is saved at once and ends the ranking", async () => {
    await apply("reach");
    await placeWorkItem(handle.db, { key: blocked, lane: "not_now", personaId: OWNER });
    await placeWorkItem(handle.db, { key: skipped, lane: "needs_decision", personaId: OWNER });
    const items = await board(TRIAGER);
    expect(find(items, blocked)).toMatchObject({ lane: "not_now", ranking: null });
    expect(find(items, skipped)).toMatchObject({ lane: "needs_decision", ranking: null });
    expect((await stored()).rankings.map((row) => row.position)).toEqual([1]);
  });

  it("applying a profile leaves legacy drafts untouched and outside the review count", async () => {
    await handle.db.insert(workItemPlacements).values({ reportId: skippedId, draftLane: "to_do", placedBy: OWNER });
    expect(await apply("reach")).toEqual({ status: "ok", saved: 2 });
    expect(find(await board(), skipped)).toMatchObject({ lane: "to_do", draft: true });
    expect(await discardDraftPlacements(handle.db)).toBe(1);
    expect(find(await board(), skipped)).toMatchObject({ lane: "needs_decision", draft: false, ranking: null });
    expect((await stored()).rankings).toHaveLength(2);
  });
});
