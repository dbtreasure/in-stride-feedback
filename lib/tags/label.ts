// A tag label as a staff member types it: plain text, never markup. Kept
// apart from the store so the route and the store tidy a label the same way.
import { createHash } from "node:crypto";

/** The longest label a staff member may give a tag, counted after tidying. */
export const MAX_TAG_LABEL_CHARS = 40;

/** What a tag made by a staff member says it means, to staff and to AI. */
export const STAFF_TAG_DESCRIPTION = "Added by staff.";

// Control characters, invisible formatting characters (zero-width, direction
// overrides) and halves of a broken surrogate pair.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}]/u;

/**
 * The label as it is stored: trimmed, with each run of whitespace made one
 * space. Null when it is not text, is empty, is longer than
 * `MAX_TAG_LABEL_CHARS`, or carries characters that cannot be seen.
 */
export function normalizeTagLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const label = raw.replace(/\s+/g, " ").trim().normalize("NFC");
  if (label.length === 0 || UNPRINTABLE.test(label)) return null;
  return [...label].length <= MAX_TAG_LABEL_CHARS ? label : null;
}

/** Two labels are the same tag when their keys are equal: case does not count. */
export function tagLabelKey(label: string): string {
  return label.normalize("NFKC").toLowerCase();
}

/**
 * The id of a tag a staff member makes. It depends only on the label's key,
 * so every spelling of one label asks for the same id and the primary key
 * keeps them to one tag. The `staff_` prefix keeps it clear of the seeded
 * ids; the hash keeps apart labels that would otherwise read alike
 * ("e-filing", "e filing") or have nothing to read at all.
 */
export function staffTagId(label: string): string {
  const key = tagLabelKey(label);
  const slug = key
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_TAG_LABEL_CHARS);
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return slug ? `staff_${slug}_${hash}` : `staff_${hash}`;
}
