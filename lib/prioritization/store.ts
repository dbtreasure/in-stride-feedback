// Server only. Saving what the product owner reviewed: a previewed
// prioritization profile's placements and order, and the draft placements made
// by hand. A preview itself is never written anywhere (lib/prioritization/
// profiles.ts computes it from the board), so there is nothing here to undo
// when the owner looks at a profile and walks away.
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { workItemPlacements, workItemRankings } from "@/lib/db/schema";
import {
  confirmDraftPlacements,
  listWorkItems,
  ownerOf,
  placementFor,
} from "@/lib/kanban/store";
import {
  pendingChanges,
  previewProfile,
  type Profile,
  type ProposedLane,
} from "./profiles";

export type SaveChangesResult =
  /** Saved. `saved` counts the changes that were pending. */
  | { status: "ok"; saved: number }
  /** The board changed since the preview was reviewed: nothing was saved. */
  | { status: "stale" };

/**
 * Saves the product owner's pending changes. The caller has checked that the
 * persona is the product owner.
 *
 * With a profile, its placements are worked out again from the board as it
 * stands and saved only if they are the ones the owner reviewed (`expected`,
 * in the profile's order): each proposed item is confirmed in its lane, for
 * every staff member to see, with its position. Items the owner placed by
 * hand, and items whose lane follows delivery status, are not touched by the
 * profile. Then every draft placement the owner made by hand is confirmed
 * where it is. Nothing leaves the app: no issue is created anywhere.
 */
export async function saveChanges(
  db: Db,
  input: {
    profile: Profile | null;
    expected: readonly { item: string; lane: ProposedLane }[];
    personaId: string;
  },
): Promise<SaveChangesResult> {
  const items = await listWorkItems(db, "product_owner");
  const proposals = input.profile === null ? [] : previewProfile(items, input.profile);
  const reviewed =
    proposals.length === input.expected.length &&
    proposals.every((proposal, index) => {
      const expected = input.expected[index];
      return expected?.item === proposal.key && expected.lane === proposal.lane;
    });
  if (!reviewed) return { status: "stale" };
  const pending = pendingChanges(items, proposals);

  await db.transaction(async (tx) => {
    for (const proposal of proposals) {
      const owner = await ownerOf(tx, proposal.key);
      if (owner === null) continue;
      const existing = await placementFor(tx, owner);
      if (existing) {
        await tx
          .update(workItemPlacements)
          .set({
            savedLane: proposal.lane,
            draftLane: null,
            placedBy: input.personaId,
            updatedAt: sql`now()`,
          })
          .where(eq(workItemPlacements.id, existing.id));
      } else {
        await tx
          .insert(workItemPlacements)
          .values({ ...owner, savedLane: proposal.lane, placedBy: input.personaId });
      }
      await tx
        .delete(workItemRankings)
        .where(
          owner.groupId !== null
            ? eq(workItemRankings.groupId, owner.groupId)
            : eq(workItemRankings.reportId, owner.reportId),
        );
      await tx.insert(workItemRankings).values({
        ...owner,
        profile: proposal.profile,
        position: proposal.position,
        appliedBy: input.personaId,
      });
    }
  });
  await confirmDraftPlacements(
    db,
    items.filter((item) => item.draft).map((item) => item.key),
  );
  return { status: "ok", saved: pending.length };
}
