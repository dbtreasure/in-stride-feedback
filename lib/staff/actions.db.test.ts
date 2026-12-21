import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { feedbackGroups, reports } from "@/lib/db/schema";
import { listWorkItems, placeWorkItem } from "@/lib/kanban/store";
import { columnOf, reportKey } from "@/lib/kanban/view";
import { actionSchema, applyStaffAction } from "./actions";
import { staffSnapshot } from "./server";

const prefix = randomUUID();
const ids: string[] = [];
let handle: DbHandle;
const triager = findPersona("triager")!;
const owner = findPersona("product_owner")!;
const attorney = findPersona("attorney")!;
beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});
afterAll(async () => {
  await handle.db.delete(reports).where(inArray(reports.id, ids));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, prefix + "%"));
  await handle.close();
});
async function feedback(flag = false) {
  const [row] = await handle.db
    .insert(reports)
    .values({
      reference: "ESQ-" + randomUUID().slice(0, 8).toUpperCase(),
      rating: "not_good",
      conversationId: randomUUID(),
      submissionKey: randomUUID(),
      source: "form",
      potentialUrgency: flag,
    })
    .returning();
  ids.push(row!.id);
  return row!.reference;
}
describe("Shared staff decisions", () => {
  it("opens, flags, confirms, clears and acknowledges once without requiring a group", async () => {
    const db = handle.db,
      reference = await feedback(true),
      key = reportKey(reference);
    const inbox = async () =>
      (await staffSnapshot(db, "product_owner")).reports.find((r) => r.reference === reference)!;
    const item = async () => (await listWorkItems(db, "triager")).find((r) => r.key === key)!;
    expect(columnOf(await item())).toBe("urgent");
    expect(await inbox()).toMatchObject({ acknowledgedBy: null, aiFlagged: true, escalated: false });
    const read = { type: "read" as const, reference, read: true };
    await expect(applyStaffAction(db, attorney, read)).rejects.toThrow();
    await applyStaffAction(db, triager, read);
    await applyStaffAction(db, owner, read);
    expect((await inbox()).acknowledgedBy).toBe(triager.name);
    await applyStaffAction(db, owner, { type: "urgency", key, urgent: true });
    expect(await item()).toMatchObject({ urgent: true, aiFlagged: false });
    await applyStaffAction(db, triager, { type: "stage", key, lane: "not_now" });
    expect(await item()).toMatchObject({ lane: "not_now", urgent: false, aiFlagged: false });
    await applyStaffAction(db, owner, { type: "stage", key, lane: "urgent" });
    expect(columnOf(await item())).toBe("urgent");
    await applyStaffAction(db, owner, { type: "stage", key, lane: "needs_decision" });
    expect(columnOf(await item())).toBe("needs_decision");
    await applyStaffAction(db, triager, { ...read, read: false });
    expect((await inbox()).acknowledgedBy).toBeNull();
    expect(actionSchema.safeParse({ type: "stage", key, lane: "completed" }).success).toBe(false);
  });
  it("counts unique supporters, archives a group and detaches one member without losing any report", async () => {
    const db = handle.db,
      references = await Promise.all([feedback(), feedback(), feedback()]);
    const [a, b] = references as [string, string, string];
    const title = prefix + " three";
    await applyStaffAction(db, owner, { type: "group", title, references });
    const group = async () => (await staffSnapshot(db, "triager")).groups.find((g) => g.title === title)!;
    const key = (await group()).key;
    const board = async () =>
      (await listWorkItems(db, "triager")).filter((i) =>
        i.reports.some((r) => references.includes(r.reference))
      );
    for (const actor of [triager, triager, owner])
      await applyStaffAction(db, actor, { type: "vote", key: reportKey(a), voted: true });
    expect((await board())[0]).toMatchObject({ internalUpvotes: 2, hasVoted: false });
    await applyStaffAction(db, triager, { type: "vote", key, voted: true });
    expect((await board())[0]).toMatchObject({ internalUpvotes: 2, hasVoted: true });
    await applyStaffAction(db, owner, { type: "note", key, body: "Internal note" });
    for (const archived of [true, false]) {
      await applyStaffAction(db, owner, { type: "archive", references, archived });
      expect(await board()).toHaveLength(archived ? 0 : 1);
      expect((await group()).notes[0]?.body).toBe("Internal note");
    }
    await applyStaffAction(db, owner, { type: "archive", references: [a], archived: true });
    expect((await group()).references).toHaveLength(2);
    await applyStaffAction(db, triager, { type: "split", reference: b });
    expect(await board()).toHaveLength(2);
    expect(await placeWorkItem(db, { key, personaId: triager.id, lane: "backlog" })).toEqual({
      status: "not_found",
    });
    await applyStaffAction(db, owner, { type: "archive", references: [a], archived: false });
    expect(await board()).toHaveLength(3);
  });
});
