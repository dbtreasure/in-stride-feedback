// Late comment reassessment against the real local Postgres with the demo
// data seeded, using the controllable fake for the tagging model. Removes
// only the reports it made; their jobs, tags and proposals go with them.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { fakeTagger, fakeTaggerControl } from "@/lib/ai/fake-tagger";
import type { Tagger, TaggerInput } from "@/lib/ai/tagger";
import { connect, type DbHandle } from "@/lib/db/client";
import { jobs, reports, type Report } from "@/lib/db/schema";
import { ASSESSMENT_JOB_KINDS, PROPOSE_TAGS_JOB, SEND_RECEIPT_JOB } from "@/lib/jobs/kinds";
import { runDueJobs, type JobHandlers } from "@/lib/jobs/runner";
import { addComment, getReportByReference, saveRating, setComment } from "@/lib/reports/store";
import { createProposeTagsHandler } from "@/lib/tags/propose-job";
import {
  addReportTag,
  decideTagProposal,
  getCardTagging,
  removeReportTag,
} from "@/lib/tags/store";
import type { CardTagging } from "@/lib/tags/view";
import { readEvidenceVersion, storeIfEvidenceCurrent } from "./evidence";

let handle: DbHandle;
const made: string[] = [];
const start = new Date("2026-12-20T10:00:00.000Z");
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);

/** The fake tagging model, recording the comment each call was shown. */
const shownComments: (string | null)[] = [];
const recordingTagger: Tagger = {
  async proposeTags(input: TaggerInput) {
    shownComments.push(input.comment);
    return fakeTagger.proposeTags(input);
  },
};
const handlers: JobHandlers = {
  [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => recordingTagger),
};

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => {
  fakeTaggerControl.reset();
  shownComments.length = 0;
});

afterAll(async () => {
  fakeTaggerControl.reset();
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

const COMMENT = "The Word file lost every heading.";

/** A rating-only report from the seeded attorney, with its job due from `start`. */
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

/** The attorney's late comment, with the job it writes due from `start`. */
async function lateComment(report: Report, comment = COMMENT) {
  const result = await setComment(handle.db, {
    reference: report.reference,
    comment,
    source: "written",
  });
  await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
  return result;
}

/** Uses the Inbox at `now`, the way a request would: runs this report's due jobs. */
const useInbox = (report: Report, now: Date) =>
  runDueJobs(handle.db, handlers, { now, reportId: report.id });

const tagging = async (report: Report) =>
  (await getCardTagging(handle.db, report.reference)) as CardTagging;

/**
 * The report's tag assessment jobs, oldest first. Its one receipt job is not
 * among them, nor its group proposal jobs, which lib/groups covers.
 */
const jobsOf = (report: Report) =>
  handle.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, PROPOSE_TAGS_JOB)))
    .orderBy(asc(jobs.createdAt), asc(jobs.id));

const by = (report: Report, tagId: string) => ({
  reference: report.reference,
  tagId,
  personaId: "triager",
});

/** Still one report in its conversation, and besides assessment jobs only its one receipt job. */
async function expectOneReportAndNoOtherWork(report: Report) {
  const inConversation = await handle.db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.conversationId, report.conversationId as string));
  expect(inConversation).toEqual([{ id: report.id }]);
  const kinds = (
    await handle.db.select({ kind: jobs.kind }).from(jobs).where(eq(jobs.reportId, report.id))
  ).map((job) => job.kind);
  expect(kinds.filter((kind) => !ASSESSMENT_JOB_KINDS.includes(kind))).toEqual([SEND_RECEIPT_JOB]);
}

async function until(condition: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting.");
}

describe("a report's evidence version (real Postgres)", () => {
  it("starts at 1 and increases when a comment arrives, which enqueues a reassessment", async () => {
    const report = await newReport();
    expect(await readEvidenceVersion(handle.db, report.id)).toBe(1);
    expect(await jobsOf(report)).toHaveLength(1);

    const result = await lateComment(report);

    expect(result).toMatchObject({ status: "saved", created: true, report: { evidenceVersion: 2 } });
    expect(await readEvidenceVersion(handle.db, report.id)).toBe(2);
    const written = await jobsOf(report);
    expect(written.map((job) => [job.kind, job.state])).toEqual([
      [PROPOSE_TAGS_JOB, "pending"],
      [PROPOSE_TAGS_JOB, "pending"],
    ]);
  });

  it("does not move, and writes no job, when the same comment is sent again or another is refused", async () => {
    const report = await newReport();
    await lateComment(report);

    expect(await lateComment(report)).toMatchObject({ status: "saved", created: false });
    expect(await lateComment(report, "Something else entirely.")).toMatchObject({
      status: "already_commented",
    });

    expect(await readEvidenceVersion(handle.db, report.id)).toBe(2);
    expect(await jobsOf(report)).toHaveLength(2);
  });

  it("moves for a comment the attorney adds from the conversation, too", async () => {
    const report = await newReport();
    const result = await addComment(handle.db, {
      reference: report.reference,
      conversationId: report.conversationId as string,
      comment: COMMENT,
      basis: "own",
    });
    expect(result).toMatchObject({ status: "saved", created: true });
    expect(await readEvidenceVersion(handle.db, report.id)).toBe(2);
    expect(await jobsOf(report)).toHaveLength(2);
  });

  it("lets a result be stored only while the version it was computed from is current", async () => {
    const report = await newReport();
    const stored: string[] = [];
    const store = (label: string) => async () => {
      stored.push(label);
    };

    expect(
      await storeIfEvidenceCurrent(handle.db, { reportId: report.id, evidenceVersion: 1 }, store("current")),
    ).toBe(true);
    await lateComment(report);
    expect(
      await storeIfEvidenceCurrent(handle.db, { reportId: report.id, evidenceVersion: 1 }, store("stale")),
    ).toBe(false);
    expect(
      await storeIfEvidenceCurrent(handle.db, { reportId: report.id, evidenceVersion: 2 }, store("reassessed")),
    ).toBe(true);
    expect(
      await storeIfEvidenceCurrent(handle.db, { reportId: randomUUID(), evidenceVersion: 1 }, store("no report")),
    ).toBe(false);
    expect(stored).toEqual(["current", "reassessed"]);
  });
});

describe("a late comment, in each ordering (real Postgres, fake tagging model)", () => {
  it("comment while the rating-only job runs: the stale result is discarded and the reassessment stands", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([
      { hold: true, tags: [{ tagId: "slow", reason: "From the rating alone." }] },
      { tags: [{ tagId: "word_export", reason: "The comment is about a Word file." }] },
    ]);

    // The rating-only job has read the evidence and is waiting on the model.
    const ratingOnlyRun = useInbox(report, start);
    await until(() => fakeTaggerControl.holding() === 1);

    // The comment arrives, and its reassessment runs to the end meanwhile.
    await lateComment(report);
    await useInbox(report, after(1));
    expect((await tagging(report)).proposals).toEqual([
      { tagId: "word_export", label: "Word export", reason: "The comment is about a Word file." },
    ]);

    // The model now answers the rating-only job. Its result must not win.
    fakeTaggerControl.release();
    await ratingOnlyRun;

    expect(shownComments).toEqual([null, COMMENT]);
    const section = await tagging(report);
    expect(section.proposals).toEqual([
      { tagId: "word_export", label: "Word export", reason: "The comment is about a Word file." },
    ]);
    expect(section.job).toMatchObject({ state: "done" });
    // Each job recorded the version it read; the first also that it was discarded.
    expect((await jobsOf(report)).map((job) => [job.state, job.payload])).toEqual([
      ["done", { evidenceVersion: 1, discarded: true }],
      ["done", { evidenceVersion: 2, discarded: false }],
    ]);
    expect(await getReportByReference(handle.db, report.reference)).toMatchObject({
      id: report.id,
      comment: COMMENT,
    });
    await expectOneReportAndNoOtherWork(report);
  });

  it("comment before the rating-only job runs: every result is about the comment, on the one report", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([], {
      tags: [{ tagId: "word_export", reason: "The comment is about a Word file." }],
    });

    await lateComment(report);
    await useInbox(report, start);

    // No run saw the rating alone, so nothing stale could be stored.
    expect(shownComments).toEqual([COMMENT, COMMENT]);
    expect((await jobsOf(report)).map((job) => [job.state, job.payload])).toEqual([
      ["done", { evidenceVersion: 2, discarded: false }],
      ["done", { evidenceVersion: 2, discarded: false }],
    ]);
    const section = await tagging(report);
    expect(section.proposals).toEqual([
      { tagId: "word_export", label: "Word export", reason: "The comment is about a Word file." },
    ]);
    expect(section.job).toMatchObject({ state: "done" });
    await expectOneReportAndNoOtherWork(report);
  });

  it("comment after the job finished and a human decided: only undecided proposals are replaced", async () => {
    const report = await newReport();
    fakeTaggerControl.setScript([
      {
        tags: [
          { tagId: "slow", reason: "From the rating alone." },
          { tagId: "praise", reason: "From the rating alone." },
          { tagId: "wrong_answer", reason: "From the rating alone." },
          { tagId: "feature_request", reason: "From the rating alone." },
        ],
      },
      {
        // The reassessment repeats everything a human decided, and adds one.
        tags: [
          { tagId: "slow", reason: "Again." },
          { tagId: "praise", reason: "Again." },
          { tagId: "incomplete_work", reason: "Again." },
          { tagId: "word_export", reason: "The comment is about a Word file." },
        ],
      },
    ]);
    await useInbox(report, start);
    expect((await tagging(report)).proposals.map((proposal) => proposal.tagId)).toEqual([
      "wrong_answer",
      "slow",
      "feature_request",
      "praise",
    ]);

    // A triager approves one, dismisses one, adds one by hand and removes it
    // again, and adds another by hand. Two stay undecided.
    await decideTagProposal(handle.db, { ...by(report, "slow"), decision: "approve" });
    await decideTagProposal(handle.db, { ...by(report, "praise"), decision: "dismiss" });
    await addReportTag(handle.db, by(report, "incomplete_work"));
    await removeReportTag(handle.db, by(report, "incomplete_work"));
    await addReportTag(handle.db, by(report, "lost_formatting"));
    const decided = (await tagging(report)).tags;
    expect(decided.map((tag) => [tag.id, tag.origin])).toEqual([
      ["lost_formatting", "manual"],
      ["slow", "proposal"],
    ]);

    await lateComment(report);
    await useInbox(report, after(60));

    expect(shownComments).toEqual([null, COMMENT]);
    const section = await tagging(report);
    // The approved tag is still approved, by the same person; the hand-added tag stands.
    expect(section.tags).toEqual(decided);
    // The undecided proposals from the rating alone are gone. The dismissed
    // tag is not proposed again, and nor is the tag already approved.
    // The tag she added and took off by hand is not a tag again. It was never
    // an AI proposal, so AI proposing it now is new, and hers to decide.
    expect(section.proposals).toEqual([
      { tagId: "incomplete_work", label: "Incomplete work", reason: "Again." },
      { tagId: "word_export", label: "Word export", reason: "The comment is about a Word file." },
    ]);
    expect(section.job).toMatchObject({ state: "done" });
    expect((await jobsOf(report)).map((job) => job.payload)).toEqual([
      { evidenceVersion: 1, discarded: false },
      { evidenceVersion: 2, discarded: false },
    ]);
    expect(await getReportByReference(handle.db, report.reference)).toMatchObject({
      id: report.id,
      comment: COMMENT,
      evidenceVersion: 2,
    });
    await expectOneReportAndNoOtherWork(report);
  });
});
