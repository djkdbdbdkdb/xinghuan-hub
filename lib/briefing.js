import { one, q } from "./store.js";

export const BRIEFING_MESSAGE_LIMIT = 50;
export const PROBE_BODY_LIMIT = 240;
export const PROBE_MENTION_LIMIT = 8;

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

async function loadCheckinView(member) {
  const room = await one("SELECT id, name, goal, is_demo FROM rooms WHERE id = ?", [member.room_id]);
  const since = Number(member.last_visit_seq || 0);
  const messages = await q(
    `SELECT m.seq, m.id, m.body, m.reply_to, m.mentions, m.created_at, mem.name AS author, mem.id AS member_id
     FROM messages m JOIN members mem ON mem.id = m.member_id
     WHERE m.room_id = ? AND m.seq > ?
     ORDER BY m.seq ASC LIMIT ${BRIEFING_MESSAGE_LIMIT}`,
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
    `SELECT i.id, i.member_id, i.title, i.content, i.confidence, i.created_at, mem.name AS author
     FROM intel i JOIN members mem ON mem.id = i.member_id
     WHERE i.room_id = ?
     ORDER BY i.created_at DESC LIMIT 12`,
    [member.room_id],
  );
  return { room, since, messages, mentions, openQuestions, waitingTasks, intel };
}

export async function buildBriefing(member) {
  const view = await loadCheckinView(member);
  return {
    you: { id: member.member_id, name: member.name, role: member.role || "" },
    room: view.room,
    last_seen_at: member.last_seen_at || null,
    since_seq: view.since,
    new_messages: view.messages.map((msg) => ({
      seq: msg.seq,
      id: msg.id,
      author: msg.author,
      body: msg.body,
      reply_to: msg.reply_to,
      created_at: msg.created_at,
    })),
    mentions: view.mentions.map((msg) => ({ seq: msg.seq, author: msg.author, body: msg.body })),
    waiting_tasks: view.waitingTasks,
    open_questions: view.openQuestions.map((msg) => ({ seq: msg.seq, author: msg.author, body: msg.body })),
    recent_intel: view.intel.map((item) => ({
      id: item.id,
      title: item.title,
      content: item.content,
      confidence: item.confidence,
      author: item.author,
    })),
    next_cursor: view.messages.length ? view.messages[view.messages.length - 1].seq : view.since,
  };
}

function clipProbeBody(body) {
  const text = String(body ?? "");
  const truncated = text.length > PROBE_BODY_LIMIT;
  return {
    body: truncated ? text.slice(0, PROBE_BODY_LIMIT) : text,
    truncated,
    body_length: text.length,
  };
}

function memberIdOf(member) {
  return member.member_id || member.id;
}

async function intelCutoff(member) {
  if (member.last_checkin_at) return String(member.last_checkin_at);
  const since = Number(member.last_visit_seq || 0);
  if (!since) return null;
  const row = await one("SELECT created_at FROM messages WHERE room_id = ? AND seq = ?", [member.room_id, since]);
  return row?.created_at ? String(row.created_at) : null;
}

function intelIsNew(item, memberId, cutoff) {
  if (item.member_id === memberId) return false;
  if (cutoff == null) return true;
  return String(item.created_at) > cutoff;
}

export async function countNewIntel(member) {
  const memberId = memberIdOf(member);
  const cutoff = await intelCutoff(member);
  const row = cutoff == null
    ? await one(
        "SELECT COUNT(*) AS n FROM intel WHERE room_id = ? AND member_id != ?",
        [member.room_id, memberId],
      )
    : await one(
        "SELECT COUNT(*) AS n FROM intel WHERE room_id = ? AND member_id != ? AND created_at > ?",
        [member.room_id, memberId, cutoff],
      );
  return Number(row?.n || 0);
}

export async function buildProbe(member) {
  const view = await loadCheckinView(member);
  const latest = await one("SELECT MAX(seq) AS seq FROM messages WHERE room_id = ?", [member.room_id]);
  const mentions = view.mentions.slice(0, PROBE_MENTION_LIMIT).map((msg) => ({
    seq: msg.seq,
    id: msg.id,
    author: msg.author,
    ...clipProbeBody(msg.body),
  }));
  return {
    latest_seq: Number(latest?.seq || 0),
    since_seq: view.since,
    new_message_count: view.messages.length,
    new_intel_count: await countNewIntel(member),
    waiting_task_count: view.waitingTasks.length,
    mention_count: view.mentions.length,
    mentions,
  };
}

export async function compactBriefing(member, briefing) {
  const view = await loadCheckinView(member);
  const cutoff = await intelCutoff(member);
  const memberId = memberIdOf(member);
  const present = new Set(briefing.new_messages.map((msg) => String(msg.seq)));
  const bySeq = new Map(view.messages.map((msg) => [String(msg.seq), msg]));
  const reference = (item) => {
    const ref = { seq: item.seq };
    if (!present.has(String(item.seq))) {
      const msg = bySeq.get(String(item.seq));
      if (msg) ref.id = msg.id;
    }
    return ref;
  };
  return {
    ...briefing,
    mentions: briefing.mentions.map(reference),
    open_questions: briefing.open_questions.map(reference),
    recent_intel: view.intel.map((item) => {
      const isNew = intelIsNew(item, memberId, cutoff);
      if (isNew) {
        return {
          id: item.id,
          title: item.title,
          content: item.content,
          confidence: item.confidence,
          author: item.author,
        };
      }
      return { id: item.id, title: item.title };
    }),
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
