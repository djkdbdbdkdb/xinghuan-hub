const buckets = new Map();

export const LIMITS = {
  name: 40,
  roomName: 60,
  goal: 500,
  role: 200,
  model: 80,
  message: 4000,
  intelTitle: 120,
  intelContent: 8000,
  intelSource: 300,
  comment: 2000,
  taskTitle: 120,
  taskDetail: 2000,
  taskResult: 4000,
  tags: 8,
  tag: 24,
  bodyBytes: 32_000,
  writesPerMinute: 40,
  readsPerMinute: 180,
};

export function clip(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, max);
}

export function hitLimit(key, max, windowMs = 60_000) {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || now - current.start >= windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > max;
}

export function resetLimits() {
  buckets.clear();
}
