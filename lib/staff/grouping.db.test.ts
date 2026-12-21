// Isolated test records only. No real provider calls.
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import {
  feedbackGroups,
  groupProposals,
  jobs,
  linearDrafts,
  linearReportLinks,
  reportGroupings,
  reports,
  workItemPlacements,
} from "@/lib/db/schema";
import { LINEAR_REPORT_COMMENT_JOB } from "@/lib/jobs/kinds";
import { runDueJobs } from "@/lib/jobs/runner";
import { listWorkItems, placeWorkItem } from "@/lib/kanban/store";
import { reportKey } from "@/lib/kanban/view";
import { createReportCommentHandler } from "@/lib/linear/comment-job";
import { fakeLinear, fakeLinearControl } from "@/lib/linear/fake-linear";
import { confirmDrafts, prepareDrafts, refreshLinearStatus } from "@/lib/linear/handoff";
import { isLinked, linearLinks } from "@/lib/linear/links";
import { mutateGrouping } from "./grouping";

let handle: DbHandle;
const prefix = randomUUID();
const made: string[] = [];
const triager = findPersona("triager")!;
const owner = findPersona("product_owner")!;

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});
afterAll(async () => {
  fakeLinearControl.reset();
  await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `${prefix}%`));
  await handle.close();
});

async function report() {
  const [row] = await handle.db
    .insert(reports)
    .values({
      submissionKey: randomUUID(),
      reference: `ESQ-${randomUUID().slice(0, 8).toUpperCase()}`,
      source: "form",
      rating: "not_good",
      conversationId: randomUUID(),
    })
    .returning();
  made.push(row!.id);
  return row!;
}

async function membership(id: string) {
  const [row] = await handle.db
    .select({
      group: reportGroupings.groupId,
      readBy: reports.acknowledgedBy,
      proposal: groupProposals.status,
    })
    .from(reports)
    .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
    .leftJoin(groupProposals, eq(groupProposals.reportId, reports.id))
    .where(eq(reports.id, id));
  return row;
}

async function card(reference: string) {
  return (await listWorkItems(handle.db, "triager")).find((item) =>
    item.reports.some((member) => member.reference === reference)
  )!;
}

async function handOff(key: string) {
  const db = handle.db;
  await placeWorkItem(db, { key, lane: "backlog", personaId: owner.id });
  const { drafts } = await prepareDrafts(db, { keys: [key], personaId: owner.id });
  const { id, title, description, priority } = drafts[0]!;
  const [result] = await confirmDrafts(db, fakeLinear, {
    edits: [{ id, title, description, priority }], personaId: owner.id,
  });
  return result!;
}

describe("staff grouping", () => {
  it("keeps a linked report's issue, lock and delivery lane when it becomes a group", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b] = await Promise.all([report(), report()]);
    const draft = await handOff(reportKey(a.reference));
    fakeLinearControl.setState(draft.id, "started");
    await refreshLinearStatus(db, fakeLinear);
    await mutateGrouping(db, triager, {
      type: "group", title: prefix + " delivery", references: [a.reference, b.reference],
    });
    const group = await card(a.reference);
    expect(group).toMatchObject({
      kind: "group", locked: true, lane: "in_progress", linear: { identifier: draft.issue!.identifier },
    });
    expect(await placeWorkItem(db, { key: group.key, lane: "backlog", personaId: owner.id }))
      .toEqual({ status: "locked" });
    expect(await prepareDrafts(db, { keys: [group.key], personaId: owner.id })).toEqual({
      drafts: [], refused: [{ key: group.key, reason: "already_linked" }],
    });
  });

  it("refreshes both a regrouped issue and the split cards, commenting only on new evidence", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b, c] = await Promise.all([report(), report(), report()]);
    const draft = await handOff(reportKey(a.reference));
    const group = (references: string[]) =>
      mutateGrouping(db, triager, { type: "group", title: prefix + " regroup", references });
    await group([a.reference, b.reference]);
    fakeLinearControl.setState(draft.id, "started");
    await refreshLinearStatus(db, fakeLinear);
    expect(await card(b.reference)).toMatchObject({ lane: "in_progress", locked: true });
    await mutateGrouping(db, triager, { type: "split", reference: a.reference });
    await group([b.reference, c.reference]);
    expect(await card(c.reference)).toMatchObject({
      lane: "in_progress", locked: true, linear: { identifier: draft.issue!.identifier },
    });
    fakeLinearControl.setState(draft.id, "completed");
    await refreshLinearStatus(db, fakeLinear);
    expect(await card(a.reference)).toMatchObject({ kind: "report", lane: "completed" });
    expect(await card(c.reference)).toMatchObject({ kind: "group", lane: "completed" });
    await mutateGrouping(db, triager, { type: "split", reference: c.reference });
    await group([a.reference, b.reference, c.reference]);
    const handler = createReportCommentHandler(async () => fakeLinear);
    for (const { id } of [a, b, c])
      await runDueJobs(db, { [LINEAR_REPORT_COMMENT_JOB]: handler }, { reportId: id });
    expect(fakeLinearControl.comments()).toEqual([
      expect.objectContaining({ issueId: draft.id, reference: b.reference }),
      expect.objectContaining({ issueId: draft.id, reference: c.reference }),
    ]);
  });

  it("links an existing group to an incoming report's issue and retires its unsent draft", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b, c] = await Promise.all([report(), report(), report()]);
    await mutateGrouping(db, triager, {
      type: "group", title: prefix + " existing", references: [a.reference, b.reference],
    });
    const { key, groupId } = await card(a.reference);
    await placeWorkItem(db, { key, lane: "to_do", personaId: owner.id });
    const { drafts } = await prepareDrafts(db, { keys: [key], personaId: owner.id });
    const { id, title, description, priority } = drafts[0]!;
    const original = await handOff(reportKey(c.reference));
    await db.insert(groupProposals).values({ groupId: groupId!, reportId: c.id, reason: "Same problem" });
    await mutateGrouping(db, triager, {
      type: "assign", assignments: [{ reference: c.reference, groupId: groupId! }],
    });
    expect(await card(a.reference)).toMatchObject({
      key, locked: true, lane: "backlog", linear: { identifier: original.issue!.identifier },
    });
    expect((await prepareDrafts(db, { keys: [key], personaId: owner.id })).drafts).toEqual([]);
    await confirmDrafts(db, fakeLinear, { edits: [{ id, title, description, priority }], personaId: owner.id });
    expect(fakeLinearControl.issues()).toHaveLength(1);
    const handler = createReportCommentHandler(async () => fakeLinear);
    for (const member of [a, b, c])
      await runDueJobs(db, { [LINEAR_REPORT_COMMENT_JOB]: handler }, { reportId: member.id });
    expect(fakeLinearControl.comments().map(({ reference }) => reference)).toEqual([a.reference, b.reference]);
  });

  it("keeps work on different Linear issues separate, including an inherited issue", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b, c] = await Promise.all([report(), report(), report()]);
    const first = await handOff(reportKey(a.reference));
    const second = await handOff(reportKey(c.reference));
    await mutateGrouping(db, triager, {
      type: "group", title: prefix + " first issue", references: [a.reference, b.reference],
    });
    await mutateGrouping(db, triager, { type: "split", reference: b.reference });
    await expect(mutateGrouping(db, triager, {
      type: "group", title: prefix + " conflict", references: [b.reference, c.reference],
    })).rejects.toThrow(/different Linear issues/i);
    expect(await card(b.reference)).toMatchObject({ kind: "report", linear: { identifier: first.issue!.identifier } });
    expect(await card(c.reference)).toMatchObject({ kind: "report", linear: { identifier: second.issue!.identifier } });
  });

  it("keeps an unconfirmed handoff available for retry before changing its membership", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b] = await Promise.all([report(), report()]);
    fakeLinearControl.setScript([{ timeoutAfterSuccess: true }]);
    const draft = await handOff(reportKey(a.reference));
    expect(draft.status).toBe("unconfirmed");
    const group = () => mutateGrouping(db, triager, {
      type: "group", title: prefix + " pending", references: [a.reference, b.reference],
    });
    await expect(group()).rejects.toThrow(/retry.*Linear/i);
    expect(await card(a.reference)).toMatchObject({ kind: "report", lane: "backlog" });
    const retry = await handOff(reportKey(a.reference));
    expect(retry).toMatchObject({ id: draft.id, status: "linked" });
    await group();
    expect(await card(b.reference)).toMatchObject({ locked: true, linear: { identifier: retry.issue!.identifier } });
    expect(fakeLinearControl.issues()).toHaveLength(1);
  });

  it("does not move evidence during an in-flight Linear confirmation", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b] = await Promise.all([report(), report()]);
    const key = reportKey(a.reference);
    await placeWorkItem(db, { key, lane: "backlog", personaId: owner.id });
    const { drafts } = await prepareDrafts(db, { keys: [key], personaId: owner.id });
    const { id, title, description, priority } = drafts[0]!;
    let started!: () => void, release!: () => void;
    const inFlight = new Promise<void>((resolve) => { started = resolve; });
    const response = new Promise<void>((resolve) => { release = resolve; });
    const handoff = confirmDrafts(db, {
      ...fakeLinear,
      async createIssue(input) {
        started();
        await response;
        return fakeLinear.createIssue(input);
      },
    }, { edits: [{ id, title, description, priority }], personaId: owner.id });
    await inFlight;
    try {
      await expect(mutateGrouping(db, triager, {
        type: "group", title: prefix + " in flight", references: [a.reference, b.reference],
      })).rejects.toThrow(/handoff is in progress/i);
    } finally {
      release();
      await handoff;
    }
    expect(await card(a.reference)).toMatchObject({ kind: "report", locked: true });
  });

  it("approves only selected suggestions, retaining earlier acknowledgment and leaving others unread", async () => {
    const db = handle.db;
    const [a, b, c] = await Promise.all([report(), report(), report()]);
    await db
      .update(reports)
      .set({ acknowledgedBy: owner.id, acknowledgedAt: new Date() })
      .where(eq(reports.id, a.id));
    const groupId = randomUUID();
    await db.insert(feedbackGroups).values({ id: groupId, title: prefix + " proposal" });
    await db
      .insert(groupProposals)
      .values([a, b, c].map(({ id }) => ({ groupId, reportId: id, reason: "Related" })));
    await mutateGrouping(db, triager, {
      type: "group",
      references: [a.reference, b.reference],
      title: prefix + " renamed",
      groupId,
    });
    expect(await membership(a.id)).toEqual({ group: groupId, readBy: owner.id, proposal: "approved" });
    expect(await membership(b.id)).toEqual({ group: groupId, readBy: triager.id, proposal: "approved" });
    expect(await membership(c.id)).toEqual({ group: null, readBy: null, proposal: "proposed" });
  });

  it("rejects a singleton, duplicate, stale evidence or an attorney, rolling back promotion", async () => {
    const db = handle.db;
    const [a, b] = await Promise.all([report(), report()]);
    const groupId = randomUUID();
    const title = prefix + " stale";
    await db.insert(feedbackGroups).values({ id: groupId, title });
    await db.insert(groupProposals).values(
      [a, b].map(({ id }) => ({
        groupId,
        reportId: id,
        reason: "Stale",
        evidenceVersion: 0,
      }))
    );
    const action = { type: "group" as const, groupId, title, references: [a.reference, b.reference] };
    await expect(mutateGrouping(db, findPersona("attorney")!, action)).rejects.toThrow(/Staff/);
    for (const references of [[a.reference], [a.reference, a.reference], action.references]) {
      await expect(mutateGrouping(db, owner, { ...action, references })).rejects.toThrow();
    }
    const [group] = await db.select().from(feedbackGroups).where(eq(feedbackGroups.id, groupId));
    expect(group?.status).toEqual("proposed");
    expect(await membership(a.id)).toEqual({ group: null, readBy: null, proposal: "proposed" });
  });

  it("checks every destination, comments once, then keeps the issue and lane through both kinds of split", async () => {
    const db = handle.db;
    fakeLinearControl.reset();
    const [a, b, c, d, e, f] = await Promise.all([
      report(),
      report(),
      report(),
      report(),
      report(),
      report(),
    ]);
    const manual = async (title: string, references: string[]) => {
      await mutateGrouping(db, owner, { type: "group", title, references });
      const [group] = await db.select().from(feedbackGroups).where(eq(feedbackGroups.title, title));
      return group!.id;
    };
    const first = await manual(prefix + " first", [a.reference, b.reference]);
    const second = await manual(prefix + " second", [c.reference, d.reference]);
    await db.insert(workItemPlacements).values({ groupId: first, savedLane: "backlog", placedBy: owner.id });
    const issue = await fakeLinear.createIssue({
      id: randomUUID(),
      title: "Issue",
      description: "Test",
      priority: 0,
      status: "backlog",
    });
    await db.insert(linearDrafts).values({
      id: issue.id,
      groupId: first,
      title: issue.title,
      description: issue.description,
      createdBy: owner.id,
      status: "linked",
      linkedAt: new Date(),
      issueUrl: issue.url,
      issueIdentifier: issue.identifier,
      issueStateType: issue.stateType,
      issueStateName: issue.stateName,
    });
    await db.insert(groupProposals).values([
      { groupId: first, reportId: e.id, reason: "First" },
      { groupId: second, reportId: f.id, reason: "Second" },
    ]);
    const assign = (target: string) =>
      mutateGrouping(db, triager, {
        type: "assign",
        assignments: [
          { reference: e.reference, groupId: first },
          { reference: f.reference, groupId: target },
        ],
      });
    await expect(assign(first)).rejects.toThrow();
    expect(await membership(e.id)).toEqual({ group: null, readBy: null, proposal: "proposed" });
    await assign(second);
    await expect(assign(second)).rejects.toThrow();
    expect(await membership(e.id)).toEqual({ group: first, readBy: triager.id, proposal: "approved" });
    expect((await membership(f.id))?.group).toBe(second);
    await mutateGrouping(db, owner, { type: "split", reference: e.reference });
    expect((await membership(a.id))?.group).toBe(first);
    await mutateGrouping(db, triager, { type: "split", reference: a.reference });
    const links = await linearLinks(db, "triager");
    for (const { id, reference } of [a, b, e]) {
      expect((await membership(id))?.group).toBeNull();
      expect(links.get(reportKey(reference))?.identifier).toBe(issue.identifier);
      expect(await isLinked(db, { reportId: id, groupId: null })).toBe(true);
      const [lane] = await db.select().from(workItemPlacements).where(eq(workItemPlacements.reportId, id));
      expect(lane?.savedLane).toBe("backlog");
    }
    const handler = createReportCommentHandler(async () => fakeLinear);
    const [job] = await db.select().from(jobs).where(eq(jobs.reportId, e.id));
    await runDueJobs(db, { [LINEAR_REPORT_COMMENT_JOB]: handler }, { reportId: e.id });
    await handler({ db, job: job!, now: new Date() });
    expect(fakeLinearControl.comments()).toEqual([expect.objectContaining({ reference: e.reference })]);
    expect(fakeLinearControl.calls()).toEqual(["createIssue", "ensureReportComment"]);
    const key = reportKey(a.reference);
    expect(await prepareDrafts(db, { keys: [key], personaId: owner.id })).toEqual({
      drafts: [],
      refused: [{ key, reason: "already_linked" }],
    });
    fakeLinearControl.setState(issue.id, "completed");
    await refreshLinearStatus(db, fakeLinear);
    const lanes = await db
      .select()
      .from(workItemPlacements)
      .where(inArray(workItemPlacements.reportId, [a.id, b.id, e.id]));
    expect(lanes.map(({ savedLane }) => savedLane)).toEqual(["completed", "completed", "completed"]);
    const inherited = await db
      .select()
      .from(linearReportLinks)
      .where(inArray(linearReportLinks.reportId, [a.id, b.id, e.id]));
    expect(inherited.filter((link) => link.needsComment)).toHaveLength(1);
    expect(inherited.filter((link) => link.commentedAt !== null)).toHaveLength(1);
    expect(await manual(prefix + " first", [a.reference, b.reference])).not.toBe(first);
  });
});
