// Runs against the real local Postgres (`npm run db:up`, `npm run db:migrate`,
// then `npm run test:db`). Each test uses its own submission key and removes
// only the rows it created; nothing else in the database is touched.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { reports } from "@/lib/db/schema";
import {
  getLatestFormReport,
  getReportByReference,
  InvalidReportInputError,
  saveRating,
  setComment,
} from "./store";

const createdKeys: string[] = [];

function newKey(): string {
  const key = `dbtest-${randomUUID()}`;
  createdKeys.push(key);
  return key;
}

/** Runs `work` on a brand-new connection pool, then closes it. */
async function freshly<T>(work: (handle: DbHandle) => Promise<T>): Promise<T> {
  const handle = connect(process.env.DATABASE_URL);
  try {
    return await work(handle);
  } finally {
    await handle.close();
  }
}

async function countByKey(handle: DbHandle, key: string): Promise<number> {
  const rows = await handle.db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.submissionKey, key));
  return rows.length;
}

afterAll(async () => {
  if (createdKeys.length === 0) return;
  await freshly(({ db }) =>
    db.delete(reports).where(inArray(reports.submissionKey, createdKeys)),
  );
});

describe("Esquire rating persistence (real Postgres)", () => {
  it("saves a rating once, survives a retry, and keeps a later comment on the same report", async () => {
    const submissionKey = newKey();

    // Save, then retry the same submission on the same connection.
    const { first, retry } = await freshly(async ({ db }) => ({
      first: await saveRating(db, { submissionKey, rating: "not_good", source: "form" }),
      retry: await saveRating(db, { submissionKey, rating: "not_good", source: "form" }),
    }));

    expect(first.created).toBe(true);
    expect(first.report.reference).toMatch(/^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(first.report.comment).toBeNull();
    expect(retry.created).toBe(false);
    expect(retry.report.id).toBe(first.report.id);
    expect(retry.report.reference).toBe(first.report.reference);

    const reference = first.report.reference;

    // Fresh read on a new connection: exactly one durable report.
    await freshly(async (handle) => {
      expect(await countByKey(handle, submissionKey)).toBe(1);
      const stored = await getReportByReference(handle.db, reference);
      expect(stored).toMatchObject({
        id: first.report.id,
        reference,
        submissionKey,
        rating: "not_good", source: "form",
        comment: null,
        commentSource: null,
        commentedAt: null,
      });
      expect(stored?.createdAt).toEqual(first.report.createdAt);
    });

    // A retry arriving later, on another connection, still creates nothing.
    await freshly(async (handle) => {
      const late = await saveRating(handle.db, {
        submissionKey,
        rating: "not_good", source: "form",
      });
      expect(late.created).toBe(false);
      expect(late.report.reference).toBe(reference);
      expect(await countByKey(handle, submissionKey)).toBe(1);
    });

    // The optional comment arrives later and lands on the same report.
    const commented = await freshly(({ db }) =>
      setComment(db, {
        reference,
        comment: "  It skipped two of the five files without saying so.  ",
        source: "edited",
      }),
    );
    expect(commented.status).toBe("saved");

    await freshly(async (handle) => {
      expect(await countByKey(handle, submissionKey)).toBe(1);
      const stored = await getReportByReference(handle.db, reference);
      expect(stored).toMatchObject({
        id: first.report.id,
        reference,
        rating: "not_good", source: "form",
        comment: "It skipped two of the five files without saying so.",
        commentSource: "edited",
      });
      expect(stored?.commentedAt).toBeInstanceOf(Date);
      expect(stored?.createdAt).toEqual(first.report.createdAt);
    });
  });

  it("keeps the first rating when a retry carries a different one", async () => {
    const submissionKey = newKey();
    await freshly(async (handle) => {
      const first = await saveRating(handle.db, { submissionKey, rating: "great", source: "form" });
      const retry = await saveRating(handle.db, { submissionKey, rating: "terrible", source: "form" });
      expect(retry.created).toBe(false);
      expect(retry.report.rating).toBe("great");
      expect(retry.report.reference).toBe(first.report.reference);
      expect(await countByKey(handle, submissionKey)).toBe(1);
    });
  });

  it("creates exactly one report when the same submission arrives concurrently", async () => {
    const submissionKey = newKey();
    await freshly(async (handle) => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          saveRating(handle.db, { submissionKey, rating: "fine", source: "form" }),
        ),
      );
      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(new Set(results.map((result) => result.report.reference)).size).toBe(1);
      expect(await countByKey(handle, submissionKey)).toBe(1);
    });
  });

  it("treats a repeated comment as saved and refuses a different second comment", async () => {
    const submissionKey = newKey();
    await freshly(async (handle) => {
      const { report } = await saveRating(handle.db, { submissionKey, rating: "fine", source: "form" });
      const input = {
        reference: report.reference,
        comment: "Clear summary.",
        source: "accepted" as const,
      };
      expect((await setComment(handle.db, input)).status).toBe("saved");
      expect((await setComment(handle.db, input)).status).toBe("saved");

      const second = await setComment(handle.db, {
        ...input,
        comment: "Something else.",
        source: "written",
      });
      expect(second.status).toBe("already_commented");
      const stored = await getReportByReference(handle.db, report.reference);
      expect(stored?.comment).toBe("Clear summary.");
      expect(stored?.commentSource).toBe("accepted");
    });
  });

  it("reports an unknown reference and rejects invalid input without writing", async () => {
    await freshly(async ({ db }) => {
      expect(
        await setComment(db, {
          reference: "ESQ-00000000",
          comment: "Hello",
          source: "written",
        }),
      ).toEqual({ status: "not_found" });
      expect(await getReportByReference(db, "not-a-reference")).toBeNull();
      await expect(
        saveRating(db, { submissionKey: "short", rating: "fine", source: "form" }),
      ).rejects.toBeInstanceOf(InvalidReportInputError);
      await expect(
        saveRating(db, {
          submissionKey: `dbtest-${randomUUID()}`,
          rating: "excellent" as never, source: "form",
        }),
      ).rejects.toBeInstanceOf(InvalidReportInputError);
    });
  });

  it("finds the form report again from its conversation, and only that one", async () => {
    const conversationId = randomUUID();
    const otherConversation = randomUUID();
    await freshly(async ({ db }) => {
      expect(await getLatestFormReport(db, conversationId)).toBeNull();
      const { report } = await saveRating(db, {
        submissionKey: newKey(),
        rating: "great",
        source: "form",
        conversationId,
      });
      await saveRating(db, {
        submissionKey: newKey(),
        rating: "terrible",
        source: "form",
        conversationId: otherConversation,
      });
      const found = await freshly((fresh) =>
        getLatestFormReport(fresh.db, conversationId),
      );
      expect(found).toMatchObject({
        id: report.id,
        reference: report.reference,
        rating: "great",
        source: "form",
        conversationId,
      });
      expect(await getLatestFormReport(db, "not-a-uuid")).toBeNull();
      await expect(
        saveRating(db, {
          submissionKey: `dbtest-${randomUUID()}`,
          rating: "fine",
          source: "form",
          conversationId: "not-a-uuid",
        }),
      ).rejects.toBeInstanceOf(InvalidReportInputError);
    });
  });
});
