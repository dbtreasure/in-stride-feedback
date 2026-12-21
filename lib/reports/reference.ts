// Crockford base32 excludes I, L, O and U. Keep this safe to import in the browser.
export const REFERENCE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const REFERENCE_LENGTH = 8;
export const REFERENCE_SOURCE = `ESQ-[${REFERENCE_ALPHABET}]{${REFERENCE_LENGTH}}`;
export const REFERENCE_PATTERN = new RegExp(`^${REFERENCE_SOURCE}$`);
