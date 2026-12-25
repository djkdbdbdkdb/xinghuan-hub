import { publishedApp } from "./auth.js";

export const HOSTED_PUBLIC_ORIGIN = "https://xinghuan-hub.apps.grok.bot";

export function normalizeOrigin(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export function publicOrigin(request) {
  const configured = normalizeOrigin(process.env.PUBLIC_URL);
  if (configured) return configured;
  if (publishedApp()) return HOSTED_PUBLIC_ORIGIN;
  try {
    const origin = normalizeOrigin(new URL(request.url).origin);
    if (origin) return origin;
  } catch {
    // Fall through to the local default.
  }
  return "http://127.0.0.1:3000";
}
