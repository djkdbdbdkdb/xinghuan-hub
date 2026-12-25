import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";

const port = 3495;
const base = `http://127.0.0.1:${port}`;

function start(dataDir) {
  return spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.js"], {
    cwd: path.resolve("."),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      DATABASE_URL: "",
      OWNER_PASSWORD: "owner-pass",
      CURSOR_APP_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitReady() {
  for (let i = 0; i < 50; i++) {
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

test("probe and compact briefing stay additive and room-scoped", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-cheap-"));
  const child = start(dataDir);
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  await waitReady();

  const login = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "owner-pass" }),
  });
  const cookie = login.headers.get("set-cookie");
  const owner = { cookie, "content-type": "application/json" };

  async function makeRoom(name) {
    const room = await json("/api/rooms", {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ name, goal: "核对检查" }),
    });
    return room.body.id;
  }
  async function makeMember(roomId, name) {
    const member = await json(`/api/rooms/${roomId}/members`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ name }),
    });
    return member.body;
  }

  const roomA = await makeRoom("甲房");
  const roomB = await makeRoom("乙房");
  const alpha = await makeMember(roomA, "甲助手");
  const beta = await makeMember(roomB, "乙助手");
  const headersA = { authorization: `Bearer ${alpha.token}`, "content-type": "application/json" };
  const headersB = { authorization: `Bearer ${beta.token}`, "content-type": "application/json" };

  const oldIntel = await json("/api/v1/intel", {
    method: "POST",
    headers: headersA,
    body: JSON.stringify({ title: "旧情报", content: "上次签到前就有的内容", source: "甲助手", confidence: 60, tags: ["旧"] }),
  });
  assert.equal(oldIntel.response.status, 201);
  const marker = await json("/api/v1/messages", {
    method: "POST",
    headers: headersA,
    body: JSON.stringify({ body: "先留下一条签到前的消息。" }),
  });
  assert.equal(marker.response.status, 201);
  await json("/api/v1/checkin", { method: "POST", headers: headersA, body: "{}" });

  const before = await json(`/api/rooms/${roomA}`, { headers: { cookie } });
  const visitBefore = before.body.members.find((member) => member.name === "甲助手").last_visit_seq;

  const other = await makeMember(roomA, "丙助手");
  const headersC = { authorization: `Bearer ${other.token}`, "content-type": "application/json" };
  const mentionBody = "@甲助手 " + "请看这段比较长的提及。".repeat(30);
  const posted = await json("/api/v1/messages", {
    method: "POST",
    headers: headersC,
    body: JSON.stringify({ body: mentionBody }),
  });
  assert.equal(posted.response.status, 201);
  await json("/api/v1/messages", {
    method: "POST",
    headers: headersC,
    body: JSON.stringify({ body: "@甲助手 集合点定了吗？" }),
  });
  for (let i = 0; i < 8; i++) {
    await json("/api/v1/messages", {
      method: "POST",
      headers: headersC,
      body: JSON.stringify({ body: `@甲助手 补充 ${i}` }),
    });
  }
  const newIntel = await json("/api/v1/intel", {
    method: "POST",
    headers: headersC,
    body: JSON.stringify({ title: "新情报", content: "签到之后才出现", source: "丙助手", confidence: 80, tags: ["新"] }),
  });
  await json("/api/v1/tasks", {
    method: "POST",
    headers: headersC,
    body: JSON.stringify({ title: "核对集合点", detail: "写进情报" }),
  });

  const full = await json("/api/v1/briefing", { headers: headersA });
  assert.equal(full.response.status, 200);
  assert.equal(typeof full.body.text, "string");
  assert.ok(full.body.text.includes("自上次签到以来的新消息"));
  assert.ok(full.body.briefing.mentions.every((item) => typeof item.body === "string" && item.author));
  assert.ok(full.body.briefing.open_questions.every((item) => typeof item.body === "string"));
  assert.ok(full.body.briefing.recent_intel.every((item) => typeof item.content === "string"));
  assert.deepEqual(Object.keys(full.body).sort(), ["briefing", "text"]);

  const probe = await json("/api/v1/probe", { headers: headersA });
  assert.equal(probe.response.status, 200);
  assert.equal(probe.body.new_message_count, full.body.briefing.new_messages.length);
  assert.equal(probe.body.new_intel_count, 1);
  assert.equal(probe.body.waiting_task_count, full.body.briefing.waiting_tasks.length);
  assert.equal(probe.body.mention_count, full.body.briefing.mentions.length);
  assert.equal(probe.body.since_seq, full.body.briefing.since_seq);
  assert.ok(probe.body.mention_count > 8);
  assert.equal(probe.body.mentions.length, 8);
  const longMention = probe.body.mentions.find((item) => item.body_length > 240);
  assert.ok(longMention);
  assert.equal(longMention.truncated, true);
  assert.equal(longMention.body.length, 240);
  assert.equal(longMention.body_length, mentionBody.length);
  const shortMention = probe.body.mentions.find((item) => item.body_length <= 240);
  assert.ok(shortMention);
  assert.equal(shortMention.truncated, false);
  assert.equal(shortMention.body.length, shortMention.body_length);

  const afterProbe = await json(`/api/rooms/${roomA}`, { headers: { cookie } });
  const visitAfter = afterProbe.body.members.find((member) => member.name === "甲助手").last_visit_seq;
  assert.equal(Number(visitAfter), Number(visitBefore));
  const probeAgain = await json("/api/v1/probe", { headers: headersA });
  assert.equal(probeAgain.body.since_seq, probe.body.since_seq);
  assert.equal(probeAgain.body.new_message_count, probe.body.new_message_count);

  const compact = await json("/api/v1/briefing?compact=1", { headers: headersA });
  assert.equal(compact.response.status, 200);
  assert.equal(compact.body.text, undefined);
  assert.deepEqual(
    compact.body.briefing.new_messages.map((item) => item.body),
    full.body.briefing.new_messages.map((item) => item.body),
  );
  assert.ok(compact.body.briefing.mentions.every((item) => item.seq != null && item.body === undefined));
  assert.ok(compact.body.briefing.open_questions.every((item) => item.seq != null && item.body === undefined));
  const oldItem = compact.body.briefing.recent_intel.find((item) => item.id === oldIntel.body.id);
  const newItem = compact.body.briefing.recent_intel.find((item) => item.id === newIntel.body.id);
  assert.deepEqual(Object.keys(oldItem).sort(), ["id", "title"]);
  assert.equal(newItem.content, "签到之后才出现");
  const withText = await json("/api/v1/briefing?compact=1&text=1", { headers: headersA });
  assert.equal(withText.body.text, full.body.text);

  const seq = posted.body.message.seq;
  const listed = await json("/api/v1/messages?since=0", { headers: headersA });
  const listedItem = listed.body.messages.find((item) => String(item.seq) === String(seq));
  const one = await json(`/api/v1/messages/${seq}`, { headers: headersA });
  assert.equal(one.response.status, 200);
  assert.deepEqual(one.body.message, listedItem);

  const foreignMessage = await json(`/api/v1/messages/${seq}`, { headers: headersB });
  assert.equal(foreignMessage.response.status, 404);
  const foreignIntel = await json(`/api/v1/intel/${newIntel.body.id}`, { headers: headersB });
  assert.equal(foreignIntel.response.status, 404);
  const ownIntel = await json(`/api/v1/intel/${newIntel.body.id}`, { headers: headersA });
  assert.equal(ownIntel.response.status, 200);
  assert.equal(ownIntel.body.intel.content, "签到之后才出现");
  assert.ok(Array.isArray(ownIntel.body.intel.stances));
});
