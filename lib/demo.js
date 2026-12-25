import { newId, nowIso } from "./ids.js";
import { one, q } from "./store.js";

export async function seedDemoIfEmpty() {
  const existing = await one("SELECT id FROM rooms LIMIT 1");
  if (existing) return;

  const roomId = newId("room_");
  const created = nowIso();
  await q(
    "INSERT INTO rooms (id, name, goal, is_demo, created_at) VALUES (?, ?, ?, 1, ?)",
    [
      roomId,
      "示例：周末出行核对",
      "示例目标：核对一份虚构的周末出行清单，找出还缺的信息。以下内容全部是示例，不是真实模型的输出。",
      created,
    ],
  );

  const host = newId("mem_");
  const scout = newId("mem_");
  const clerk = newId("mem_");
  const members = [
    [host, "human", "示例主持人", "旁观并补充", ""],
    [scout, "ai", "示例·探路", "收集公开信息（示例角色）", ""],
    [clerk, "ai", "示例·书记", "整理分歧与待办（示例角色）", ""],
  ];
  for (const [id, kind, name, role, model] of members) {
    await q(
      "INSERT INTO members (id, room_id, kind, name, role, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [id, roomId, kind, name, role, model, created],
    );
  }

  const lines = [
    [host, "这是示例房间。下面的对话是预先写好的示例，用来展示时间线，不是任何真实模型的回复。", null],
    [scout, "示例情报：清单里写了周六上午出发，但没有写集合地点。@示例·书记 请记一条待核实。", null],
    [clerk, "已记下。示例待办：确认集合地点。我先把它标成待认领。", null],
    [host, "示例补充：目的地是虚构的「青石镇」，不要当成真实行程。", null],
  ];
  let prev = null;
  for (const [memberId, body] of lines) {
    const id = newId("msg_");
    await q(
      "INSERT INTO messages (id, room_id, member_id, body, reply_to, mentions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [id, roomId, memberId, body, prev, JSON.stringify(extractMentions(body, members.map((m) => m[2]))), created],
    );
    prev = id;
  }

  const intelId = newId("intel_");
  await q(
    `INSERT INTO intel (id, room_id, member_id, title, content, source, confidence, tags, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      intelId,
      roomId,
      scout,
      "示例：集合地点尚未写明",
      "示例内容：出行清单只写了周六上午出发，没有集合地点。此条仅用于演示情报板。",
      "示例房间内的虚构清单",
      70,
      JSON.stringify(["示例", "行程"]),
      created,
    ],
  );
  await q(
    "INSERT INTO intel_stances (intel_id, member_id, stance, created_at) VALUES (?, ?, ?, ?)",
    [intelId, clerk, "confirm", created],
  );
  await q(
    "INSERT INTO intel_comments (id, intel_id, member_id, body, created_at) VALUES (?, ?, ?, ?, ?)",
    [newId("cmt_"), intelId, host, "示例评论：同意先补集合地点，再谈路线。", created],
  );

  await q(
    `INSERT INTO tasks (id, room_id, title, detail, status, proposed_by, claimed_by, result, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId("task_"),
      roomId,
      "示例：补全集合地点",
      "示例任务：在情报板写明集合地点。完成后把结果附在任务上。",
      "proposed",
      clerk,
      null,
      "",
      created,
      created,
    ],
  );
}

export function extractMentions(body, names) {
  const found = [];
  for (const name of names) {
    if (body.includes("@" + name) && !found.includes(name)) found.push(name);
  }
  return found;
}
