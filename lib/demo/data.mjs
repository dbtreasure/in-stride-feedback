// Seeded demo data: fictional firms, attorneys and the three demo personas.
// Plain JavaScript so the database scripts can load it without a build step;
// the app imports it too (types in data.d.mts). Everything here is invented.

/** Whole US dollars to cents. */
const usd = (dollars) => dollars * 100;

const firm = (n) => `f1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const attorney = (n) => `a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Eight small firms at $500 a month ($4,000 together), two large ones
// ($30,000 together) and one trial with no paid revenue. The Reach and
// Revenue orderings on the Kanban depend on these numbers.
export const DEMO_FIRMS = [
  { id: firm(1), name: "Northline Legal", monthlyRecurringRevenueCents: usd(0) },
  { id: firm(2), name: "Bell & Reed", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(3), name: "Hale Law", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(4), name: "Aster Legal", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(5), name: "West & Park", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(6), name: "Field Law", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(7), name: "Sage Legal", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(8), name: "Pike & Co", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(9), name: "Barton Law", monthlyRecurringRevenueCents: usd(500) },
  { id: firm(10), name: "Greybridge", monthlyRecurringRevenueCents: usd(18_000) },
  { id: firm(11), name: "Keene Partners", monthlyRecurringRevenueCents: usd(12_000) },
];

/** The attorney the attorney persona acts as. Her address is configured. */
export const DEMO_ATTORNEY_ID = attorney(1);

const PLACEHOLDER_ATTORNEY_EMAIL = "maya.chen@northline-legal.example";

/**
 * The acting attorney's address: the configured test inbox, or a placeholder
 * on a reserved domain when none is configured.
 */
export function demoAttorneyEmail(env) {
  const configured = env.TEST_INBOX_EMAIL?.trim().toLowerCase();
  return configured || PLACEHOLDER_ATTORNEY_EMAIL;
}

/** Every seeded attorney. Addresses other than the first can never receive mail. */
export function demoAttorneys(env) {
  return [
    { id: DEMO_ATTORNEY_ID, firmId: firm(1), name: "Maya Chen", email: demoAttorneyEmail(env) },
    { id: attorney(2), firmId: firm(2), name: "Owen Bell", email: "owen.bell@bell-reed.example" },
    { id: attorney(3), firmId: firm(2), name: "Tessa Reed", email: "tessa.reed@bell-reed.example" },
    { id: attorney(4), firmId: firm(3), name: "Jonah Hale", email: "jonah.hale@hale-law.example" },
    { id: attorney(5), firmId: firm(4), name: "Lucia Ortega", email: "lucia.ortega@aster-legal.example" },
    { id: attorney(6), firmId: firm(5), name: "Daniel Park", email: "daniel.park@west-park.example" },
    { id: attorney(7), firmId: firm(6), name: "Amara Field", email: "amara.field@field-law.example" },
    { id: attorney(8), firmId: firm(7), name: "Nils Sorensen", email: "nils.sorensen@sage-legal.example" },
    { id: attorney(9), firmId: firm(8), name: "Rosa Pike", email: "rosa.pike@pike-co.example" },
    { id: attorney(10), firmId: firm(9), name: "Henry Barton", email: "henry.barton@barton-law.example" },
    { id: attorney(11), firmId: firm(10), name: "Imani Grey", email: "imani.grey@greybridge.example" },
    { id: attorney(12), firmId: firm(11), name: "Simon Keene", email: "simon.keene@keene-partners.example" },
  ];
}

/** The three demo personas, in the order the switcher shows them. */
export const DEMO_PERSONAS = [
  { id: "attorney", role: "attorney", name: "Maya Chen", attorneyId: DEMO_ATTORNEY_ID },
  { id: "triager", role: "triager", name: "Tomas Reyes", attorneyId: null },
  { id: "product_owner", role: "product_owner", name: "Ingrid Solberg", attorneyId: null },
];
