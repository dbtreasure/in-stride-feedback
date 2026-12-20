/**
 * The retry schedule for background jobs (ADR 0002): five attempts in total,
 * waits doubling from thirty seconds, then failed. Pure: no database, no clock.
 */

/** Attempts a job gets in total, the first one included. */
export const MAX_ATTEMPTS = 5;

/** The wait after the first failed attempt; each later wait is double the last. */
export const FIRST_RETRY_WAIT_MS = 30_000;

/** The states the triage card shows, plus running while an attempt is claimed. */
export const JOB_STATES = ["pending", "running", "retrying", "done", "failed"] as const;
export type JobState = (typeof JOB_STATES)[number];

/** What happens to a job after an attempt fails. */
export type FailedAttemptOutcome =
  | { state: "retrying"; runAt: Date }
  | { state: "failed" };

/** The part of a job the schedule needs to decide whether it should run. */
export type SchedulableJob = { state: JobState; runAt: Date };

/**
 * Decide what follows a failed attempt. `attempts` counts the attempts made
 * so far, including the one that just failed, so the first failure passes 1.
 */
export function afterFailedAttempt(attempts: number, now: Date): FailedAttemptOutcome {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError(`attempts must be a positive whole number, got ${attempts}`);
  }
  if (attempts >= MAX_ATTEMPTS) return { state: "failed" };
  const wait = FIRST_RETRY_WAIT_MS * 2 ** (attempts - 1);
  return { state: "retrying", runAt: new Date(now.getTime() + wait) };
}

/** A job is due when it is waiting to run and its run time has arrived. */
export function isDue(job: SchedulableJob, now: Date): boolean {
  if (job.state !== "pending" && job.state !== "retrying") return false;
  return job.runAt.getTime() <= now.getTime();
}
