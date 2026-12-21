// Server only. Every kind of background job the app runs, with its handler.
// To add a kind of work: name it in kinds.ts, write its handler beside the
// code it belongs to, and list it here. The runner needs no change.
import { getGrouper, getTagger } from "@/lib/ai/providers";
import { getEmailConfig } from "@/lib/email/config";
import { getEmailSender } from "@/lib/email/providers";
import { createProposeGroupHandler } from "@/lib/groups/propose-job";
import { createReportCommentHandler } from "@/lib/linear/comment-job";
import { getLinear, linearAvailability } from "@/lib/linear/providers";
import { createSendReceiptHandler } from "@/lib/receipts/send-job";
import { createProposeTagsHandler } from "@/lib/tags/propose-job";
import { LINEAR_REPORT_COMMENT_JOB, PROPOSE_GROUP_JOB, PROPOSE_TAGS_JOB, SEND_RECEIPT_JOB } from "./kinds";
import type { JobHandlers } from "./runner";

type Env = Readonly<Record<string, string | undefined>>;

export function appJobHandlers(env: Env): JobHandlers {
  return {
    // Leave these jobs pending until Linear is configured.
    ...(linearAvailability(env) === "available"
      ? { [LINEAR_REPORT_COMMENT_JOB]: createReportCommentHandler(() => getLinear(env)) }
      : {}),
    [PROPOSE_TAGS_JOB]: createProposeTagsHandler(() => getTagger(env)),
    [PROPOSE_GROUP_JOB]: createProposeGroupHandler(() => getGrouper(env)),
    [SEND_RECEIPT_JOB]: createSendReceiptHandler({
      getSender: () => getEmailSender(env),
      getConfig: () => getEmailConfig(env),
    }),
  };
}
