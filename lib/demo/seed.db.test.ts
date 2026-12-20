// Runs against the real local Postgres. Everything happens inside one
// transaction that is rolled back, so the database is left as it was.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDemoData } from "./seed.mjs";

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

async function rows<Row extends pg.QueryResultRow>(text: string): Promise<Row[]> {
  return (await client.query<Row>(text)).rows;
}

describe("demo seed (real Postgres)", () => {
  it("seeds firms with revenue, attorneys and the three personas, and repeating it changes nothing", async () => {
    const env = { TEST_INBOX_EMAIL: " Test.Inbox@Example.test " };
    await seedDemoData(client, env);
    await seedDemoData(client, env);

    // The numbers the Reach and Revenue orderings are built on.
    expect(
      await rows(
        `select count(*)::int as firms,
                count(*) filter (where monthly_recurring_revenue_cents = 50000)::int as small,
                sum(monthly_recurring_revenue_cents)::int as total
           from firms`,
      ),
    ).toEqual([{ firms: 11, small: 8, total: 3_400_000 }]);
    expect(
      await rows(
        `select name, monthly_recurring_revenue_cents as cents from firms
          where name in ('Greybridge', 'Keene Partners', 'Northline Legal') order by name`,
      ),
    ).toEqual([
      { name: "Greybridge", cents: 1_800_000 },
      { name: "Keene Partners", cents: 1_200_000 },
      { name: "Northline Legal", cents: 0 },
    ]);

    expect(await rows("select count(*)::int as attorneys from attorneys")).toEqual([
      { attorneys: 12 },
    ]);

    // The acting attorney carries the configured address, in lower case.
    expect(
      await rows(
        `select p.id, p.role, p.name, a.email, f.name as firm
           from personas p
           left join attorneys a on a.id = p.attorney_id
           left join firms f on f.id = a.firm_id
          order by p.id`,
      ),
    ).toEqual([
      { id: "attorney", role: "attorney", name: "Maya Chen", email: "test.inbox@example.test", firm: "Northline Legal" },
      { id: "product_owner", role: "product_owner", name: "Ingrid Solberg", email: null, firm: null },
      { id: "triager", role: "triager", name: "Tomas Reyes", email: null, firm: null },
    ]);
  });

  it("uses a placeholder address on a reserved domain when no test inbox is configured", async () => {
    await seedDemoData(client, {});
    expect(
      await rows(
        "select email from attorneys a join personas p on p.attorney_id = a.id",
      ),
    ).toEqual([{ email: "maya.chen@northline-legal.example" }]);
  });
});
