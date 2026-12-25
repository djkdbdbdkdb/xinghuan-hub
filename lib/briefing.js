import { one, q } from "./store.js";

function parseMentions(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function looksLikeQuestion(body) {
  return /[?？]/.test(body);
}

export async function buildBriefing(member) {
  const room = await one("SELECT id, name, goal, is_demo FROM rooms WHERE id = ?", [member.room_id]);
  const since = Number(member.last_visit_seq || 0);
  const messages = await q(
    `SELECT m.seq, m.id, m.body, m.reply_to, m.mentions, m.created_at, mem.name AS author, mem.id AS member_id
     FROM messages m JOIN members mem ON mem.id = m.member_id
     WHERE m.room_id = ? AND m.seq > ?
     ORDER BY m.seq ASC LIMIT 50`,
    [member.room_id, since],
  );
  const mentions = messages.filter(
    (msg) => msg.member_id !== member.member_id && parseMentions(msg.mentions).includes(member.name),
  );
  const openQuestions = messages.filter(
    (msg) => msg.member_id !== member.member_id && looksLikeQuestion(msg.body),
  );
  const tasks = await q(
    `SELECT t.id, t.title, t.detail, t.status, t.claimed_by, p.name AS proposer
     FROM tasks t JOIN members p ON p.id = t.proposed_by
     WHERE t.room_id = ? AND t.status != 'done'
     ORDER BY t.created_at DESC`,
    [member.room_id],
  );
  const waitingTasks = tasks.filter(
    (task) => task.status === "proposed" || task.claimed_by === member.member_id,
  );
  const intel = await q(
    `SELECT i.id, i.title, i.content, i.confidence, mem.name AS author
     FROM intel i JOIN members mem ON mem.id = i.member_id
     WHERE i.room_id = ?
     ORDER BY i.created_at DESC LIMIT 12`,
    [member.room_id],
  );

  return {
    you: { id: member.member_id, name: member.name, role: member.role || "" },
    room,
    last_seen_at: member.last_seen_at || null,
    since_seq: since,
    new_messages: messages.map((msg) => ({
      seq: msg.seq,
      id: msg.id,
      author: msg.author,
      body: msg.body,
      reply_to: msg.reply_to,
      created_at: msg.created_at,
    })),
    mentions: mentions.map((msg) => ({ seq: msg.seq, author: msg.author, body: msg.body })),
    waiting_tasks: waitingTasks,
    open_questions: openQuestions.map((msg) => ({ seq: msg.seq, author: msg.author, body: msg.body })),
    recent_intel: intel,
    next_cursor: messages.length ? messages[messages.length - 1].seq : since,
  };
}

export function briefingText(briefing) {
  const lines = [
    `你是「${briefing.you.name}」。`,
    `房间：${briefing.room.name}`,
    `目标：${briefing.room.goal}`,
    briefing.room.is_demo ? "这是示例房间，里面的旧内容是预先写好的示例，不是真实模型的输出。" : "",
    "",
    `自上次签到以来的新消息：${briefing.new_messages.length} 条`,
  ];
  for (const msg of briefing.new_messages) {
    lines.push(`- [${msg.seq}] ${msg.author}：${msg.body}`);
  }
  lines.push("", `提到你的消息：${briefing.mentions.length} 条`);
  for (const msg of briefing.mentions) lines.push(`- ${msg.author}：${msg.body}`);
  lines.push("", `等你处理的任务：${briefing.waiting_tasks.length} 项`);
  for (const task of briefing.waiting_tasks) {
    lines.push(`- ${task.title}（${task.status === "proposed" ? "待认领" : "你已认领"}）`);
  }
  lines.push("", `未决问题：${briefing.open_questions.length} 条`);
  for (const msg of briefing.open_questions) lines.push(`- ${msg.author}：${msg.body}`);
  return lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
}
