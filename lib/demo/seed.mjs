// Writes the demo data into a database. Safe to repeat: every row has a fixed
// id and is updated in place, so nothing is duplicated and reports that point
// at a firm or attorney keep pointing at it.
import { REPORT_TAGS } from "../tags/catalog.mjs";
import { DEMO_FIRMS, DEMO_PERSONAS, demoAttorneys } from "./data.mjs";

/**
 * @param {{ query: (text: string, values?: unknown[]) => Promise<unknown> }} client
 *   A pg client or pool. Pass a client inside a transaction to seed atomically.
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export async function seedDemoData(client, env) {
  for (const firm of DEMO_FIRMS) {
    await client.query(
      `insert into firms (id, name, monthly_recurring_revenue_cents)
       values ($1, $2, $3)
       on conflict (id) do update
         set name = excluded.name,
             monthly_recurring_revenue_cents = excluded.monthly_recurring_revenue_cents`,
      [firm.id, firm.name, firm.monthlyRecurringRevenueCents],
    );
  }
  for (const attorney of demoAttorneys(env)) {
    await client.query(
      `insert into attorneys (id, firm_id, name, email)
       values ($1, $2, $3, $4)
       on conflict (id) do update
         set firm_id = excluded.firm_id, name = excluded.name, email = excluded.email`,
      [attorney.id, attorney.firmId, attorney.name, attorney.email],
    );
  }
  for (const persona of DEMO_PERSONAS) {
    await client.query(
      `insert into personas (id, role, name, attorney_id)
       values ($1, $2, $3, $4)
       on conflict (id) do update
         set role = excluded.role, name = excluded.name, attorney_id = excluded.attorney_id`,
      [persona.id, persona.role, persona.name, persona.attorneyId],
    );
  }
  // The list report tags are chosen from, in the order staff see it. Only the
  // seeded tags are written: a tag a staff member made (id `staff_...`, see
  // lib/tags/label.ts) is never renamed, moved or removed here.
  for (const [position, tag] of REPORT_TAGS.entries()) {
    await client.query(
      `insert into tags (id, label, description, position)
       values ($1, $2, $3, $4)
       on conflict (id) do update
         set label = excluded.label,
             description = excluded.description,
             position = excluded.position`,
      [tag.id, tag.label, tag.description, position],
    );
  }
}
