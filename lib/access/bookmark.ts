/**
 * The demo bookmark: `https://<host>/#demoCode=<percent-encoded-code>`.
 *
 * The code travels in the URL fragment only, because a fragment is never sent
 * to a server: it is in no request line, log or Referer header. This module
 * is the pure part: it finds the parameter in a fragment and says what the
 * fragment looks like without it. It never logs or stores anything.
 */

const PARAMETER = "democode";

export type Bookmark =
  | { found: false }
  | {
      found: true;
      /** The decoded code, or null when it is empty or not validly encoded. */
      code: string | null;
      /** The fragment with the parameter removed: "" or "#...". */
      hash: string;
    };

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Reads a `location.hash`. The fragment is a list of `&`-separated parts;
 * every part named `demoCode` is removed and the first one is the code.
 * A plus sign is a plus sign: only percent-encoding is decoded.
 */
export function readBookmark(hash: string): Bookmark {
  const parts = hash.replace(/^#/, "").split("&");
  const kept: string[] = [];
  let value: string | undefined;

  for (const part of parts) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? part : part.slice(0, separator);
    if (decode(name)?.toLowerCase() !== PARAMETER) {
      kept.push(part);
      continue;
    }
    value ??= separator < 0 ? "" : part.slice(separator + 1);
  }

  if (value === undefined) return { found: false };
  const code = decode(value);
  return {
    found: true,
    code: code !== null && code.trim() !== "" ? code : null,
    hash: kept.some((part) => part !== "") ? `#${kept.join("&")}` : "",
  };
}
