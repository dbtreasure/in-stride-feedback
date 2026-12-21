// Runs against the real local Postgres inside one transaction that is rolled
// back, so the rehearsal data never stays in a database other tests use.
//
// This checks only that the rehearsal seed labels what it writes. Rehearsal
// groups are preapproved by a script: they are never evidence that the app or
// a model groups anything, and no other test may read them.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedRehearsalGroups } from "./rehearsal-groups.mjs";

let client: pg.Client;

beforeAll(async () => {
  client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
});

afterAll(async () => {
  await client.query("rollback");
  await client.end();
});

describe("rehearsal seed (real Postgres; labelled rehearsal data, proof of nothing)", () => {
  it("marks every group it writes as rehearsal, and repeating it changes nothing", async () => {
    await seedRehearsalGroups(client, {});
    await seedRehearsalGroups(client, {});

    const { rows } = await client.query(
      `select g.title, g.status, g.rehearsal, count(m.report_id)::int as reports
         from feedback_groups g
         left join report_groupings m on m.group_id = g.id
        where g.title like '%(rehearsal)'
        group by g.id
        order by g.title`,
    );
    expect(rows).toEqual([
      { title: "Word download never arrives (rehearsal)", status: "approved", rehearsal: true, reports: 2 },
      { title: "Word headings became body text (rehearsal)", status: "approved", rehearsal: true, reports: 9 },
    ]);
    // It wrote no AI proposal: nothing here came from the job path.
    const proposals = await client.query(
      `select 1 from group_proposals p join reports r on r.id = p.report_id
        where r.reference like 'ESQ-W0RD%'`,
    );
    expect(proposals.rows).toEqual([]);
  });
});
