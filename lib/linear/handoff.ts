import type { LinearFields } from "./fields";
// Server only. Staff draft issues, confirm creation and follow their status.
// The caller checks the staff role before opening the database.
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  linearDrafts, linearReportLinks, reportGroupings, reports, workItemPlacements,
  type LinearDraft, type LinearDraftStatus,
} from "@/lib/db/schema";
import { listWorkItems, placeWorkItem, setDeliveryLane } from "@/lib/kanban/store";
import {
  groupKey,
  parseWorkItemKey,
  reportKey,
  type BoardLane,
  type DeliveryLane,
  type WorkItem,
} from "@/lib/kanban/view";
import { draftContent } from "./content";
import {
  LinearRejectedError,
  PRIORITY_LABEL,
  isLinearPriority,
  type LinearIssue,
  type LinearPort,
  type LinearPriority,
  type LinearStateType,
} from "./port";

/** The two planned statuses a draft can ask for. */
export type PlannedLane = "backlog" | "to_do";

/** A work item's Linear draft as the product owner sees it. */
export interface DraftView {
  /** The identifier fixed when the draft was made and sent to Linear as the issue's id. */
  id: string;
  itemKey: string;
  /** The work item's own title, which editing the draft does not change. */
  itemTitle: string;
  kind: WorkItem["kind"];
  /** How many original reports stand behind the work item. */
  reports: number;
  /**
   * The owner's wording until the draft is linked. Once linked: the title,
   * description and priority Linear actually holds, from its own answer.
   */
  title: string;
  description: string;
  priority: LinearPriority;
  fields?: LinearFields;
  /**
   * `draft`: never sent. `rejected`: Linear refused, nothing was created.
   * `unconfirmed`: the attempt may have reached Linear; whether an issue
   * exists is not known. Both stay editable. `linked`: Linear returned the issue.
   */
  status: LinearDraftStatus;
  /** The planned status the issue is created in. Null once the item is no longer staged. */
  plannedLane: PlannedLane | null;
  /** What the last attempt came to, in words safe to show. Null for a draft never sent or a linked one. */
  error: string | null;
  /**
   * Only on a linked draft whose issue had already been created when the
   * owner edited it: the owner's edits, which Linear does not hold and which
   * the app did not send. Kept so nothing is lost.
   */
  unapplied: { title: string; description: string; priority: LinearPriority; notice: string } | null;
  /** The Linear issue, only once Linear returned it, and the lane its status put the work item in. */
  issue: { identifier: string; url: string; stateName: string | null; lane: BoardLane | null } | null;
}

/** The product owner's wording of one draft. `plannedLane` restages the work item when given. */
export interface DraftEdit {
  id: string;
  title: string;
  description: string;
  priority: LinearPriority;
  fields?: LinearFields;
  plannedLane?: PlannedLane;
}

const REJECTED = "Not created. Linear refused this issue, so nothing is linked. The draft is unchanged: edit it and try again.";
const UNCONFIRMED =
  "Could not confirm whether this issue was created. Nothing is linked yet. Retry checks Linear first, so a second issue is never made.";
const LOOKUP_FAILED =
  "Linear could not be reached to check whether this issue already exists, so nothing was sent. Retry checks Linear first.";
const NOT_STAGED = "Not created. This work item is no longer staged for Backlog or To do, so nothing was sent to Linear.";

const priorityOf = (value: number | null): LinearPriority => (isLinearPriority(value) ? value : 0);

const isPlanned = (lane: string): lane is PlannedLane => lane === "backlog" || lane === "to_do";

/** The lane a Linear status type stands for. Null when it names none (cancelled, duplicate). */
export function laneForState(type: LinearStateType): DeliveryLane | null {
  switch (type) {
    case "triage":
    case "backlog":
      return "backlog";
    case "unstarted":
      return "to_do";
    case "started":
      return "in_progress";
    case "completed":
      return "completed";
    default:
      return null;
  }
}

type DraftRow = { draft: LinearDraft; reference: string | null };

const keyOf = ({ draft, reference }: DraftRow): string | null =>
  draft.groupId !== null ? groupKey(draft.groupId) : reference ? reportKey(reference) : null;

function view(row: DraftRow, item: WorkItem | undefined): DraftView {
  const { draft } = row;
  return {
    id: draft.id,
    itemKey: keyOf(row) ?? "",
    itemTitle: item?.title ?? draft.title,
    kind: draft.groupId !== null ? "group" : "report",
    reports: item?.counts.reports ?? 0,
    title: draft.title,
    description: draft.description,
    priority: priorityOf(draft.priority),
    fields: draft.fields,
    status: draft.status,
    plannedLane: item && draft.status !== "linked" && isPlanned(item.lane) ? item.lane : null,
    error: draft.status === "draft" ? null : draft.lastError,
    unapplied:
      draft.status === "linked" && draft.unappliedTitle !== null
        ? {
            title: draft.unappliedTitle,
            description: draft.unappliedDescription ?? draft.description,
            priority: priorityOf(draft.unappliedPriority),
            notice: `Created earlier as “${draft.title}” · ${PRIORITY_LABEL[priorityOf(draft.priority)]}. Your later edits were not applied. To change the issue, edit it in Linear.`,
          }
        : null,
    issue:
      draft.status === "linked" && draft.issueIdentifier !== null && draft.issueUrl !== null
        ? {
            identifier: draft.issueIdentifier,
            url: draft.issueUrl,
            stateName: draft.issueStateName,
            lane: item?.lane ?? null,
          }
        : null,
  };
}

async function rowsById(db: Db, ids: readonly string[]): Promise<Map<string, DraftRow>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ draft: linearDrafts, reference: reports.reference })
    .from(linearDrafts)
    .leftJoin(reports, eq(reports.id, linearDrafts.reportId))
    .where(inArray(linearDrafts.id, [...ids]));
  return new Map(rows.map((row) => [row.draft.id, row]));
}

/** The work items as the product owner sees them, drafts included, by key. */
async function ownerItems(db: Db): Promise<Map<string, WorkItem>> {
  return new Map((await listWorkItems(db, "product_owner")).map((item) => [item.key, item]));
}

export interface PreparedDrafts {
  /** One draft per work item asked for that can be handed off, in the order asked. */
  drafts: DraftView[];
  /** The keys that got no draft, including reports already linked through a group. */
  refused: { key: string; reason: "not_found" | "not_staged" | "already_linked" }[];
}

/**
 * The drafts for these work items, made now for any that had none. Making a
 * draft fixes its identifier and words it from the work item's customer
 * evidence. It is saved in In Stride only: nothing is sent to Linear.
 */
export async function prepareDrafts(
  db: Db,
  input: { keys: readonly string[]; personaId: string },
): Promise<PreparedDrafts> {
  const items = await ownerItems(db);
  const prepared: PreparedDrafts = { drafts: [], refused: [] };
  for (const key of new Set(input.keys)) {
    const item = items.get(key);
    const ref = parseWorkItemKey(key);
    if (!item || !ref) {
      prepared.refused.push({ key, reason: "not_found" });
      continue;
    }
    if (!item.linear && !isPlanned(item.lane)) {
      prepared.refused.push({ key, reason: "not_staged" });
      continue;
    }
    const evidence = await db
      .select({ id: reports.id, reference: reports.reference, comment: reports.comment })
      .from(reports)
      .where(inArray(reports.reference, item.reports.map((report) => report.reference)));
    const byReference = new Map(evidence.map((report) => [report.reference, report]));
    const owner =
      ref.kind === "group"
        ? { groupId: ref.groupId, reportId: null }
        : { groupId: null, reportId: byReference.get(ref.reference)?.id ?? null };
    if (owner.groupId === null && owner.reportId === null) {
      prepared.refused.push({ key, reason: "not_found" });
      continue;
    }
    // An inherited issue has no draft of its own on this work item. Only a
    // directly linked draft may be reopened, never a stale unsent draft.
    if (item.linear) {
      const [direct] = await db.select().from(linearDrafts).where(and(
        eq(linearDrafts.status, "linked"),
        owner.groupId ? eq(linearDrafts.groupId, owner.groupId) : eq(linearDrafts.reportId, owner.reportId!),
      ));
      if (direct) prepared.drafts.push(view({ draft: direct, reference: ref.kind === "report" ? ref.reference : null }, item));
      else prepared.refused.push({ key, reason: "already_linked" });
      continue;
    }
    const content = draftContent(
      item,
      item.reports.map((report) => ({
        reference: report.reference,
        comment: byReference.get(report.reference)?.comment ?? null,
      })),
    );
    // A draft that exists is kept as it is: its identifier and the owner's wording.
    await db
      .insert(linearDrafts)
      .values({ ...owner, ...content, createdBy: input.personaId })
      .onConflictDoNothing();
    const [draft] = await db
      .select()
      .from(linearDrafts)
      .where(
        owner.groupId !== null
          ? eq(linearDrafts.groupId, owner.groupId)
          : eq(linearDrafts.reportId, owner.reportId ?? ""),
      );
    if (!draft) {
      prepared.refused.push({ key, reason: "not_found" });
      continue;
    }
    prepared.drafts.push(view({ draft, reference: ref.kind === "report" ? ref.reference : null }, item));
  }
  return prepared;
}

/** Writes the owner's wording to one draft, unless it is linked, and restages its item if asked. */
async function applyEdit(db: Db, row: DraftRow, edit: DraftEdit, personaId: string): Promise<void> {
  if (row.draft.status === "linked") return;
  await db
    .update(linearDrafts)
    .set({
      title: edit.title,
      description: edit.description,
      priority: edit.priority,
      fields: edit.fields,
      updatedAt: sql`now()`,
    })
    .where(sql`${linearDrafts.id} = ${edit.id} and ${linearDrafts.status} <> 'linked'`);
  const key = keyOf(row);
  if (!edit.plannedLane || !key) return;
  // Only a lane the owner actually changed is a placement. Where the item
  // already stands in that lane nothing is written: its saved lane, its
  // ranking and its hand-placed marker stay exactly as they were.
  const item = (await ownerItems(db)).get(key);
  if (item && item.lane !== edit.plannedLane) {
    await placeWorkItem(db, { key, lane: edit.plannedLane, personaId });
  }
}

/** Puts a linked work item in the lane its issue stands for, writing nothing where it is already saved there. */
async function follow(db: Db, key: string, lane: DeliveryLane): Promise<boolean> {
  const item = (await ownerItems(db)).get(key);
  if (item && item.savedLane === lane && !item.draft) return false;
  return (await setDeliveryLane(db, { key, lane })).status === "ok";
}

async function viewsFor(db: Db, ids: readonly string[]): Promise<DraftView[]> {
  const [rows, items] = await Promise.all([rowsById(db, ids), ownerItems(db)]);
  return ids.flatMap((id) => {
    const row = rows.get(id);
    return row ? [view(row, items.get(keyOf(row) ?? ""))] : [];
  });
}

/**
 * Saves the product owner's wording of these drafts in In Stride. Nothing is
 * sent to Linear. A linked draft is left as it is; an unknown id is ignored.
 * Returns the drafts as they now stand.
 */
export async function saveDraftEdits(
  db: Db,
  input: { edits: readonly DraftEdit[]; personaId: string },
): Promise<DraftView[]> {
  const rows = await rowsById(db, input.edits.map((edit) => edit.id));
  for (const edit of input.edits) {
    const row = rows.get(edit.id);
    if (row) await applyEdit(db, row, edit, input.personaId);
  }
  return viewsFor(db, input.edits.map((edit) => edit.id));
}

/** Records what an attempt that did not link came to. A null status leaves the stored state as it was. */
async function markUnlinked(
  db: Db,
  id: string,
  status: "rejected" | "unconfirmed" | null,
  message: string,
): Promise<void> {
  await db
    .update(linearDrafts)
    .set({ ...(status ? { status } : {}), lastError: message, updatedAt: sql`now()` })
    .where(sql`${linearDrafts.id} = ${id} and ${linearDrafts.status} <> 'linked'`);
}

/**
 * Records the issue Linear returned and puts the work item in the lane its
 * status stands for. Linear is the source of truth: the title, description
 * and priority stored are the ones in its answer. `edit` is the owner's
 * wording when it was NOT what created the issue (the issue was found to
 * exist already); where it differs from what Linear holds it is kept apart as
 * unapplied, and never sent.
 */
async function link(
  db: Db,
  id: string,
  key: string,
  issue: LinearIssue,
  planned: PlannedLane | null,
  edit: DraftEdit | null,
): Promise<void> {
  const differs =
    edit !== null &&
    (edit.title !== issue.title || edit.description !== issue.description || edit.priority !== issue.priority);
  await db
    .update(linearDrafts)
    .set({
      status: "linked",
      lastError: issue.relationUnconfirmed || edit?.fields?.relatedId
        ? "Issue created. Check the relationship in Linear before adding it again."
        : null,
      title: issue.title,
      description: issue.description,
      priority: issue.priority,
      unappliedTitle: differs ? edit.title : null,
      unappliedDescription: differs ? edit.description : null,
      unappliedPriority: differs ? edit.priority : null,
      issueIdentifier: issue.identifier,
      issueUrl: issue.url,
      issueStateName: issue.stateName,
      issueStateType: issue.stateType,
      linkedAt: sql`now()`,
      statusCheckedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(linearDrafts.id, id));
  const lane = laneForState(issue.stateType) ?? planned;
  if (lane) await follow(db, key, lane);
}

/**
 * One draft, from confirmation to linked, rejected or unconfirmed. Only one confirmation of
 * a draft runs at a time; a second waits, then finds it linked.
 */
async function confirmOne(
  db: Db,
  linear: LinearPort,
  edit: DraftEdit,
  personaId: string,
  logError: (message: string, error: unknown) => void,
): Promise<void> {
  await db.transaction(async (lock) => {
    // Held until this confirmation is over. Everything else is written
    // outside the transaction, so each step is kept even if a later one throws.
    await lock.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`linear-draft:${edit.id}`}, 0))`);
    const row = (await rowsById(db, [edit.id])).get(edit.id);
    const key = row ? keyOf(row) : null;
    if (!row || !key || row.draft.status === "linked") return;

    // Never a blind retry, and Linear is asked before anything else: an
    // earlier attempt may have created the issue. If it did, the issue is
    // linked as Linear holds it. The owner's later edits are neither sent nor
    // claimed; they are kept apart, marked as not applied.
    if (row.draft.attempts > 0) {
      let existing: LinearIssue | undefined;
      try {
        existing = (await linear.findIssues([edit.id])).find((issue) => issue.id === edit.id);
      } catch (error) {
        logError("[linear] could not look the issue up before retrying", error);
        // Still not known either way: the stored state stands, and so does the draft.
        await applyEdit(db, row, edit, personaId);
        await markUnlinked(db, edit.id, null, LOOKUP_FAILED);
        return;
      }
      if (existing) {
        const staged = (await ownerItems(db)).get(key);
        if (row.draft.fields.relatedId) existing = { ...existing, relationUnconfirmed: true };
        await link(db, edit.id, key, existing, staged && isPlanned(staged.lane) ? staged.lane : null, edit);
        return;
      }
    }

    // No issue exists: the draft as the owner now words it is what gets created.
    await applyEdit(db, row, edit, personaId);
    const item = (await ownerItems(db)).get(key);
    if (item?.linear) {
      await markUnlinked(db, edit.id, "rejected", "This report is already linked to a Linear issue.");
      return;
    }
    if (!item || !isPlanned(item.lane)) {
      await markUnlinked(db, edit.id, "rejected", NOT_STAGED);
      return;
    }
    const planned = item.lane;

    // Counted before the request leaves, so an attempt is known even if this process dies mid-call.
    await db
      .update(linearDrafts)
      .set({ attempts: sql`${linearDrafts.attempts} + 1`, updatedAt: sql`now()` })
      .where(eq(linearDrafts.id, edit.id));
    let issue: LinearIssue;
    try {
      const fields = edit.fields ?? row.draft.fields;
      issue = await linear.createIssue({
        id: edit.id,
        title: edit.title,
        description: edit.description,
        priority: edit.priority,
        status: planned,
        ...(Object.keys(fields).length > 0 ? { fields } : {}),
      });
    } catch (error) {
      if (error instanceof LinearRejectedError) {
        logError("[linear] the issue was refused", error);
        await markUnlinked(db, edit.id, "rejected", REJECTED);
      } else {
        // A timeout or a dropped connection: the request may have reached Linear.
        logError("[linear] creating the issue returned nothing; whether it exists is not known", error);
        await markUnlinked(db, edit.id, "unconfirmed", UNCONFIRMED);
      }
      return;
    }
    await link(db, edit.id, key, issue, planned, null);
  });
}

/**
 * The product owner confirmed these drafts: each is saved as worded, then
 * becomes one Linear issue carrying the draft's identifier as its id. A work
 * item is linked only when Linear returned its issue, and what is stored about
 * the issue is what Linear returned. An attempt Linear refused leaves the
 * draft `rejected`; one whose outcome is unknown leaves it `unconfirmed`.
 * Either keeps its wording and identifier. Confirming again first looks the
 * issue up by that identifier: if it exists it is linked as Linear holds it
 * (later edits are kept as unapplied, and nothing is sent); only if it does
 * not is one created, from the draft as now worded. The app never updates an
 * issue.
 * Returns the drafts as they now stand, in the order given.
 */
export async function confirmDrafts(
  db: Db,
  linear: LinearPort,
  input: {
    edits: readonly DraftEdit[];
    personaId: string;
    logError?: (message: string, error: unknown) => void;
  },
): Promise<DraftView[]> {
  const logError = input.logError ?? (() => {});
  const edits = [...new Map(input.edits.map((edit) => [edit.id, edit])).values()];
  for (const edit of edits) {
    await confirmOne(db, linear, edit, input.personaId, logError);
  }
  return viewsFor(db, edits.map((edit) => edit.id));
}

/**
 * Reads the status of every linked issue from Linear and moves each work item
 * to the lane that status stands for: planned (Backlog, To do), In progress
 * or Completed. An issue Linear no longer returns, or one in a status that
 * names no lane, leaves its item where it was. Throws when Linear cannot be
 * read; see `refreshLinearStatusSafely`.
 */
export async function refreshLinearStatus(
  db: Db,
  linear: LinearPort,
): Promise<{ checked: number; moved: number }> {
  const linked = await db
    .select({
      id: linearDrafts.id,
      reportId: linearDrafts.reportId,
      groupId: linearDrafts.groupId,
      state: linearDrafts.issueStateType,
    })
    .from(linearDrafts)
    .where(eq(linearDrafts.status, "linked"));
  if (linked.length === 0) return { checked: 0, moved: 0 };
  const issues = new Map(
    (await linear.findIssues(linked.map(({ id }) => id))).map((issue) => [issue.id, issue]),
  );
  let moved = 0;
  for (const draft of linked) {
    const issue = issues.get(draft.id);
    if (!issue) continue;
    // Keep the draft locked until its current cards have moved. A concurrent
    // grouping or split then sees the new lane when it copies a placement.
    moved += await db.transaction(async (tx) => {
      await tx
        .update(linearDrafts)
        .set({
          title: issue.title,
          description: issue.description,
          priority: issue.priority,
          issueIdentifier: issue.identifier,
          issueUrl: issue.url,
          issueStateName: issue.stateName,
          issueStateType: issue.stateType,
          statusCheckedAt: sql`now()`,
        })
        .where(eq(linearDrafts.id, draft.id));
      const lane = laneForState(issue.stateType);
      if (lane === null || draft.state === issue.stateType) return 0;

      // One issue can cover several current groups and standalone reports.
      const members = tx.$with("members").as(
        tx.select({ id: reports.id, groupId: reportGroupings.groupId })
          .from(reports)
          .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
          .where(or(
            draft.reportId ? eq(reports.id, draft.reportId) : undefined,
            draft.groupId ? eq(reportGroupings.groupId, draft.groupId) : undefined,
            inArray(reports.id, tx.select({ id: linearReportLinks.reportId }).from(linearReportLinks)
              .where(eq(linearReportLinks.draftId, draft.id))),
          )),
      );
      const updated = await tx.with(members).update(workItemPlacements)
        .set({ savedLane: lane, draftLane: null, updatedAt: sql`now()` })
        .where(and(
          or(
            inArray(workItemPlacements.reportId, tx.select({ id: members.id }).from(members)
              .where(isNull(members.groupId))),
            inArray(workItemPlacements.groupId, tx.select({ id: members.groupId }).from(members)),
          ),
          or(
            sql`${workItemPlacements.savedLane} is distinct from ${lane}`,
            sql`${workItemPlacements.draftLane} is not null`,
          ),
        ))
        .returning({ id: workItemPlacements.id });
      return updated.length;
    });
  }
  return { checked: linked.length, moved };
}

export type RefreshOutcome =
  /** Linear was read and the lanes follow it. */
  | "refreshed"
  /** Linear could not be read, or is not configured. The board shows what it last knew. */
  | "failed"
  /** Linear had not answered in time. The board shows what it last knew; the read may still land. */
  | "timed_out";

/**
 * The refresh the board runs when it opens. It never throws and never waits
 * longer than `timeoutMs`: with Linear slow, unreachable or not configured
 * the board opens all the same, at the last status it knew.
 */
export async function refreshLinearStatusSafely(
  db: Db,
  getLinear: () => Promise<LinearPort>,
  options: { timeoutMs?: number; logError?: (message: string, error: unknown) => void } = {},
): Promise<RefreshOutcome> {
  const work = (async (): Promise<RefreshOutcome> => {
    try {
      const [anyLinked] = await db
        .select({ id: linearDrafts.id })
        .from(linearDrafts)
        .where(eq(linearDrafts.status, "linked"))
        .limit(1);
      // With nothing linked there is nothing to ask, so no adapter is needed.
      if (!anyLinked) return "refreshed";
      await refreshLinearStatus(db, await getLinear());
      return "refreshed";
    } catch (error) {
      options.logError?.("[linear] status could not be refreshed", error);
      return "failed";
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RefreshOutcome>((resolve) => {
    timer = setTimeout(() => resolve("timed_out"), options.timeoutMs ?? 2500);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
