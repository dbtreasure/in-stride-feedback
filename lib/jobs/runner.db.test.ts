// The job runner against the real local Postgres. Every test uses a job kind
// of its own, so it never claims another test's jobs, and removes its rows.
import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import {
  STALE_ATTEMPT_MS,
  enqueueJob,
  getJob,
  retryJob,
  runDueJobs,
  type JobHandler,
} from "./runner";

const MARK = `test-${randomUUID()}`;
let first: DbHandle;
let second: DbHandle;

beforeAll(() => {
  first = connect(process.env.DATABASE_URL);
  second = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  await first.db.delete(jobs).where(like(jobs.kind, `${MARK}%`));
  await first.close();
  await second.close();
});

const newKind = () => `${MARK}:${randomUUID()}`;
const start = new Date("2026-12-20T10:00:00.000Z");
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);
const failing: JobHandler = async () => {
  throw new Error("The provider is down.");
};

describe("background jobs (real Postgres)", () => {
  it("runs a due job once and marks it done", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, payload: { evidenceVersion: 3 }, now: start });
    expect(job).toMatchObject({ state: "pending", attempts: 0, payload: { evidenceVersion: 3 } });

    const seen: unknown[] = [];
    const handlers = {
      [kind]: (async ({ job: running }) => {
        seen.push(running.payload);
      }) satisfies JobHandler,
    };
    expect(await runDueJobs(first.db, handlers, { now: start })).toEqual({ ran: 1 });
    expect(await runDueJobs(first.db, handlers, { now: after(600) })).toEqual({ ran: 0 });

    expect(seen).toEqual([{ evidenceVersion: 3 }]);
    expect(await getJob(first.db, job.id)).toMatchObject({
      state: "done",
      attempts: 1,
      claimedAt: null,
      lastError: null,
    });
  });

  it("retries after 30, 60, 120 and 240 seconds, then fails for good after the fifth attempt", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, now: start });
    const handlers = { [kind]: failing };
    const stateAt = async (now: Date) => {
      const { ran } = await runDueJobs(first.db, handlers, { now });
      const { state, attempts, runAt } = (await getJob(first.db, job.id))!;
      return { ran, state, attempts, runAt: runAt.toISOString() };
    };

    // Attempt 1 at 0s; each wait is double the last: 30, 60, 120, 240 seconds.
    expect(await stateAt(start)).toEqual({ ran: 1, state: "retrying", attempts: 1, runAt: after(30).toISOString() });
    expect(await stateAt(after(29))).toMatchObject({ ran: 0, state: "retrying", attempts: 1 });
    expect(await stateAt(after(30))).toEqual({ ran: 1, state: "retrying", attempts: 2, runAt: after(90).toISOString() });
    expect(await stateAt(after(89))).toMatchObject({ ran: 0, attempts: 2 });
    expect(await stateAt(after(90))).toEqual({ ran: 1, state: "retrying", attempts: 3, runAt: after(210).toISOString() });
    expect(await stateAt(after(210))).toEqual({ ran: 1, state: "retrying", attempts: 4, runAt: after(450).toISOString() });
    expect(await stateAt(after(449))).toMatchObject({ ran: 0, attempts: 4 });
    expect(await stateAt(after(450))).toMatchObject({ ran: 1, state: "failed", attempts: 5 });

    // Failed is final: no later use of the Inbox starts it again.
    expect(await stateAt(after(86_400))).toMatchObject({ ran: 0, state: "failed", attempts: 5 });
    expect((await getJob(first.db, job.id))?.lastError).toBe("The provider is down.");
  });

  it("succeeds on a retry and forgets the earlier error", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, now: start });
    await runDueJobs(first.db, { [kind]: failing }, { now: start });
    await runDueJobs(first.db, { [kind]: async () => {} }, { now: after(30) });

    expect(await getJob(first.db, job.id)).toMatchObject({ state: "done", attempts: 2, lastError: null });
  });

  it("gives a failed job five fresh attempts when retried by hand, and only a failed job", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, now: start });
    const handlers = { [kind]: failing };

    expect(await retryJob(first.db, job.id, { now: start })).toBeNull();

    for (const seconds of [0, 30, 90, 210, 450]) {
      await runDueJobs(first.db, handlers, { now: after(seconds) });
    }
    expect((await getJob(first.db, job.id))?.state).toBe("failed");

    const retried = await retryJob(first.db, job.id, { now: after(1000) });
    expect(retried).toMatchObject({ state: "pending", attempts: 0, lastError: null });
    expect(retried?.runAt.toISOString()).toBe(after(1000).toISOString());

    await runDueJobs(first.db, { [kind]: async () => {} }, { now: after(1000) });
    expect(await getJob(first.db, job.id)).toMatchObject({ state: "done", attempts: 1 });

    expect(await retryJob(first.db, job.id, { now: after(2000) })).toBeNull();
    expect(await retryJob(first.db, randomUUID(), { now: after(2000) })).toBeNull();
  });

  it("lets two runners at once start each job exactly once", async () => {
    const kind = newKind();
    const made = [];
    for (let i = 0; i < 12; i += 1) made.push(await enqueueJob(first.db, { kind, now: start }));

    const starts = new Map<string, number>();
    const handlers = {
      [kind]: (async ({ job }) => {
        starts.set(job.id, (starts.get(job.id) ?? 0) + 1);
        // Long enough for the other runner to look for work meanwhile.
        await new Promise((resolve) => setTimeout(resolve, 5));
      }) satisfies JobHandler,
    };

    const [a, b] = await Promise.all([
      runDueJobs(first.db, handlers, { now: start, limit: 50 }),
      runDueJobs(second.db, handlers, { now: start, limit: 50 }),
    ]);

    expect(a.ran + b.ran).toBe(12);
    expect([...starts.values()]).toEqual(Array.from({ length: 12 }, () => 1));
    expect(new Set(starts.keys())).toEqual(new Set(made.map((job) => job.id)));
  });

  it("gives one job to only one of two runners that ask in the same instant", async () => {
    const kind = newKind();
    let starts = 0;
    const handlers = {
      [kind]: async () => {
        starts += 1;
      },
    };
    for (let round = 0; round < 10; round += 1) {
      await enqueueJob(first.db, { kind, now: start });
      await Promise.all([
        runDueJobs(first.db, handlers, { now: start }),
        runDueJobs(second.db, handlers, { now: start }),
      ]);
    }
    expect(starts).toBe(10);
  });

  it("leaves a job of a kind it has no handler for untouched", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, now: start });

    expect(await runDueJobs(first.db, { [newKind()]: failing }, { now: start })).toEqual({ ran: 0 });
    expect(await getJob(first.db, job.id)).toMatchObject({ state: "pending", attempts: 0 });
  });

  it("only runs the jobs of one report when asked to", async () => {
    const kind = newKind();
    const other = await enqueueJob(first.db, { kind, now: start });
    // No report is involved here, so asking for one report's jobs finds none.
    expect(
      await runDueJobs(first.db, { [kind]: failing }, { now: start, reportId: randomUUID() }),
    ).toEqual({ ran: 0 });
    expect((await getJob(first.db, other.id))?.state).toBe("pending");
  });

  it("takes over an attempt whose runner died, and counts it as an attempt", async () => {
    const kind = newKind();
    const job = await enqueueJob(first.db, { kind, now: start });
    let finish = () => {};
    const stuck = runDueJobs(
      first.db,
      { [kind]: () => new Promise<void>((resolve) => (finish = resolve)) },
      { now: start },
    );
    await expect.poll(async () => (await getJob(second.db, job.id))?.state).toBe("running");

    const handlers = { [kind]: async () => {} };
    const justBefore = new Date(start.getTime() + STALE_ATTEMPT_MS - 1);
    expect(await runDueJobs(second.db, handlers, { now: justBefore })).toEqual({ ran: 0 });
    const stale = new Date(start.getTime() + STALE_ATTEMPT_MS);
    expect(await runDueJobs(second.db, handlers, { now: stale })).toEqual({ ran: 1 });
    expect(await getJob(second.db, job.id)).toMatchObject({ state: "done", attempts: 2 });

    // The first runner finishing late changes nothing.
    finish();
    await stuck;
    expect(await getJob(second.db, job.id)).toMatchObject({ state: "done", attempts: 2 });
  });
});
