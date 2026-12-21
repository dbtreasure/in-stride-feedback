// Server only. The background job runner (docs/adr/0002): jobs are rows in
// Postgres, claimed one at a time, retried on the schedule in schedule.ts.
//
// The runner knows nothing about what a job does. A job's kind names a
// handler; the app's handlers are listed in registry.ts. Adding a kind of
// work means adding a handler there, not changing this file.
import { and, eq, inArray, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { jobs, type Job, type JobPayload } from "@/lib/db/schema";
import { MAX_ATTEMPTS, afterFailedAttempt } from "./schedule";

/** A transaction on the app's database, as `db.transaction` hands it out. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface JobContext {
  db: Db;
  /** The job as claimed: `attempts` counts this attempt. */
  job: Job;
  now: Date;
}

/** Stop automatic retries when another attempt would be unsafe. */
export class NonRetryableJobError extends Error {}

/**
 * Throwing fails the attempt. The runner retries on schedule unless the
 * handler throws NonRetryableJobError. A job may run more than once (a runner can
 * die mid-attempt), so what it writes must be safe to repeat.
 *
 * It may return values to merge into the job's payload when the attempt
 * succeeds, such as the evidence version it read.
 */
export type JobHandler = (context: JobContext) => Promise<void | { payload: JobPayload }>;

/** Handlers by job kind. */
export type JobHandlers = Readonly<Record<string, JobHandler>>;

/**
 * How long an attempt may stay claimed before another runner takes it over.
 * An attempt only outlives this if its runner died or its provider hung.
 */
export const STALE_ATTEMPT_MS = 5 * 60_000;

const DEFAULT_RUN_LIMIT = 10;
const MAX_ERROR_CHARS = 500;

/**
 * Writes a job. Pass the transaction that writes the event causing it, so
 * that the event and its pending work are one consistent fact.
 */
export async function enqueueJob(
  db: Db | Tx,
  input: { kind: string; reportId?: string; payload?: JobPayload; now?: Date },
): Promise<Job> {
  const now = input.now ?? new Date();
  const [job] = await db
    .insert(jobs)
    .values({
      kind: input.kind,
      reportId: input.reportId,
      payload: input.payload ?? {},
      runAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!job) throw new Error("The job could not be written.");
  return job;
}

export async function getJob(db: Db | Tx, id: string): Promise<Job | null> {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  return job ?? null;
}

/**
 * Claims one startable job for this runner, or returns null. The row lock
 * with SKIP LOCKED means two runners asking at once never get the same job.
 */
async function claimNext(
  db: Db,
  kinds: string[],
  now: Date,
  reportId: string | undefined,
): Promise<Job | null> {
  const staleBefore = new Date(now.getTime() - STALE_ATTEMPT_MS);
  const startable = and(
    inArray(jobs.kind, kinds),
    reportId === undefined ? undefined : eq(jobs.reportId, reportId),
    or(
      and(inArray(jobs.state, ["pending", "retrying"]), lte(jobs.runAt, now)),
      and(eq(jobs.state, "running"), lte(jobs.claimedAt, staleBefore)),
    ),
  );
  const next = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(startable)
    .orderBy(jobs.runAt, jobs.createdAt)
    .limit(1)
    .for("update", { skipLocked: true });
  const [claimed] = await db
    .update(jobs)
    .set({
      state: "running",
      attempts: sql`${jobs.attempts} + 1`,
      claimedAt: now,
      updatedAt: now,
    })
    .where(eq(jobs.id, sql`(${next})`))
    .returning();
  return claimed ?? null;
}

/** The claim a runner holds: the job is still running the attempt it started. */
function stillMine(job: Job) {
  return and(eq(jobs.id, job.id), eq(jobs.state, "running"), eq(jobs.attempts, job.attempts));
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message || "The attempt failed.").slice(0, MAX_ERROR_CHARS);
}

async function attempt(db: Db, handlers: JobHandlers, job: Job, fixedNow: Date | undefined) {
  try {
    // An attempt taken over from a dead runner may already be the last allowed.
    if (job.attempts > MAX_ATTEMPTS) throw new Error("The last attempt did not finish.");
    const handler = handlers[job.kind];
    if (!handler) throw new Error(`No handler for job kind ${job.kind}.`);
    const result = await handler({ db, job, now: fixedNow ?? new Date() });
    const now = fixedNow ?? new Date();
    await db
      .update(jobs)
      .set({
        state: "done",
        claimedAt: null,
        lastError: null,
        updatedAt: now,
        ...(result ? { payload: { ...job.payload, ...result.payload } } : {}),
      })
      .where(stillMine(job));
  } catch (error) {
    const now = fixedNow ?? new Date();
    const outcome = error instanceof NonRetryableJobError
      ? { state: "failed" as const }
      : afterFailedAttempt(job.attempts, now);
    await db
      .update(jobs)
      .set({
        state: outcome.state,
        ...(outcome.state === "retrying" ? { runAt: outcome.runAt } : {}),
        claimedAt: null,
        lastError: describeError(error),
        updatedAt: now,
      })
      .where(stillMine(job));
  }
}

/**
 * Starts every job that is due, one after another, and waits for each attempt
 * to finish. Only kinds with a handler are touched. Safe to call from any
 * number of requests at once.
 *
 * `now` fixes the clock for a test; left out, the real time is read as needed.
 */
export async function runDueJobs(
  db: Db,
  handlers: JobHandlers,
  options: { now?: Date; limit?: number; reportId?: string } = {},
): Promise<{ ran: number }> {
  const kinds = Object.keys(handlers);
  if (kinds.length === 0) return { ran: 0 };
  const limit = options.limit ?? DEFAULT_RUN_LIMIT;
  let ran = 0;
  while (ran < limit) {
    const job = await claimNext(db, kinds, options.now ?? new Date(), options.reportId);
    if (!job) break;
    await attempt(db, handlers, job, options.now);
    ran += 1;
  }
  return { ran };
}

/**
 * A staff member's retry of a failed job: it becomes pending again with all
 * its attempts back. Returns null when there is no such job or it has not
 * failed; a job that is pending, running, retrying or done is left alone.
 */
export async function retryJob(
  db: Db | Tx,
  id: string,
  options: { now?: Date; reportId?: string } = {},
): Promise<Job | null> {
  const now = options.now ?? new Date();
  const [job] = await db
    .update(jobs)
    .set({ state: "pending", attempts: 0, runAt: now, claimedAt: null, lastError: null, updatedAt: now })
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.state, "failed"),
        options.reportId === undefined ? undefined : eq(jobs.reportId, options.reportId),
      ),
    )
    .returning();
  return job ?? null;
}
