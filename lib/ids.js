import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

export function newId(prefix = "") {
  return prefix + randomBytes(12).toString("hex");
}

export function newToken() {
  return "tx_" + randomBytes(24).toString("base64url");
}

export function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function nowIso() {
  return new Date().toISOString();
}
