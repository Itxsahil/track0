import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived tokens that sign the browser in to zero-cache. zero-cache
 * passes the token on to /zero/query and /zero/mutate as a Bearer header,
 * and the API checks it there. A token rather than the session cookie,
 * because the session cookie is SameSite=None (the web app and the API can
 * live on different sites), and Zero advises against authenticating its
 * WebSocket with such a cookie.
 */

const VERSION = "z1";
/** An hour: the browser asks for a fresh one well before then. */
export const ZERO_TOKEN_TTL_MS = 60 * 60 * 1000;

interface Payload {
  exp: number;
  sub: string;
}

/** A key just for these tokens, derived from the server's auth secret. */
export function zeroTokenKey(authSecret: string) {
  return createHmac("sha256", authSecret).update("track0-zero-token").digest();
}

function sign(key: Buffer, body: string) {
  return createHmac("sha256", key).update(body).digest("base64url");
}

export function createZeroToken(key: Buffer, userId: string, now = Date.now()) {
  const expiresAt = now + ZERO_TOKEN_TTL_MS;
  const payload: Payload = { sub: userId, exp: expiresAt };
  const body = `${VERSION}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  return { token: `${body}.${sign(key, body)}`, expiresAt };
}

function isPayload(value: unknown): value is Payload {
  return (
    typeof value === "object" &&
    value !== null &&
    "sub" in value &&
    typeof value.sub === "string" &&
    value.sub.length > 0 &&
    "exp" in value &&
    typeof value.exp === "number"
  );
}

/** The user a token was issued to, or null if it's forged or expired. */
export function verifyZeroToken(
  key: Buffer,
  token: string,
  now = Date.now()
): string | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) {
    return null;
  }
  const [version, encoded = "", signature = ""] = parts;
  const expected = Buffer.from(sign(key, `${version}.${encoded}`));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!isPayload(payload) || payload.exp <= now) {
    return null;
  }
  return payload.sub;
}
