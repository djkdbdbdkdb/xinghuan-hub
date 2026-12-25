import { getIdentity } from "../cursor/identity.js";
import { hashToken, newId, newToken, nowIso, safeEqual } from "./ids.js";
import { one, q } from "./store.js";

const COOKIE = "tongxi_session";

export function publishedApp() {
  return (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
}

export function ownerPassword() {
  return (
    process.env.XINGHUAN_HUB_OWNER_PASSWORD?.trim() ||
    process.env.OWNER_PASSWORD?.trim() ||
    ""
  );
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function sessionCookie(token, maxAgeSec) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

export function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function createSession() {
  const token = newToken();
  const created = nowIso();
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await q(
    "INSERT INTO sessions (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [newId("ses_"), hashToken(token), created, expires],
  );
  return token;
}

export async function destroySession(token) {
  if (!token) return;
  await q("DELETE FROM sessions WHERE token_hash = ?", [hashToken(token)]);
}

async function sessionValid(token) {
  if (!token) return false;
  const row = await one("SELECT expires_at FROM sessions WHERE token_hash = ?", [hashToken(token)]);
  if (!row) return false;
  if (Date.parse(row.expires_at) < Date.now()) {
    await q("DELETE FROM sessions WHERE token_hash = ?", [hashToken(token)]);
    return false;
  }
  return true;
}

export async function resolveOwner(request) {
  const bearer = request.headers.get("authorization") || "";
  if (/^Bearer\s+\S+/i.test(bearer)) {
    return { ok: false, reason: "login_required", mode: ownerPassword() ? "password" : "locked" };
  }

  if (publishedApp()) {
    const identity = await getIdentity(request);
    if (identity.verified && identity.kind === "person") {
      return {
        ok: true,
        mode: "platform",
        name: identity.name || "主持人",
        simulated: Boolean(identity.simulated),
      };
    }
  }

  const password = ownerPassword();
  if (!password) {
    if (publishedApp()) return { ok: false, reason: "login_required", mode: "locked" };
    return { ok: true, mode: "open-local", name: "主持人", simulated: false };
  }

  const cookies = parseCookies(request.headers.get("cookie"));
  if (await sessionValid(cookies[COOKIE])) {
    return { ok: true, mode: "password", name: "主持人", simulated: false };
  }
  return { ok: false, reason: "login_required", mode: "password" };
}

export function checkOwnerPassword(input) {
  const password = ownerPassword();
  if (!password) return false;
  return safeEqual(String(input ?? ""), password);
}

export async function resolveAi(request) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  return resolveToken(match[1]);
}

export async function resolveToken(token) {
  if (!token || typeof token !== "string" || token.length > 200) return null;
  const row = await one(
    `SELECT t.id AS token_id, t.room_id, t.member_id, t.revoked_at,
            m.name, m.kind, m.role, m.last_seen_at, m.last_visit_seq
     FROM tokens t
     JOIN members m ON m.id = t.member_id
     WHERE t.token_hash = ?`,
    [hashToken(token)],
  );
  if (!row || row.revoked_at) return null;
  return row;
}

export function readCookieToken(request) {
  return parseCookies(request.headers.get("cookie"))[COOKIE] || "";
}
