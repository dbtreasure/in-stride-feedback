// Tag proposals and hand tagging against the real local Postgres with the
// demo data seeded, using the controllable fake for the tagging model.
// Removes only the reports it made; their jobs, tags and proposals go with them.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { fakeTagger, fakeTaggerControl } from "@/lib/ai/fake-tagger";
import type { Tagger, TaggerInput } from "@/lib/ai/tagger";
import { connect, type DbHandle } from "@/lib/db/client";
import { jobs, linearDrafts, linearReportLinks, reports, tagProposals, tags, type Report } from "@/lib/db/schema";
import { seedDemoData } from "@/lib/demo/seed.mjs";
import { LINEAR_REPORT_COMMENT_JOB, PROPOSE_GROUP_JOB, PROPOSE_TAGS_JOB, SEND_RECEIPT_JOB } from "@/lib/jobs/kinds";
import { enqueueJob, getJob, retryJob, runDueJobs, type JobHandlers } from "@/lib/jobs/runner";
import { setComment, saveRating } from "@/lib/reports/store";
import { applyStaffAction } from "@/lib/staff/actions";
import { staffSnapshot } from "@/lib/staff/server";
import { reportKey } from "@/lib/kanban/view";
import { getTriageCard } from "@/lib/triage/store";
import { createTaggingHandlers } from "./handler";
import { createProposeTagsHandler } from "./propose-job";
import {
  addReportTag,
  addReportTagByLabel,
  decideTagProposal,
  getCardTagging,
  listTags,
  removeReportTag,
} from "./store";
import type { CardTagging } from "./view";

let handle: DbHandle;
const made: string[] = [];
const start = new Date("2026-12-20T10:00:00.000Z");
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);

const handlers: JobHandlers = {
  [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => fakeTagger),
};

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => fakeTaggerControl.reset());

afterAll(async () => {
  fakeTaggerControl.reset();
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

/** A report from the seeded attorney, with its job due from `start`. */
async function newReport(): Promise<Report> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId: findPersona("attorney")?.attorneyId ?? undefined,
  });
  made.push(report.id);
  await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
  return report;
}

/** Uses the Inbox at `now`, the way a request would: runs this report's due jobs. */
const useInbox = (report: Report, now: Date) =>
  runDueJobs(handle.db, handlers, { now, reportId: report.id });

const tagging = async (report: Report) =>
  (await getCardTagging(handle.db, report.reference)) as CardTagging;

const by = (personaId: "triager" | "product_owner", report: Report, tagId: string) => ({
  reference: report.reference,
  tagId,
  personaId,
});

describe("a report's background job (real Postgres)", () => {
  it("is written with the report, pending, and only once however often the rating is retried", async () => {
    const submissionKey = randomUUID();
    const input = {
      submissionKey,
      rating: "fine",
      source: "form",
      conversationId: randomUUID(),
    } as const;
    const { report } = await saveRating(handle.db, input);
    made.push(report.id);
    await saveRating(handle.db, input);

    const written = await handle.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, PROPOSE_TAGS_JOB)));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ kind: PROPOSE_TAGS_JOB, state: "pending", attempts: 0 });
    expect((await tagging(report)).job).toMatchObject({ state: "pending", attempts: 0, maxAttempts: 5 });
  });
});

describe("tag proposals (real Postgres, seeded tag list)", () => {
  it("shows the model the report's evidence and the seeded tag list", async () => {
    const report = await newReport();
    await setComment(handle.db, {
      reference: report.reference,
      comment: "The Word file lost every heading.",
      source: "written",
    });
    const shown: TaggerInput[] = [];
    const recording: Tagger = {
      async proposeTags(input) {
        shown.push(input);
        return { tags: [] };
      },
    };
    await runDueJobs(
      handle.db,
      { [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => recording) },
      { now: start, reportId: report.id },
    );

    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      source: "form",
      rating: "not_good",
      comment: "The Word file lost every heading.",
      commentAuthorship: "written",
      trigger: null,
    });
    expect(shown[0]?.tags.map((tag) => tag.id)).toEqual([
      "incomplete_work",
      "wrong_answer",
      "word_export",
      "lost_formatting",
      "download_blocked",
      "slow",
      "feature_request",
      "praise",
    ]);
    expect(shown[0]?.tags[3]).toEqual({
      id: "lost_formatting",
      label: "Lost formatting",
      description: "An exported or delivered document lost headings, styles or layout.",
    });
  });

  it("stores what AI proposes apart from the report's tags, with reasons, and drops tags outside the list", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([
      {
        tags: [
          { tagId: "word_export", reason: "The comment is about a Word file." },
          { tagId: "made_up_by_the_model", reason: "Not in the list." },
          { tagId: "lost_formatting", reason: "The headings were lost." },
          { tagId: "word_export", reason: "Said twice." },
        ],
      },
    ]);

    expect(await useInbox(report, start)).toEqual({ ran: 1 });

    const section = await tagging(report);
    expect(section.tags).toEqual([]);
    expect(section.proposals).toEqual([
      { tagId: "word_export", label: "Word export", reason: "The comment is about a Word file." },
      { tagId: "lost_formatting", label: "Lost formatting", reason: "The headings were lost." },
    ]);
    expect(section.job).toMatchObject({ state: "done", attempts: 1, error: null });
    expect(section.available.map((tag) => tag.id)).toEqual([
      "incomplete_work",
      "wrong_answer",
      "download_blocked",
      "slow",
      "feature_request",
      "praise",
    ]);
  });

  it("makes a proposal a tag only when a staff member approves it, and lets them dismiss, add and remove", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "word_export" }, { tagId: "slow" }] }]);
    await useInbox(report, start);

    // Approve one proposal, correct the other: dismiss it and add the right tag by hand.
    expect(
      await decideTagProposal(handle.db, { ...by("triager", report, "word_export"), decision: "approve" }),
    ).toEqual({ status: "ok" });
    expect(
      await decideTagProposal(handle.db, { ...by("triager", report, "slow"), decision: "dismiss" }),
    ).toEqual({ status: "ok" });
    expect(await addReportTag(handle.db, by("product_owner", report, "lost_formatting"))).toEqual({
      status: "ok",
    });

    let section = await tagging(report);
    expect(section.proposals).toEqual([]);
    expect(section.tags).toEqual([
      { id: "word_export", label: "Word export", origin: "proposal", addedBy: "Tomas Reyes" },
      { id: "lost_formatting", label: "Lost formatting", origin: "manual", addedBy: "Ingrid Solberg" },
    ]);
    // The dismissed tag is not on the report, and can still be added by hand.
    expect(section.available.map((tag) => tag.id)).toContain("slow");

    // Repeating a decision or an addition changes nothing.
    expect(
      await decideTagProposal(handle.db, { ...by("triager", report, "word_export"), decision: "approve" }),
    ).toEqual({ status: "ok" });
    expect(await addReportTag(handle.db, by("triager", report, "lost_formatting"))).toEqual({ status: "ok" });
    expect((await tagging(report)).tags).toEqual(section.tags);

    expect(await removeReportTag(handle.db, by("triager", report, "lost_formatting"))).toEqual({ status: "ok" });
    expect(await removeReportTag(handle.db, by("triager", report, "lost_formatting"))).toEqual({ status: "ok" });
    section = await tagging(report);
    expect(section.tags.map((tag) => tag.id)).toEqual(["word_export"]);
  });

  it("keeps a provisional urgency flag until staff review it, even when AI changes its mind", async () => {
    const report = await newReport();
    const db = handle.db;
    const flagged = async () => (await staffSnapshot(db, "triager")).reports
      .find((row) => row.reference === report.reference)?.aiFlagged;
    fakeTaggerControl.setScript([
      { potentialUrgency: true }, { potentialUrgency: false }, { potentialUrgency: true },
    ]);
    await useInbox(report, start);
    expect(await flagged()).toBe(true);
    await setComment(db, { reference: report.reference, comment: "New evidence", source: "written" });
    await db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
    await useInbox(report, start);
    expect(await flagged()).toBe(true);
    await applyStaffAction(db, findPersona("triager")!, {
      type: "urgency", key: reportKey(report.reference), urgent: false,
    });
    await enqueueJob(db, { kind: PROPOSE_TAGS_JOB, reportId: report.id, now: start });
    await useInbox(report, start);
    expect(await flagged()).toBe(false);
  });

  it("withdraws undecided tags as soon as a comment arrives, before reassessment runs", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "slow" }] }]);
    await useInbox(report, start);
    expect((await tagging(report)).proposals).toHaveLength(1);

    await setComment(handle.db, {
      reference: report.reference,
      comment: "The file arrived quickly but its headings were gone.",
      source: "written",
    });
    const slow = by("triager", report, "slow");
    expect((await tagging(report)).proposals).toEqual([]);
    expect(await decideTagProposal(handle.db, { ...slow, decision: "approve" })).toEqual({
      status: "no_proposal",
    });
    await addReportTag(handle.db, slow);
    expect((await tagging(report)).tags).toMatchObject([{ id: "slow", origin: "manual" }]);
  });

  it("refuses a decision with no proposal behind it, a tag outside the list, and an unknown report", async () => {
    const report = await newReport();
    expect(
      await decideTagProposal(handle.db, { ...by("triager", report, "praise"), decision: "approve" }),
    ).toEqual({ status: "no_proposal" });
    expect(await addReportTag(handle.db, by("triager", report, "not_a_tag"))).toEqual({
      status: "unknown_tag",
    });
    const nowhere = { reference: "ESQ-00000000", tagId: "praise", personaId: "triager" };
    expect(await addReportTag(handle.db, nowhere)).toEqual({ status: "not_found" });
    expect(await removeReportTag(handle.db, nowhere)).toEqual({ status: "not_found" });
    expect(await decideTagProposal(handle.db, { ...nowhere, decision: "dismiss" })).toEqual({
      status: "not_found",
    });
    expect(await getCardTagging(handle.db, "ESQ-00000000")).toBeNull();
    expect((await tagging(report)).tags).toEqual([]);
  });

  it("approves the proposal when a staff member adds by hand a tag AI had proposed", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "praise" }] }]);
    await useInbox(report, start);

    await addReportTag(handle.db, by("triager", report, "praise"));

    const section = await tagging(report);
    expect(section.proposals).toEqual([]);
    expect(section.tags).toEqual([
      { id: "praise", label: "Praise", origin: "proposal", addedBy: "Tomas Reyes" },
    ]);
  });

  it("never lets a later AI run overrule what a staff member decided", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([
      { tags: [{ tagId: "word_export" }, { tagId: "slow" }, { tagId: "praise" }, { tagId: "wrong_answer" }] },
      // The second run changes its mind about everything.
      {
        tags: [
          { tagId: "slow", reason: "Again." },
          { tagId: "praise", reason: "Again." },
          { tagId: "lost_formatting", reason: "Again." },
          { tagId: "download_blocked", reason: "New this time." },
        ],
      },
    ]);
    await useInbox(report, start);
    await decideTagProposal(handle.db, { ...by("triager", report, "word_export"), decision: "approve" });
    await decideTagProposal(handle.db, { ...by("triager", report, "slow"), decision: "dismiss" });
    await decideTagProposal(handle.db, { ...by("triager", report, "praise"), decision: "approve" });
    await removeReportTag(handle.db, by("triager", report, "praise"));
    await addReportTag(handle.db, by("triager", report, "lost_formatting"));
    // wrong_answer is left undecided.

    await enqueueJob(handle.db, { kind: PROPOSE_TAGS_JOB, reportId: report.id, now: after(60) });
    await useInbox(report, after(60));

    const section = await tagging(report);
    // Approved and hand-added tags stand, though the second run left one out.
    expect(section.tags.map((tag) => tag.id)).toEqual(["word_export", "lost_formatting"]);
    // Dismissed and removed tags are not proposed again; a tag already on the
    // report is not proposed; the undecided proposal is replaced.
    expect(section.proposals).toEqual([
      { tagId: "download_blocked", label: "Download blocked", reason: "New this time." },
    ]);
  });

  it("records on each proposal the evidence version its job read", async () => {
    const report = await newReport();
    // A comment moves the report's evidence to version 2 before the job runs.
    await setComment(handle.db, { reference: report.reference, comment: "Slow.", source: "written" });
    fakeTaggerControl.setScript([{ tags: [{ tagId: "praise" }] }]);
    await useInbox(report, start);

    const stored = await handle.db
      .select({ evidenceVersion: tagProposals.evidenceVersion })
      .from(tagProposals)
      .where(eq(tagProposals.reportId, report.id));
    expect(stored).toEqual([{ evidenceVersion: 2 }]);
  });
});

describe("a report whose AI job is pending, failing or failed (real Postgres)", () => {
  /** The card reads in full and the report can be tagged and untagged by hand. */
  async function expectTriageableByHand(report: Report, tagId: string) {
    const card = await getTriageCard(handle.db, report.reference);
    expect(card).toMatchObject({
      reference: report.reference,
      rating: "not_good",
      customerName: "Maya Chen",
      firmName: "Northline Legal",
    });
    expect(await addReportTag(handle.db, by("triager", report, tagId))).toEqual({ status: "ok" });
    expect((await tagging(report)).tags.map((tag) => tag.id)).toContain(tagId);
    expect(await removeReportTag(handle.db, by("triager", report, tagId))).toEqual({ status: "ok" });
    expect((await tagging(report)).tags.map((tag) => tag.id)).not.toContain(tagId);
    expect(await addReportTag(handle.db, by("triager", report, tagId))).toEqual({ status: "ok" });
  }

  it("can be read and tagged by hand before the job has started", async () => {
    const report = await newReport();
    expect((await tagging(report)).job).toMatchObject({ state: "pending", attempts: 0 });
    await expectTriageableByHand(report, "word_export");
    expect((await tagging(report)).job?.state).toBe("pending");
  });

  it("can be read and tagged by hand while the AI is held pending, and keeps those tags when it answers", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([
      { hold: true, tags: [{ tagId: "word_export" }, { tagId: "lost_formatting", reason: "Headings." }] },
    ]);
    const running = useInbox(report, start);
    await expect.poll(() => fakeTaggerControl.holding()).toBe(1);

    expect((await tagging(report)).job).toMatchObject({ state: "pending", attempts: 1 });
    expect((await tagging(report)).proposals).toEqual([]);
    await expectTriageableByHand(report, "word_export");

    fakeTaggerControl.release();
    await running;

    const section = await tagging(report);
    expect(section.job).toMatchObject({ state: "done", attempts: 1 });
    expect(section.tags).toEqual([
      { id: "word_export", label: "Word export", origin: "manual", addedBy: "Tomas Reyes" },
    ]);
    // The tag she added by hand meanwhile is not proposed back to her.
    expect(section.proposals).toEqual([
      { tagId: "lost_formatting", label: "Lost formatting", reason: "Headings." },
    ]);
  });

  it("can be read and tagged by hand while the AI keeps failing, after it has failed, and is proposed for once retried", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([], { fail: true });

    // Failing: the first attempt fails and the job waits thirty seconds.
    await useInbox(report, start);
    expect((await tagging(report)).job).toEqual({
      id: expect.any(String),
      state: "retrying",
      attempts: 1,
      maxAttempts: 5,
      nextAttemptAt: after(30).toISOString(),
      error: "Fake tagger: scripted failure.",
    });
    await expectTriageableByHand(report, "incomplete_work");

    // Using the Inbox before the wait is over starts nothing.
    expect(await useInbox(report, after(29))).toEqual({ ran: 0 });

    // A retry held pending is still a retry.
    fakeTaggerControl.setScript([{ hold: true, fail: true }], { fail: true });
    const running = useInbox(report, after(30));
    await expect.poll(() => fakeTaggerControl.holding()).toBe(1);
    expect((await tagging(report)).job).toMatchObject({ state: "retrying", attempts: 2 });
    await expectTriageableByHand(report, "slow");
    fakeTaggerControl.release();
    await running;

    // Failed: the remaining attempts are used up, each wait double the last.
    for (const seconds of [90, 210, 450]) await useInbox(report, after(seconds));
    const failed = (await tagging(report)).job;
    expect(failed).toMatchObject({
      state: "failed",
      attempts: 5,
      nextAttemptAt: null,
      error: "Fake tagger: scripted failure.",
    });
    expect(await useInbox(report, after(86_400))).toEqual({ ran: 0 });
    await expectTriageableByHand(report, "wrong_answer");
    expect((await tagging(report)).proposals).toEqual([]);

    // A staff member retries it by hand once the provider is back.
    fakeTaggerControl.setScript([{ tags: [{ tagId: "praise" }, { tagId: "slow" }] }]);
    await retryJob(handle.db, failed?.id ?? "", { now: after(90_000) });
    expect((await tagging(report)).job).toMatchObject({ state: "pending", attempts: 0, error: null });
    await useInbox(report, after(90_000));

    const section = await tagging(report);
    expect(section.job).toMatchObject({ state: "done", attempts: 1, error: null });
    expect(section.tags.map((tag) => tag.id)).toEqual(["incomplete_work", "wrong_answer", "slow"]);
    expect(section.proposals.map((proposal) => proposal.tagId)).toEqual(["praise"]);
  });

  it("fails the attempt, not the runner, when the tagging model cannot be reached at all", async () => {
    const report = await newReport();
    const unconfigured: JobHandlers = {
      [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => {
        throw new Error("OPENAI_API_KEY is not set on the server.");
      }),
    };
    expect(await runDueJobs(handle.db, unconfigured, { now: start, reportId: report.id })).toEqual({ ran: 1 });
    expect((await tagging(report)).job).toMatchObject({
      state: "retrying",
      error: "OPENAI_API_KEY is not set on the server.",
    });
    await expectTriageableByHand(report, "praise");
  });
});

describe("tagging routes (real Postgres, seeded demo data)", () => {
  type PersonaId = "attorney" | "triager" | "product_owner";
  let started = 0;

  function routesAs(personaId: PersonaId) {
    return createTaggingHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona(personaId) }),
      getDb: () => handle.db,
      startDueJobs: () => {
        started += 1;
      },
    });
  }

  function request(report: Report, body?: unknown): [Request, { params: Promise<{ reference: string }> }] {
    return [
      new Request(`http://localhost/api/inbox/reports/${report.reference}/tags`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve({ reference: report.reference }) },
    ];
  }

  const sectionOf = async (response: Response) =>
    ((await response.json()) as { tagging: CardTagging }).tagging;

  it("lets a triager read the section, decide proposals and tag by hand, answering with the section each time", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "word_export" }, { tagId: "slow" }] }]);
    await useInbox(report, start);
    const routes = routesAs("triager");
    started = 0;

    const read = await routes.getTagging(...request(report));
    expect(read.status).toBe(200);
    expect(read.headers.get("Cache-Control")).toBe("no-store");
    expect((await sectionOf(read)).proposals.map((p) => p.tagId)).toEqual(["word_export", "slow"]);
    // Reading the card is using the Inbox: waiting jobs are started after the response.
    expect(started).toBe(1);

    const approved = await routes.decideProposal(...request(report, { tagId: "word_export", decision: "approve" }));
    expect(approved.status).toBe(200);
    expect((await sectionOf(approved)).tags.map((tag) => tag.id)).toEqual(["word_export"]);

    const dismissed = await routes.decideProposal(...request(report, { tagId: "slow", decision: "dismiss" }));
    expect((await sectionOf(dismissed)).proposals).toEqual([]);

    const added = await routes.addTag(...request(report, { tagId: "lost_formatting" }));
    expect((await sectionOf(added)).tags.map((tag) => tag.id)).toEqual(["word_export", "lost_formatting"]);

    const removed = await routes.removeTag(...request(report, { tagId: "word_export" }));
    expect((await sectionOf(removed)).tags).toEqual([
      { id: "lost_formatting", label: "Lost formatting", origin: "manual", addedBy: "Tomas Reyes" },
    ]);
  });

  it("lets the product owner do the same", async () => {
    const report = await newReport();
    const added = await routesAs("product_owner").addTag(...request(report, { tagId: "praise" }));
    expect(added.status).toBe(200);
    expect((await sectionOf(added)).tags).toEqual([
      { id: "praise", label: "Praise", origin: "manual", addedBy: "Ingrid Solberg" },
    ]);
  });

  it("refuses the attorney every tagging route and changes nothing", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "praise" }] }]);
    await useInbox(report, start);
    const routes = routesAs("attorney");
    const jobId = (await tagging(report)).job?.id ?? "";

    const responses = [
      await routes.getTagging(...request(report)),
      await routes.addTag(...request(report, { tagId: "slow" })),
      await routes.addTag(...request(report, { label: "Attorney made this" })),
      await routes.removeTag(...request(report, { tagId: "slow" })),
      await routes.decideProposal(...request(report, { tagId: "praise", decision: "approve" })),
      await routes.retryJob(request(report, {})[0], {
        params: Promise.resolve({ reference: report.reference, jobId }),
      }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: { code: "forbidden", message: "The persona you are acting as may not do this." },
      });
    }
    const section = await tagging(report);
    expect(section.tags).toEqual([]);
    expect(section.proposals.map((p) => p.tagId)).toEqual(["praise"]);
    expect((await listTags(handle.db)).map((tag) => tag.label)).not.toContain("Attorney made this");
  });

  it("answers plainly for a bad body, a tag outside the list, a missing proposal and an unknown report", async () => {
    const report = await newReport();
    const routes = routesAs("triager");
    const codeOf = async (response: Response) =>
      [response.status, ((await response.json()) as { error: { code: string } }).error.code];

    expect(await codeOf(await routes.addTag(...request(report, { tag: "slow" })))).toEqual([400, "invalid_request"]);
    expect(await codeOf(await routes.addTag(...request(report, { tagId: "nope" })))).toEqual([400, "unknown_tag"]);
    expect(
      await codeOf(await routes.decideProposal(...request(report, { tagId: "slow", decision: "maybe" }))),
    ).toEqual([400, "invalid_request"]);
    expect(
      await codeOf(await routes.decideProposal(...request(report, { tagId: "slow", decision: "approve" }))),
    ).toEqual([409, "no_proposal"]);
    const nowhere = { params: Promise.resolve({ reference: "ESQ-00000000" }) };
    expect(await codeOf(await routes.getTagging(request(report)[0], nowhere))).toEqual([404, "not_found"]);
    expect(
      await codeOf(await routes.addTag(request(report, { tagId: "slow" })[0], nowhere)),
    ).toEqual([404, "not_found"]);
  });

  const retryAs = (personaId: PersonaId, report: Report, jobId: string) =>
    routesAs(personaId).retryJob(request(report, {})[0], {
      params: Promise.resolve({ reference: report.reference, jobId }),
    });

  it("lets staff retry a failed group suggestion once, only from its own report", async () => {
    const report = await newReport();
    const [failed] = await handle.db.update(jobs).set({ state: "failed", attempts: 5 })
      .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, PROPOSE_GROUP_JOB))).returning();
    const jobId = failed!.id;
    started = 0;
    expect((await retryAs("attorney", report, jobId)).status).toBe(403);
    expect((await retryAs("triager", await newReport(), jobId)).status).toBe(404);
    expect((await retryAs("product_owner", report, jobId)).status).toBe(200);
    expect((await retryAs("triager", report, jobId)).status).toBe(409);
    expect(await getJob(handle.db, jobId)).toMatchObject({ state: "pending", attempts: 0 });
    expect(started).toBe(1);
  });

  it("refuses superseded assessments even when a stray payload field differs", async () => {
    const report = await newReport();
    const superseded = await handle.db.update(jobs).set({
      state: "failed", attempts: 5, payload: { linkId: randomUUID() },
    }).where(and(eq(jobs.reportId, report.id), inArray(jobs.kind, [PROPOSE_TAGS_JOB, PROPOSE_GROUP_JOB])))
      .returning();
    await setComment(handle.db, { reference: report.reference, comment: "New evidence", source: "written" });
    expect(superseded).toHaveLength(2);
    for (const job of superseded) {
      expect((await retryAs("triager", report, job.id)).status).toBe(404);
      expect(await getJob(handle.db, job.id)).toMatchObject({ state: "failed" });
    }
  });

  it("requeues only an unsent receipt within its safe retry window", async () => {
    const report = await newReport();
    const [failed] = await handle.db.update(jobs).set({
      state: "failed", attempts: 5, payload: { firstSendAt: new Date().toISOString() },
    }).where(and(eq(jobs.reportId, report.id), eq(jobs.kind, SEND_RECEIPT_JOB))).returning();
    const jobId = failed!.id;
    expect((await retryAs("triager", report, jobId)).status).toBe(200);
    expect(await getJob(handle.db, jobId)).toMatchObject({ state: "pending", payload: failed!.payload });

    await handle.db.update(jobs).set({
      state: "failed", attempts: 5, payload: { firstSendAt: "2020-01-01T00:00:00.000Z" },
    }).where(eq(jobs.id, jobId));
    expect((await retryAs("triager", report, jobId)).status).toBe(409);
    expect(await getJob(handle.db, jobId)).toMatchObject({ state: "failed", attempts: 5 });
  });

  it("retries the failed Linear comment for its report until the link is marked commented", async () => {
    const report = await newReport();
    const [issue] = await handle.db.insert(linearDrafts).values({
      reportId: (await newReport()).id, title: "Export", description: "Test", createdBy: "product_owner",
      status: "linked", linkedAt: new Date(), issueIdentifier: "APP-5", issueUrl: "https://linear.example/APP-5",
    }).returning();
    const [link] = await handle.db.insert(linearReportLinks).values({
      reportId: report.id, draftId: issue!.id, needsComment: true,
    }).returning();
    const job = await enqueueJob(handle.db, {
      kind: LINEAR_REPORT_COMMENT_JOB, reportId: report.id, payload: { linkId: link!.id },
    });
    const fail = () => handle.db.update(jobs).set({ state: "failed", attempts: 5 }).where(eq(jobs.id, job.id));
    await fail();
    expect((await retryAs("triager", report, job.id)).status).toBe(200);
    expect(await getJob(handle.db, job.id)).toMatchObject({ state: "pending", payload: job.payload });
    await fail();
    await handle.db.update(linearReportLinks).set({ commentedAt: new Date() }).where(eq(linearReportLinks.id, link!.id));
    expect((await retryAs("triager", report, job.id)).status).toBe(409);
    expect(await getJob(handle.db, job.id)).toMatchObject({ state: "failed" });
  });

  it("leaves a malformed Linear job alone without blocking retries for other work", async () => {
    const report = await newReport();
    const malformed = await enqueueJob(handle.db, {
      kind: LINEAR_REPORT_COMMENT_JOB, reportId: report.id, payload: { linkId: "bad-id" },
    });
    await handle.db.update(jobs).set({ state: "failed", attempts: 5 }).where(eq(jobs.reportId, report.id));
    expect((await retryAs("triager", report, malformed.id)).status).toBe(409);
    expect((await retryAs("triager", report, (await tagging(report)).job!.id)).status).toBe(200);
  });

  it("lets a triager retry a failed job, and only a failed job of that report", async () => {
    const report = await newReport();
    const other = await newReport();
    const routes = routesAs("triager");
    const retry = (of: Report, jobId: string) =>
      routes.retryJob(request(of, {})[0], {
        params: Promise.resolve({ reference: of.reference, jobId }),
      });
    const jobId = (await tagging(report)).job?.id ?? "";

    // Pending is not failed.
    const early = await retry(report, jobId);
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe("not_failed");

    fakeTaggerControl.setScript([], { fail: true });
    for (const seconds of [0, 30, 90, 210, 450]) await useInbox(report, after(seconds));
    expect((await tagging(report)).job?.state).toBe("failed");

    // Another report's card cannot retry it, nor can a made-up id.
    expect((await retry(other, jobId)).status).toBe(404);
    expect((await retry(report, "not-a-job")).status).toBe(404);
    expect((await tagging(report)).job?.state).toBe("failed");

    started = 0;
    const retried = await retry(report, jobId);
    expect(retried.status).toBe(200);
    expect((await sectionOf(retried)).job).toMatchObject({ state: "pending", attempts: 0, error: null });
    // The retried job is started after the response.
    expect(started).toBe(1);
  });
});

describe("a tag a staff member types (real Postgres, seeded tag list)", () => {
  const SEEDED = [
    "incomplete_work",
    "wrong_answer",
    "word_export",
    "lost_formatting",
    "download_blocked",
    "slow",
    "feature_request",
    "praise",
  ];
  /** Labels no other test uses, at most 40 characters. */
  const fresh = (stem: string) => `${stem} ${randomUUID().slice(0, 8)}`;
  const typed = (personaId: "triager" | "product_owner", report: Report, label: string) => ({
    reference: report.reference,
    label,
    personaId,
  });
  const staffTags = async () => (await listTags(handle.db)).filter((tag) => !SEEDED.includes(tag.id));

  // Tags staff made are kept for good, so the tests clear away their own:
  // first the reports that carry them, then the tags.
  afterEach(async () => {
    if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
    made.length = 0;
    await handle.db.delete(tags).where(like(tags.id, "staff\\_%"));
  });

  it("joins the tag list and is on the report as a manual tag by that staff member", async () => {
    const report = await newReport();
    const label = fresh("Billing dispute");

    expect(await addReportTagByLabel(handle.db, typed("triager", report, `  ${label.replace(" ", " \t ")} `))).toEqual({
      status: "ok",
    });

    const [created, ...others] = await staffTags();
    expect(others).toEqual([]);
    expect(created).toMatchObject({ label, description: "Added by staff." });
    expect(created?.id).toMatch(/^staff_billing_dispute_/);
    expect((await tagging(report)).tags).toEqual([
      { id: created?.id, label, origin: "manual", addedBy: "Tomas Reyes" },
    ]);
    // After the seeded list, which keeps its order.
    expect((await listTags(handle.db)).map((tag) => tag.id)).toEqual([...SEEDED, created?.id]);
  });

  it("can be chosen on any other report, and stays in the list when removed from a report", async () => {
    const [first, second] = [await newReport(), await newReport()];
    const label = fresh("Citations");
    await addReportTagByLabel(handle.db, typed("triager", first, label));
    const id = (await staffTags())[0]?.id ?? "";

    expect((await tagging(second)).available).toContainEqual({ id, label, description: "Added by staff." });
    expect(await addReportTag(handle.db, by("product_owner", second, id))).toEqual({ status: "ok" });
    expect((await tagging(second)).tags).toEqual([
      { id, label, origin: "manual", addedBy: "Ingrid Solberg" },
    ]);

    await removeReportTag(handle.db, by("triager", first, id));
    await removeReportTag(handle.db, by("product_owner", second, id));
    expect((await tagging(first)).tags).toEqual([]);
    expect((await tagging(first)).available).toContainEqual({ id, label, description: "Added by staff." });
    expect(await staffTags()).toHaveLength(1);
  });

  it("reuses the tag that already has that label, whatever the case and spacing, and keeps its label", async () => {
    const [first, second, third] = [await newReport(), await newReport(), await newReport()];
    const label = fresh("Privilege Review");
    await addReportTagByLabel(handle.db, typed("triager", first, label));
    const id = (await staffTags())[0]?.id;

    await addReportTagByLabel(handle.db, typed("product_owner", second, `  ${label.toUpperCase().replace(/ /g, "   ")}`));
    expect(await staffTags()).toHaveLength(1);
    expect((await tagging(second)).tags).toEqual([
      { id, label, origin: "manual", addedBy: "Ingrid Solberg" },
    ]);

    // A seeded tag is reused the same way.
    await addReportTagByLabel(handle.db, typed("triager", third, " word   EXPORT "));
    expect(await staffTags()).toHaveLength(1);
    expect((await tagging(third)).tags).toEqual([
      { id: "word_export", label: "Word export", origin: "manual", addedBy: "Tomas Reyes" },
    ]);
  });

  it("changes nothing when the same request is repeated", async () => {
    const report = await newReport();
    const label = fresh("Deadlines");
    await addReportTagByLabel(handle.db, typed("triager", report, label));
    const before = await tagging(report);
    expect(await addReportTagByLabel(handle.db, typed("triager", report, label))).toEqual({ status: "ok" });
    // Someone else repeating it does not take the tag over.
    await addReportTagByLabel(handle.db, typed("product_owner", report, label.toLowerCase()));

    expect(await tagging(report)).toEqual(before);
    expect(before.tags).toHaveLength(1);
    expect(await staffTags()).toHaveLength(1);
  });

  it("ends with one tag when staff type the same label at the same moment", async () => {
    const reportsMade = await Promise.all(Array.from({ length: 8 }, () => newReport()));
    const label = fresh("Conflict check");
    const spellings = [label, label.toUpperCase(), label.toLowerCase(), ` ${label.replace(/ /g, "  ")} `];

    const results = await Promise.all(
      reportsMade.map((report, index) =>
        addReportTagByLabel(
          handle.db,
          typed(index % 2 ? "triager" : "product_owner", report, spellings[index % spellings.length] as string),
        ),
      ),
    );

    expect(results).toEqual(reportsMade.map(() => ({ status: "ok" })));
    const created = await staffTags();
    expect(created).toHaveLength(1);
    expect(created[0]?.label.toLowerCase()).toBe(label.toLowerCase());
    for (const report of reportsMade) {
      expect((await tagging(report)).tags.map((tag) => tag.id)).toEqual([created[0]?.id]);
    }
  });

  it("keeps apart two labels that differ only in punctuation", async () => {
    const report = await newReport();
    const suffix = randomUUID().slice(0, 8);
    await addReportTagByLabel(handle.db, typed("triager", report, `e-filing ${suffix}`));
    await addReportTagByLabel(handle.db, typed("triager", report, `e filing ${suffix}`));

    expect((await staffTags()).map((tag) => tag.label).sort()).toEqual([`e filing ${suffix}`, `e-filing ${suffix}`]);
    expect((await tagging(report)).tags).toHaveLength(2);
  });

  it("approves the proposal when staff type the label of a tag AI had proposed", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([{ tags: [{ tagId: "slow" }] }]);
    await useInbox(report, start);

    await addReportTagByLabel(handle.db, typed("triager", report, "SLOW"));
    const section = await tagging(report);
    expect(section.tags).toEqual([{ id: "slow", label: "Slow", origin: "proposal", addedBy: "Tomas Reyes" }]);
    expect(section.proposals).toEqual([]);
  });

  it("makes no tag for an unknown report or a label that is not acceptable", async () => {
    const report = await newReport();
    expect(
      await addReportTagByLabel(handle.db, { reference: "ESQ-00000000", label: fresh("Orphan"), personaId: "triager" }),
    ).toEqual({ status: "not_found" });
    expect(await addReportTagByLabel(handle.db, typed("triager", report, "   "))).toEqual({ status: "invalid_label" });
    expect(await addReportTagByLabel(handle.db, typed("triager", report, "x".repeat(41)))).toEqual({
      status: "invalid_label",
    });
    expect(await staffTags()).toEqual([]);
    expect((await tagging(report)).tags).toEqual([]);
  });

  it("survives the demo data being seeded again, label and all", async () => {
    const report = await newReport();
    const label = fresh("Seed survivor");
    await addReportTagByLabel(handle.db, typed("triager", report, label));
    const before = await listTags(handle.db);

    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      await seedDemoData(pool, process.env);
      await seedDemoData(pool, process.env);
    } finally {
      await pool.end();
    }

    expect(await listTags(handle.db)).toEqual(before);
    expect(before.at(-1)).toMatchObject({ label, description: "Added by staff." });
    expect((await tagging(report)).tags.map((tag) => tag.label)).toEqual([label]);
  });

  it("is offered to AI with the rest of the list, and can be proposed", async () => {
    const [tagged, report] = [await newReport(), await newReport()];
    const label = fresh("Engagement letter");
    await addReportTagByLabel(handle.db, typed("triager", tagged, label));
    const id = (await staffTags())[0]?.id ?? "";

    const shown: TaggerInput[] = [];
    const recording: Tagger = {
      async proposeTags(input) {
        shown.push(input);
        return { tags: [{ tagId: id, reason: "The attorney asks about the engagement letter." }] };
      },
    };
    await runDueJobs(
      handle.db,
      { [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => recording) },
      { now: start, reportId: report.id },
    );

    expect(shown[0]?.tags.at(-1)).toEqual({ id, label, description: "Added by staff." });
    expect((await tagging(report)).proposals).toEqual([
      { tagId: id, label, reason: "The attorney asks about the engagement letter." },
    ]);
  });

  describe("through the route", () => {
    type PersonaId = "attorney" | "triager" | "product_owner";
    const routesAs = (personaId: PersonaId | null) =>
      createTaggingHandlers({
        getVisitor: () => ({ access: "granted", persona: personaId ? findPersona(personaId) : null }),
        getDb: () => handle.db,
        logError: () => {},
      });
    const post = (reference: string, body: unknown): [Request, { params: Promise<{ reference: string }> }] => [
      new Request(`http://localhost/api/inbox/reports/${reference}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      { params: Promise.resolve({ reference }) },
    ];
    const codeOf = async (response: Response) =>
      [response.status, ((await response.json()) as { error: { code: string } }).error.code];

    it.each(["triager", "product_owner"] as const)(
      "lets the %s create and apply a tag in one request, answering with the section, and repeat it safely",
      async (personaId) => {
        const [report, other] = [await newReport(), await newReport()];
        const label = fresh("Fee agreement");
        const routes = routesAs(personaId);

        const response = await routes.addTag(...post(report.reference, { label: `  ${label}  ` }));
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        const body = (await response.json()) as { tagging: CardTagging };
        expect(Object.keys(body)).toEqual(["tagging"]);
        const id = body.tagging.tags[0]?.id ?? "";
        expect(body.tagging.tags).toEqual([
          { id, label, origin: "manual", addedBy: findPersona(personaId)?.name },
        ]);
        expect(body.tagging).toEqual(await tagging(report));

        const again = await routes.addTag(...post(report.reference, { label: label.toUpperCase() }));
        expect(again.status).toBe(200);
        expect(((await again.json()) as { tagging: CardTagging }).tagging).toEqual(body.tagging);
        expect(await staffTags()).toHaveLength(1);

        // The picker on another report is told about it, and the old body still adds it.
        const elsewhere = await routes.getTagging(...post(other.reference, {}));
        expect(((await elsewhere.json()) as { tagging: CardTagging }).tagging.available).toContainEqual({
          id,
          label,
          description: "Added by staff.",
        });
        const added = await routes.addTag(...post(other.reference, { tagId: id }));
        expect(added.status).toBe(200);
        expect(((await added.json()) as { tagging: CardTagging }).tagging.tags.map((tag) => tag.id)).toEqual([id]);
      },
    );

    it("answers 400 invalid_request for a label that is empty, too long, not text or unprintable, and for both or neither field", async () => {
      const report = await newReport();
      const routes = routesAs("triager");
      const bad: unknown[] = [
        { label: "" },
        { label: "   " },
        { label: "x".repeat(41) },
        { label: 7 },
        { label: null },
        { label: "Bad\u0000label" },
        { label: "Fine", tagId: "slow" },
        { label: "", tagId: "slow" },
        {},
        { tag: "slow" },
        [],
        "not json",
      ];
      for (const body of bad) {
        expect(await codeOf(await routes.addTag(...post(report.reference, body)))).toEqual([400, "invalid_request"]);
      }
      expect(await staffTags()).toEqual([]);
      expect((await tagging(report)).tags).toEqual([]);
    });

    it("answers 404 for an unknown report and makes no tag", async () => {
      const routes = routesAs("triager");
      expect(await codeOf(await routes.addTag(...post("ESQ-00000000", { label: fresh("Nowhere") })))).toEqual([
        404,
        "not_found",
      ]);
      expect(await codeOf(await routes.addTag(...post("not-a-reference", { label: fresh("Nowhere") })))).toEqual([
        404,
        "not_found",
      ]);
      expect(await staffTags()).toEqual([]);
    });

    it("refuses the attorney and a visitor with no persona, and makes no tag", async () => {
      const report = await newReport();
      for (const personaId of ["attorney", null] as const) {
        const response = await routesAs(personaId).addTag(...post(report.reference, { label: fresh("Refused") }));
        expect(await codeOf(response)).toEqual([403, "forbidden"]);
      }
      const denied = createTaggingHandlers({
        getVisitor: () => ({ access: "denied", persona: null }),
        getDb: () => handle.db,
      });
      expect(await codeOf(await denied.addTag(...post(report.reference, { label: fresh("Refused") })))).toEqual([
        401,
        "unauthorized",
      ]);
      expect(await staffTags()).toEqual([]);
      expect((await tagging(report)).tags).toEqual([]);
    });
  });
});
