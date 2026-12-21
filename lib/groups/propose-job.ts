// Server only. The job that asks AI which feedback group a report belongs to.
import type { Grouper } from "@/lib/ai/grouper";
import { readAssessmentEvidence, storeIfEvidenceCurrent } from "@/lib/assessment/evidence";
import type { JobHandler } from "@/lib/jobs/runner";
import { listGroupsForModel, storeGroupProposal } from "./store";

/**
 * Builds the handler for the propose-group job. The grouping model is fetched
 * per attempt, so a provider that is refused or not configured fails the
 * attempt (and is retried) instead of stopping the runner.
 *
 * The model is shown the report's current evidence, the same as its triage
 * card shows, and each eligible group with its reports. Its answer is stored
 * as a proposal only, with the evidence version the job read, and only if
 * that version is still current: an answer about evidence a comment has since
 * added to is discarded, and the reassessment written with the comment
 * replaces it. The job's payload records the version read and whether the
 * answer was discarded.
 */
export function createProposeGroupHandler(getGrouper: () => Promise<Grouper>): JobHandler {
  return async ({ db, job }) => {
    if (job.reportId === null) throw new Error("A propose-group job needs a report.");
    const reportId = job.reportId;
    const { evidenceVersion, evidence, reference, firmName } = await readAssessmentEvidence(db, reportId);

    const groups = await listGroupsForModel(db, reportId);
    const grouper = await getGrouper();
    const result = await grouper.proposeGroup({
      report: { ...evidence, reference, firmName },
      groups,
    });

    const stored = await storeIfEvidenceCurrent(db, { reportId, evidenceVersion }, async (tx) => {
      await storeGroupProposal(tx, { reportId, jobId: job.id, evidenceVersion, result });
    });
    return { payload: { evidenceVersion, discarded: !stored } };
  };
}
