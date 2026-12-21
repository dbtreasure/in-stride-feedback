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
import { reportKey } from "@/lib/kanban/view";
import { createReportCommentHandler } from "@/lib/linear/comment-job";
import { fakeLinear, fakeLinearControl } from "@/lib/linear/fake-linear";
import { prepareDrafts, refreshLinearStatus } from "@/lib/linear/handoff";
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

describe("staff grouping", () => {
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
