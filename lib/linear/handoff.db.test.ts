// The Linear handoff against the real local Postgres with the demo data
// seeded and the controllable Linear fake. No call leaves this machine.
// Removes only the reports and groups it made.
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { feedbackGroups, linearDrafts, reports, workItemPlacements, workItemRankings, type Report } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { placeReport } from "@/lib/groups/store";
import { confirmDraftPlacements, listWorkItems, placeWorkItem } from "@/lib/kanban/store";
import type { WorkItem } from "@/lib/kanban/view";
import { saveRating, setComment } from "@/lib/reports/store";
import { addInternalComment, addInternalUpvote, escalate } from "@/lib/triage/internal";
import { fakeLinear, fakeLinearControl } from "./fake-linear";
import {
  confirmDrafts,
  prepareDrafts,
  refreshLinearStatus,
  refreshLinearStatusSafely,
  saveDraftEdits,
  type DraftView,
} from "./handoff";

let handle: DbHandle;
const made: string[] = [];
const marker = ` [${randomUUID().slice(0, 8)}]`;
const attorneys = demoAttorneys({});
const attorneyAt = (index: number) => attorneys[index]?.id as string;
const TRIAGER = "triager";
const OWNER = "product_owner";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => fakeLinearControl.reset());

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `%${marker}`));
  await handle.close();
});

async function report(comment: string | null, attorneyId = attorneyAt(3)): Promise<Report> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId,
  });
  made.push(report.id);
  if (comment !== null) {
    await setComment(handle.db, { reference: report.reference, comment, source: "written" });
  }
  return report;
}

/** A report that stands alone, staged by the product owner; its work item key. */
async function stagedReport(comment: string | null, lane: "backlog" | "to_do" = "to_do"): Promise<{ key: string; report: Report }> {
  const made = await report(comment);
  await placeReport(handle.db, { reference: made.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });
  const key = `report:${made.reference}`;
  expect(await placeWorkItem(handle.db, { key, lane, personaId: OWNER })).toEqual({ status: "ok" });
  return { key, report: made };
}

/** A feedback group a triager made by hand from these reports; its work item key. */
async function group(title: string, members: Report[]): Promise<string> {
  let id = "";
  for (const member of members) {
    const placement = id === "" ? ({ kind: "new_group", title: title + marker } as const) : ({ kind: "group", groupId: id } as const);
    expect(await placeReport(handle.db, { reference: member.reference, placement, personaId: TRIAGER })).toEqual({ status: "ok" });
    if (id === "") {
      const [row] = await handle.db.select({ id: feedbackGroups.id }).from(feedbackGroups).where(like(feedbackGroups.title, title + marker));
      id = row?.id as string;
    }
  }
  return `group:${id}`;
}

async function item(key: string, viewer: "product_owner" | "triager" = "triager"): Promise<WorkItem> {
  const found = (await listWorkItems(handle.db, viewer)).find((candidate) => candidate.key === key);
  expect(found).toBeDefined();
  return found as WorkItem;
}

async function prepared(...keys: string[]): Promise<DraftView[]> {
  const result = await prepareDrafts(handle.db, { keys, personaId: OWNER });
  expect(result.refused).toEqual([]);
  expect(result.drafts.map((draft) => draft.itemKey)).toEqual(keys);
  return result.drafts;
}

const edit = (draft: DraftView, over: Partial<Pick<DraftView, "title" | "description" | "priority">> = {}) => ({
  id: draft.id,
  title: over.title ?? draft.title,
  description: over.description ?? draft.description,
  priority: over.priority ?? draft.priority,
});

async function stored(id: string) {
  const [row] = await handle.db.select().from(linearDrafts).where(eq(linearDrafts.id, id));
  return row;
}

const confirm = (...edits: ReturnType<typeof edit>[]) => confirmDrafts(handle.db, fakeLinear, { edits, personaId: OWNER });

describe("Linear handoff (real Postgres, fake Linear)", () => {
  it("prepares one draft per staged work item, from its customer evidence, and creates nothing", async () => {
    const members = [
      await report("Headings came through as body text.", attorneyAt(1)),
      await report("Same here, no heading styles.", attorneyAt(2)),
      await report(null, attorneyAt(3)),
    ];
    const groupKey = await group("Word lost headings", members);
    expect(await placeWorkItem(handle.db, { key: groupKey, lane: "backlog", personaId: OWNER })).toEqual({ status: "ok" });
    const alone = await stagedReport("Two files were skipped.");
    const unstaged = await report("Nobody staged this.");
    await placeReport(handle.db, { reference: unstaged.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });

    const result = await prepareDrafts(handle.db, {
      keys: [groupKey, alone.key, `report:${unstaged.reference}`, "report:ESQ-00000000", "nonsense"],
      personaId: OWNER,
    });
    expect(result.refused).toEqual([
      { key: `report:${unstaged.reference}`, reason: "not_staged" },
      { key: "report:ESQ-00000000", reason: "not_found" },
      { key: "nonsense", reason: "not_found" },
    ]);
    const [forGroup, forReport] = result.drafts;
    expect(forGroup).toMatchObject({
      itemKey: groupKey,
      kind: "group",
      title: `Word lost headings${marker}`,
      priority: 0,
      status: "draft",
      plannedLane: "backlog",
      issue: null,
      error: null,
    });
    // Bell & Reed twice and Hale Law: three reports, two distinct firms.
    expect(forGroup?.description).toBe(
      [
        "From In Stride: a feedback group of 3 reports from 2 distinct firms.",
        "",
        "What customers reported:",
        `- ${members[0]?.reference}: “Headings came through as body text.”`,
        `- ${members[1]?.reference}: “Same here, no heading styles.”`,
        `- ${members[2]?.reference}: rating only, no comment.`,
      ].join("\n"),
    );
    expect(forReport).toMatchObject({ itemKey: alone.key, kind: "report", title: "Two files were skipped.", plannedLane: "to_do" });
    expect(forReport?.description).toBe(
      ["From In Stride: 1 report from 1 firm.", "", "What the customer reported:", `- ${alone.report.reference}: “Two files were skipped.”`].join("\n"),
    );
    // The identifier is fixed now, before any attempt, and preparing again keeps it.
    expect(forGroup?.id).toMatch(UUID_V4);
    expect(forReport?.id).toMatch(UUID_V4);
    expect((await prepared(groupKey, alone.key)).map((draft) => draft.id)).toEqual([forGroup?.id, forReport?.id]);
    // Nothing reached Linear, and no item claims a link.
    expect(fakeLinearControl.received()).toEqual([]);
    expect(fakeLinearControl.lookups()).toEqual([]);
    expect((await item(groupKey)).linear).toBeNull();
    expect((await item(alone.key)).linear).toBeNull();
  });

  it("creates one issue from the confirmed, edited draft and links the work item only once Linear returns it", async () => {
    const { key } = await stagedReport("Exports stall at 90 percent.", "to_do");
    const [draft] = await prepared(key);
    // Staged, drafted, unconfirmed: a triager still sees it awaiting a decision, unlinked.
    expect(await item(key)).toMatchObject({ lane: "needs_decision", linear: null });

    const [result] = await confirm(edit(draft!, { title: "Investigate stalled Word exports", priority: 2 }));

    expect(result).toMatchObject({ id: draft!.id, status: "linked", title: "Investigate stalled Word exports", priority: 2, error: null });
    expect(result?.issue).toMatchObject({ identifier: expect.stringMatching(/^CORE-\d+$/), url: expect.stringMatching(/^https:\/\/linear\.app\//) });
    // Exactly one issue, carrying the draft's identifier as its id and the edited fields.
    expect(fakeLinearControl.issues().map((issue) => issue.received)).toEqual([
      { id: draft!.id, title: "Investigate stalled Word exports", description: draft!.description, priority: 2, status: "to_do" },
    ]);
    // Every staff member now sees it planned and linked; the board can no longer move it.
    expect(await item(key)).toMatchObject({
      lane: "to_do",
      draft: false,
      locked: true,
      linear: {
        identifier: result?.issue?.identifier,
        url: result?.issue?.url,
        stateName: "Todo",
        title: "Investigate stalled Word exports",
        priority: 2,
        unapplied: null,
      },
    });
    expect(await placeWorkItem(handle.db, { key, lane: "not_now", personaId: OWNER })).toEqual({ status: "locked" });
    // A linked draft is no longer editable, and confirming it again creates nothing.
    await saveDraftEdits(handle.db, { edits: [edit(draft!, { title: "Changed after linking" })], personaId: OWNER });
    expect((await confirm(edit(draft!, { title: "Changed after linking" })))[0]).toMatchObject({
      status: "linked",
      title: "Investigate stalled Word exports",
    });
    expect(fakeLinearControl.issues()).toHaveLength(1);
  });

  it("leaves a failed draft intact and unlinked, and a retry creates exactly one issue", async () => {
    const { key } = await stagedReport("Citations lose their links.", "backlog");
    const [draft] = await prepared(key);
    fakeLinearControl.setScript([{ fail: true }]);

    const [failed] = await confirm(edit(draft!, { title: "Keep citation links", description: "Edited before the failure." }));

    // A definite refusal: "Not created", stored as rejected, never as unconfirmed.
    expect(failed).toMatchObject({ id: draft!.id, status: "rejected", title: "Keep citation links", description: "Edited before the failure.", issue: null });
    expect(failed?.error).toMatch(/^Not created\./);
    expect(failed?.error).not.toMatch(/confirm/i);
    expect(fakeLinearControl.issues()).toEqual([]);
    expect(await item(key)).toMatchObject({ lane: "needs_decision", linear: null, locked: false });
    expect(await item(key, "product_owner")).toMatchObject({ lane: "backlog", draft: true, linear: null });

    // Still editable; the retry looks the issue up by the same identifier first, finds none, and creates one.
    const [edited] = await saveDraftEdits(handle.db, { edits: [edit(failed!, { title: "Keep citation links in exports" })], personaId: OWNER });
    expect(edited).toMatchObject({ id: draft!.id, status: "rejected", title: "Keep citation links in exports", description: "Edited before the failure." });
    // Edited again in the retry itself: after a true rejection the edited draft IS what gets created.
    const [linked] = await confirm(edit(edited!, { title: "Keep citation links in PDF exports", priority: 2 }));
    expect(linked).toMatchObject({
      id: draft!.id,
      status: "linked",
      title: "Keep citation links in PDF exports",
      description: "Edited before the failure.",
      priority: 2,
      error: null,
      unapplied: null,
    });
    expect(fakeLinearControl.lookups()).toEqual([[draft!.id]]);
    // Created exactly once, and app, database and Linear agree.
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(fakeLinearControl.issues()[0]).toMatchObject({
      id: draft!.id,
      title: "Keep citation links in PDF exports",
      description: "Edited before the failure.",
      priority: 2,
    });
    expect(await stored(draft!.id)).toMatchObject({
      status: "linked",
      title: "Keep citation links in PDF exports",
      description: "Edited before the failure.",
      priority: 2,
      unappliedTitle: null,
      issueIdentifier: fakeLinearControl.issues()[0]?.identifier,
      issueUrl: fakeLinearControl.issues()[0]?.url,
    });
    expect((await item(key)).linear).toMatchObject({ title: "Keep citation links in PDF exports", priority: 2, unapplied: null });
    expect(await item(key)).toMatchObject({ lane: "backlog", linear: { identifier: linked?.issue?.identifier } });
  });

  it("finds the issue of a timeout that actually succeeded, by the draft's identifier, and creates nothing on retry", async () => {
    const { key } = await stagedReport("Exhibits kept their old names.", "to_do");
    const [draft] = await prepared(key);
    fakeLinearControl.setScript([{ timeoutAfterSuccess: true }]);

    const [unclear] = await confirm(edit(draft!));
    // Linear holds the issue, but never returned it: the app claims nothing.
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(unclear).toMatchObject({ status: "unconfirmed", issue: null });
    // It does not say "Not created": that is not known.
    expect(unclear?.error).toMatch(/^Could not confirm whether this issue was created\./);
    expect(unclear?.error).toMatch(/Retry checks Linear first/);
    expect(unclear?.error).not.toMatch(/not created/i);
    expect((await item(key)).linear).toBeNull();

    const [linked] = await confirm(edit(draft!));
    expect(linked).toMatchObject({ status: "linked", issue: { identifier: fakeLinearControl.issues()[0]?.identifier } });
    expect(fakeLinearControl.lookups()).toEqual([[draft!.id]]);
    // One creation request ever; the retry sent none.
    expect(fakeLinearControl.received()).toHaveLength(1);
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(await item(key)).toMatchObject({ lane: "to_do", linear: { identifier: linked?.issue?.identifier } });
  });

  it("links an issue an unconfirmed attempt had created as Linear holds it, keeps later edits as unapplied, and sends nothing more", async () => {
    const { key } = await stagedReport("Headings arrive as body text.", "to_do");
    const [draft] = await prepared(key);
    fakeLinearControl.setScript([{ timeoutAfterSuccess: true }]);
    const [unclear] = await confirm(edit(draft!, { title: "Preserve Word headings", priority: 4 }));
    expect(unclear).toMatchObject({ status: "unconfirmed", title: "Preserve Word headings", priority: 4 });
    expect(await stored(draft!.id)).toMatchObject({ status: "unconfirmed", attempts: 1 });
    const held = fakeLinearControl.issues();
    expect(held).toHaveLength(1);

    // The owner edits the draft, not knowing the issue exists, and retries.
    const [linked] = await confirm(
      edit(unclear!, { title: "Preserve heading styles on Word export", description: "Edited after the timeout.", priority: 2 }),
    );

    // Linear is the source of truth: the app shows and stores what it holds.
    expect(linked).toMatchObject({
      status: "linked",
      title: "Preserve Word headings",
      description: draft!.description,
      priority: 4,
      error: null,
      issue: { identifier: held[0]?.identifier, url: held[0]?.url },
      unapplied: {
        title: "Preserve heading styles on Word export",
        description: "Edited after the timeout.",
        priority: 2,
        notice: "Created earlier as “Preserve Word headings” · Low. Your later edits were not applied. To change the issue, edit it in Linear.",
      },
    });
    expect(await stored(draft!.id)).toMatchObject({
      status: "linked",
      title: "Preserve Word headings",
      description: draft!.description,
      priority: 4,
      unappliedTitle: "Preserve heading styles on Word export",
      unappliedDescription: "Edited after the timeout.",
      unappliedPriority: 2,
      issueIdentifier: held[0]?.identifier,
      issueUrl: held[0]?.url,
    });
    // The owner sees the issue as it is, with the edits that were not applied; a triager sees no draft edits.
    expect((await item(key, "product_owner")).linear).toMatchObject({
      title: "Preserve Word headings",
      priority: 4,
      unapplied: { title: "Preserve heading styles on Word export", priority: 2 },
    });
    expect((await item(key)).linear).toMatchObject({ title: "Preserve Word headings", priority: 4, unapplied: null });
    // Exactly one issue, untouched: one creation, one lookup, and no other call of any kind.
    expect(fakeLinearControl.issues()).toEqual(held);
    expect(fakeLinearControl.issues()[0]).toMatchObject({ title: "Preserve Word headings", description: draft!.description, priority: 4 });
    expect(fakeLinearControl.received()).toHaveLength(1);
    expect(fakeLinearControl.calls()).toEqual(["createIssue", "findIssues"]);
    expect(Object.keys(fakeLinear).sort()).toEqual(["createIssue", "findIssues"]);
  });

  it("stores a linked issue's title, priority, identifier and address from Linear when the board refreshes, never from the draft", async () => {
    const { key } = await stagedReport("Tables lose their shading.", "backlog");
    const [draft] = await prepared(key);
    const [linked] = await confirm(edit(draft!, { title: "Keep table shading", priority: 3 }));
    expect(await item(key)).toMatchObject({ linear: { title: "Keep table shading", priority: 3 } });

    // Someone edits the issue in Linear.
    expect(fakeLinearControl.edit(linked!.issue!.identifier, { title: "Keep table shading and borders", priority: 1 })).toBe(true);
    await refreshLinearStatus(handle.db, fakeLinear);

    expect((await item(key)).linear).toMatchObject({
      identifier: linked?.issue?.identifier,
      url: linked?.issue?.url,
      title: "Keep table shading and borders",
      priority: 1,
    });
    expect(await stored(draft!.id)).toMatchObject({ title: "Keep table shading and borders", priority: 1, unappliedTitle: null });
    expect(fakeLinearControl.calls()).toEqual(["createIssue", "findIssues"]);
  });

  it("creates an issue for a work item already saved in To do without writing its placement or ranking, and never a second one", async () => {
    const { key, report: made } = await stagedReport("Footnotes are renumbered on export.", "to_do");
    expect(await confirmDraftPlacements(handle.db, [key])).toBe(1);
    await handle.db.insert(workItemRankings).values({ reportId: made.id, profile: "reach", position: 1, appliedBy: OWNER });
    expect(await item(key, "product_owner")).toMatchObject({ lane: "to_do", savedLane: "to_do", draft: false, linear: null });
    const rows = async () => ({
      placements: await handle.db.select().from(workItemPlacements).where(eq(workItemPlacements.reportId, made.id)),
      rankings: await handle.db.select().from(workItemRankings).where(eq(workItemRankings.reportId, made.id)),
    });
    const before = await rows();
    expect(before.placements).toHaveLength(1);
    expect(before.rankings).toHaveLength(1);

    // Eligible from its saved lane alone, with no pending draft placement. Nothing is created by drafting.
    const [draft] = await prepared(key);
    expect(draft).toMatchObject({ status: "draft", plannedLane: "to_do" });
    expect(fakeLinearControl.calls()).toEqual([]);
    expect(await rows()).toEqual(before);

    // Confirmed as the dialog sends it, lane included: one issue, and the placement and ranking rows untouched.
    const [linked] = await confirmDrafts(handle.db, fakeLinear, {
      edits: [{ ...edit(draft!), plannedLane: "to_do" }],
      personaId: OWNER,
    });
    expect(linked).toMatchObject({ id: draft!.id, status: "linked" });
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(await rows()).toEqual(before);
    expect(await item(key, "product_owner")).toMatchObject({
      lane: "to_do",
      savedLane: "to_do",
      locked: true,
      ranking: { profile: "reach", position: 1 },
      linear: { identifier: linked?.issue?.identifier },
    });

    // Asked again for the linked item: the same draft, the same id, and nothing sent.
    const again = await prepareDrafts(handle.db, { keys: [key], personaId: OWNER });
    expect(again.drafts.map((row) => [row.id, row.status])).toEqual([[draft!.id, "linked"]]);
    expect((await confirm(edit(draft!, { title: "Again" })))[0]).toMatchObject({ status: "linked", title: draft!.title });
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(fakeLinearControl.calls()).toEqual(["createIssue"]);
    expect(await rows()).toEqual(before);
  });

  it("resumes the one draft, with its fixed id, for a saved item whose attempt is unconfirmed", async () => {
    const { key } = await stagedReport("Margins shift on the last page.", "backlog");
    expect(await confirmDraftPlacements(handle.db, [key])).toBe(1);
    const [draft] = await prepared(key);
    fakeLinearControl.setScript([{ timeoutAfterSuccess: true }]);
    expect((await confirm(edit(draft!)))[0]).toMatchObject({ status: "unconfirmed" });

    const [resumed] = await prepared(key);
    expect(resumed).toMatchObject({ id: draft!.id, status: "unconfirmed" });
    expect((await confirm(edit(resumed!)))[0]).toMatchObject({ id: draft!.id, status: "linked" });
    expect(fakeLinearControl.issues().map((issue) => issue.id)).toEqual([draft!.id]);
    expect(await item(key, "product_owner")).toMatchObject({ lane: "backlog", savedLane: "backlog" });
  });

  it("refuses a draft for a work item that is not in Backlog or To do", async () => {
    const waiting = await report("Still undecided.");
    await placeReport(handle.db, { reference: waiting.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });
    const held = await report("Not now, thanks.");
    await placeReport(handle.db, { reference: held.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });
    expect(await placeWorkItem(handle.db, { key: `report:${held.reference}`, lane: "not_now", personaId: OWNER })).toEqual({ status: "ok" });
    const keys = [`report:${waiting.reference}`, `report:${held.reference}`];
    const result = await prepareDrafts(handle.db, { keys, personaId: OWNER });
    expect(result.drafts).toEqual([]);
    expect(result.refused).toEqual(keys.map((key) => ({ key, reason: "not_staged" })));
  });

  it("does not retry blind when Linear cannot be asked whether the issue exists", async () => {
    const { key } = await stagedReport("Upload froze.", "to_do");
    const [draft] = await prepared(key);
    fakeLinearControl.setScript([{ timeoutAfterSuccess: true }]);
    await confirm(edit(draft!));
    fakeLinearControl.setUnavailable(true);

    const [still] = await confirm(edit(draft!));
    expect(still).toMatchObject({ status: "unconfirmed", issue: null });
    expect(still?.error).toMatch(/could not be reached/i);
    expect(still?.error).not.toMatch(/not created/i);
    expect(fakeLinearControl.received()).toHaveLength(1);

    fakeLinearControl.setUnavailable(false);
    expect((await confirm(edit(draft!)))[0]).toMatchObject({ status: "linked" });
    expect(fakeLinearControl.issues()).toHaveLength(1);
  });

  it("creates one issue when the same draft is confirmed twice at once, and leaves a skipped draft as it was", async () => {
    const chosen = await stagedReport("Search misses quoted phrases.", "to_do");
    const skipped = await stagedReport("Dark mode would be nice.", "backlog");
    const [draft, other] = await prepared(chosen.key, skipped.key);

    const results = await Promise.all([confirm(edit(draft!)), confirm(edit(draft!))]);

    expect(results.map(([result]) => result?.status)).toEqual(["linked", "linked"]);
    expect(new Set(results.map(([result]) => result?.issue?.identifier)).size).toBe(1);
    expect(fakeLinearControl.issues().map((issue) => issue.id)).toEqual([draft!.id]);
    // The draft that was not confirmed: unsent, unlinked, still editable.
    const [kept] = await saveDraftEdits(handle.db, { edits: [edit(other!, { priority: 4 })], personaId: OWNER });
    expect(kept).toMatchObject({ id: other!.id, status: "draft", priority: 4, issue: null });
    expect(await item(skipped.key, "product_owner")).toMatchObject({ lane: "backlog", draft: true, linear: null });
  });

  it("moves a linked work item through planned, in progress and completed as its Linear status changes", async () => {
    const { key } = await stagedReport("Tables lose their borders.", "backlog");
    const [draft] = await prepared(key);
    const [linked] = await confirm(edit(draft!));
    expect(await item(key)).toMatchObject({ lane: "backlog", linear: { stateName: "Backlog" } });

    const lanes: string[] = [];
    for (const type of ["unstarted", "started", "completed"] as const) {
      expect(fakeLinearControl.setState(linked!.issue!.identifier, type)).toBe(true);
      await refreshLinearStatus(handle.db, fakeLinear);
      lanes.push((await item(key)).lane);
    }
    expect(lanes).toEqual(["to_do", "in_progress", "completed"]);
    expect(await item(key)).toMatchObject({ locked: true, linear: { stateName: "Done" } });
    expect(await placeWorkItem(handle.db, { key, lane: "backlog", personaId: OWNER })).toEqual({ status: "locked" });

    // A cancelled issue names no lane: the item stays where it was, and says so.
    fakeLinearControl.setState(linked!.issue!.identifier, "canceled");
    await refreshLinearStatus(handle.db, fakeLinear);
    expect(await item(key)).toMatchObject({ lane: "completed", linear: { stateName: "Canceled" } });
  });

  it("keeps the board readable, at its last known status, when Linear is unavailable or not configured", async () => {
    const { key } = await stagedReport("Footnotes renumber themselves.", "to_do");
    const [draft] = await prepared(key);
    const [linked] = await confirm(edit(draft!));
    fakeLinearControl.setState(linked!.issue!.identifier, "started");
    fakeLinearControl.setUnavailable(true);

    expect(await refreshLinearStatusSafely(handle.db, async () => fakeLinear)).toBe("failed");
    expect(await item(key)).toMatchObject({ lane: "to_do", linear: { identifier: linked?.issue?.identifier } });
    // Not configured: no adapter can be built, and nothing is asked.
    expect(
      await refreshLinearStatusSafely(handle.db, async () => {
        throw new Error("not configured");
      }),
    ).toBe("failed");
    // Too slow: the board does not wait for it.
    fakeLinearControl.setUnavailable(false);
    const slow = { ...fakeLinear, findIssues: () => new Promise<never>(() => {}) };
    expect(await refreshLinearStatusSafely(handle.db, async () => slow, { timeoutMs: 50 })).toBe("timed_out");
    expect((await item(key)).lane).toBe("to_do");

    expect(await refreshLinearStatusSafely(handle.db, async () => fakeLinear)).toBe("refreshed");
    expect((await item(key)).lane).toBe("in_progress");
  });

  it("keeps internal comments, upvotes and escalation reasons out of every draft and out of what Linear receives", async () => {
    const SECRET_COMMENT = "Zephyr-internal-comment: sales says this account may churn.";
    const SECRET_REASON = "Quasar-escalation-reason: the omitted amendment changes a deadline.";
    const members = [await report("Two files were skipped.", attorneyAt(0)), await report("A file was left out of the review.", attorneyAt(3))];
    const groupKey = await group("Review skipped files", members);
    const alone = await report("The summary missed an exhibit.", attorneyAt(10));
    await placeReport(handle.db, { reference: alone.reference, placement: { kind: "stand_alone" }, personaId: TRIAGER });
    const aloneKey = `report:${alone.reference}`;
    for (const key of [groupKey, aloneKey]) {
      expect(await placeWorkItem(handle.db, { key, lane: "to_do", personaId: OWNER })).toEqual({ status: "ok" });
    }
    // All three kinds of internal material, on the group's reports and on the lone report.
    for (const member of [...members, alone]) {
      expect((await addInternalComment(handle.db, { reference: member.reference, personaId: TRIAGER, body: SECRET_COMMENT })).status).toBe("ok");
      expect((await addInternalUpvote(handle.db, { reference: member.reference, personaId: TRIAGER })).status).toBe("ok");
      expect((await addInternalUpvote(handle.db, { reference: member.reference, personaId: OWNER })).status).toBe("ok");
      expect((await escalate(handle.db, { reference: member.reference, personaId: TRIAGER, reason: SECRET_REASON })).status).toBe("ok");
    }
    expect(await item(groupKey)).toMatchObject({ internalUpvotes: 4, urgent: true });

    const drafts = await prepared(groupKey, aloneKey);
    fakeLinearControl.setScript([{ fail: true }]);
    const first = await confirm(...drafts.map((draft) => edit(draft)));
    const second = await confirm(...first.map((draft) => edit(draft)));
    expect(second.map((draft) => draft.status)).toEqual(["linked", "linked"]);

    const leaked = (value: unknown) => {
      const text = JSON.stringify(value);
      expect(text).not.toContain("Zephyr");
      expect(text).not.toContain("Quasar");
      expect(text).not.toMatch(/upvote|escalat|urgent|internal comment|churn|Lena Ortiz/i);
    };
    // Every draft as prepared, as failed and as linked: every field of it.
    leaked([drafts, first, second]);
    // Every payload the adapter was given, the refused one included, and what it holds.
    expect(fakeLinearControl.received()).toHaveLength(3);
    leaked(fakeLinearControl.received());
    leaked(fakeLinearControl.issues());
    for (const payload of fakeLinearControl.received()) {
      expect(Object.keys(payload).sort()).toEqual(["description", "id", "priority", "status", "title"]);
      // The escalation did not become a priority either: that is the owner's call.
      expect(payload.priority).toBe(0);
    }
    // The evidence that is meant to go did go.
    expect(fakeLinearControl.issues().map((issue) => issue.received.description).join("\n")).toContain("Two files were skipped.");
  });
});
