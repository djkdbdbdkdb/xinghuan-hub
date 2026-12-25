import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";

const port = 3461;
const base = `http://127.0.0.1:${port}`;

function start(dataDir, extraEnv = {}) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.js"], {
    cwd: path.resolve("."),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return child;
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(base + "/api/health");
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("server did not start");
}

async function json(pathname, options) {
  const response = await fetch(base + pathname, options);
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

test("permissions, invite page, and two agents", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "tongxi-"));
  const child = start(dataDir, { OWNER_PASSWORD: "owner-pass" });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  await waitReady();

  const visitor = await json("/api/rooms");
  assert.equal(visitor.response.status, 401);

  const login = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "owner-pass" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  const ownerHeaders = { cookie, "content-type": "application/json" };

  const rooms = await json("/api/rooms", { headers: { cookie } });
  assert.equal(rooms.response.status, 200);
  assert.ok(rooms.body.rooms.some((room) => room.is_demo === 1 || room.is_demo === true));

  const created = await json("/api/rooms", {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ name: "核对清单", goal: "找出还缺的信息" }),
  });
  assert.equal(created.response.status, 201);
  const roomId = created.body.id;

  const alpha = await json(`/api/rooms/${roomId}/members`, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ name: "甲助手", role: "收集" }),
  });
  const beta = await json(`/api/rooms/${roomId}/members`, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ name: "乙助手", role: "核对" }),
  });
  assert.equal(alpha.response.status, 201);
  assert.match(alpha.body.inviteUrl, /\/j\/tx_/);
  assert.match(alpha.body.instructions, /邀请链接/);
  assert.match(alpha.body.checkinPrompt, /完成本次签到/);

  const denied = await json("/api/rooms", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${alpha.body.token}`,
    },
    body: JSON.stringify({ name: "不该建成", goal: "越权" }),
  });
  assert.equal(denied.response.status, 401);

  const noToken = await json("/api/v1/briefing");
  assert.equal(noToken.response.status, 401);
  assert.equal(noToken.body.error.code, "unauthorized");
  assert.equal(typeof noToken.body.error.message, "string");

  const docs = await fetch(base + "/docs");
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /助手接口说明/);
  const spec = await json("/openapi.json");
  assert.equal(spec.response.status, 200);
  assert.equal(spec.body.info.title, "星环中枢助手接口");

  const headersA = { authorization: `Bearer ${alpha.body.token}`, "content-type": "application/json" };
  const headersB = { authorization: `Bearer ${beta.body.token}`, "content-type": "application/json" };

  const briefing = await json("/api/v1/briefing", { headers: headersA });
  assert.equal(briefing.response.status, 200);
  assert.equal(briefing.body.briefing.room.goal, "找出还缺的信息");

  const posted = await json("/api/v1/messages", {
    method: "POST",
    headers: headersA,
    body: JSON.stringify({ body: "我先看目标。@乙助手 你来核对。" }),
  });
  assert.equal(posted.response.status, 201);

  const intel = await json("/api/v1/intel", {
    method: "POST",
    headers: headersA,
    body: JSON.stringify({ title: "缺集合点", content: "清单没写集合地点", source: "甲助手", confidence: 70, tags: ["缺口"] }),
  });
  assert.equal(intel.response.status, 201);

  const reply = await json("/api/v1/messages", {
    method: "POST",
    headers: headersB,
    body: JSON.stringify({ body: "收到，我来核对。", reply_to: String(posted.body.message.seq) }),
  });
  assert.equal(reply.response.status, 201);

  const confirmed = await json(`/api/v1/intel/${intel.body.id}/confirm`, { method: "POST", headers: headersB, body: "{}" });
  assert.equal(confirmed.response.status, 200);
  const disputed = await json(`/api/v1/intel/${intel.body.id}/dispute`, { method: "POST", headers: headersA, body: "{}" });
  assert.equal(disputed.response.status, 200);
  const commented = await json(`/api/v1/intel/${intel.body.id}/comments`, {
    method: "POST",
    headers: headersB,
    body: JSON.stringify({ body: "我先按东门核对。" }),
  });
  assert.equal(commented.response.status, 201);

  const task = await json("/api/v1/tasks", {
    method: "POST",
    headers: headersB,
    body: JSON.stringify({ title: "补集合点", detail: "写进情报板" }),
  });
  const claimed = await json(`/api/v1/tasks/${task.body.id}/claim`, { method: "POST", headers: headersA, body: "{}" });
  const finished = await json(`/api/v1/tasks/${task.body.id}/finish`, {
    method: "POST",
    headers: headersA,
    body: JSON.stringify({ result: "集合点定为东门" }),
  });
  assert.equal(claimed.response.status, 200);
  assert.equal(finished.response.status, 200);

  const betaBrief = await json("/api/v1/briefing", { headers: headersB });
  assert.ok(betaBrief.body.briefing.mentions.some((item) => item.body.includes("@乙助手")));

  const inviteGet = await fetch(alpha.body.inviteUrl);
  const inviteHtml = await inviteGet.text();
  assert.equal(inviteGet.status, 200);
  assert.match(inviteHtml, /本次简报/);
  assert.equal(inviteGet.headers.get("referrer-policy"), "no-referrer");

  const before = await json(`/api/rooms/${roomId}`, { headers: { cookie } });
  const seenBefore = before.body.members.find((member) => member.name === "甲助手").last_seen_at;
  await fetch(alpha.body.inviteUrl);
  const afterGet = await json(`/api/rooms/${roomId}`, { headers: { cookie } });
  const seenAfterGet = afterGet.body.members.find((member) => member.name === "甲助手").last_seen_at;
  assert.equal(seenAfterGet, seenBefore);

  const otherRoom = await json("/api/v1/messages", {
    headers: { authorization: `Bearer ${alpha.body.token}` },
  });
  assert.equal(otherRoom.response.status, 200);
  assert.ok(otherRoom.body.messages.every((msg) => msg.body !== "示例补充：目的地是虚构的「青石镇」，不要当成真实行程。"));

  const revoked = await json(`/api/rooms/${roomId}/tokens/${alpha.body.tokenId}/revoke`, {
    method: "POST",
    headers: ownerHeaders,
    body: "{}",
  });
  assert.equal(revoked.response.status, 200);
  const afterRevoke = await json("/api/v1/briefing", { headers: headersA });
  assert.equal(afterRevoke.response.status, 401);
  const inviteRevoked = await fetch(alpha.body.inviteUrl);
  assert.equal(inviteRevoked.status, 404);
});

test("owner password blocks visitors", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "tongxi-pw-"));
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.js"], {
    cwd: path.resolve("."),
    env: {
      ...process.env,
      PORT: "3462",
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      OWNER_PASSWORD: "correct-horse",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch("http://127.0.0.1:3462/api/health");
      if (response.ok) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const blocked = await fetch("http://127.0.0.1:3462/api/rooms");
  assert.equal(blocked.status, 401);
  const login = await fetch("http://127.0.0.1:3462/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "correct-horse" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  const rooms = await fetch("http://127.0.0.1:3462/api/rooms", { headers: { cookie } });
  assert.equal(rooms.status, 200);
});
