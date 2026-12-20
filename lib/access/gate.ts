import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Shared-code access gate for the demo.
 *
 * - `open`: no gate. Only ever chosen for `next dev` with no code set.
 * - `code`: visitors must present the access code once; a cookie remembers it.
 * - `locked`: nobody gets in. This is the fail-closed state for any deployed
 *   or production build where DEMO_ACCESS_CODE is missing or too short.
 */
export type AccessConfig =
  | { mode: "open" }
  | { mode: "code"; code: string }
  | { mode: "locked"; reason: "missing" | "too_short" };

export type AccessDecision = "granted" | "denied" | "locked";

export const ACCESS_COOKIE = "isf_access";
export const ACCESS_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 12;
export const MIN_ACCESS_CODE_LENGTH = 16;

type Env = Readonly<Record<string, string | undefined>>;

export function getAccessConfig(env: Env): AccessConfig {
  const code = env.DEMO_ACCESS_CODE?.trim() ?? "";
  if (code.length >= MIN_ACCESS_CODE_LENGTH) return { mode: "code", code };
  if (code.length > 0) return { mode: "locked", reason: "too_short" };
  // Vercel sets VERCEL on every deployment; NODE_ENV is "development" only
  // under `next dev`. Anything else without a code stays shut.
  if (env.NODE_ENV === "development" && !env.VERCEL) return { mode: "open" };
  return { mode: "locked", reason: "missing" };
}

function digest(key: string, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

/** Cookie value proving the holder knew the code. Changes when the code does. */
export function accessToken(code: string): string {
  return digest(code, "in-stride-feedback:access:v1").toString("hex");
}

function safeEqual(a: string, b: string): boolean {
  // Hash both sides so the comparison is constant-time regardless of length.
  return timingSafeEqual(digest("compare", a), digest("compare", b));
}

export function isCorrectCode(config: AccessConfig, submitted: string): boolean {
  return config.mode === "code" && safeEqual(config.code, submitted.trim());
}

export function decideAccess(
  config: AccessConfig,
  cookieValue: string | undefined,
): AccessDecision {
  if (config.mode === "open") return "granted";
  if (config.mode === "locked") return "locked";
  return cookieValue && safeEqual(accessToken(config.code), cookieValue)
    ? "granted"
    : "denied";
}

/** Reads one cookie from a raw Cookie header. */
export function readCookie(
  header: string | null,
  name: string,
): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}
