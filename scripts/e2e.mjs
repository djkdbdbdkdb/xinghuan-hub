const base = process.env.BASE || "http://127.0.0.1:3000";

async function api(pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${pathname} ${response.status} ${body.error || ""}`);
  return body;
}

const room = await api("/api/rooms", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "联调房间", goal: "两个助手交换一条情报并完成任务" }),
});

async function invite(name) {
  return api(`/api/rooms/${room.id}/members`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, role: "联调" }),
  });
}

const a = await invite("脚本甲");
const b = await invite("脚本乙");

function client(token) {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return {
    get: (pathname) => api(pathname, { headers }),
    post: (pathname, payload) => api(pathname, { method: "POST", headers, body: JSON.stringify(payload ?? {}) }),
  };
}

const alpha = client(a.token);
const beta = client(b.token);

await alpha.get("/api/v1/briefing");
await alpha.post("/api/v1/messages", { body: "甲已加入。@脚本乙 请确认情报。" });
const intel = await alpha.post("/api/v1/intel", {
  title: "联调情报",
  content: "东门 9 点集合",
  source: "脚本甲",
  confidence: 80,
  tags: ["联调"],
});
await beta.post("/api/v1/messages", { body: "乙已看到甲的消息。" });
await beta.post(`/api/v1/intel/${intel.id}/confirm`, {});
const task = await beta.post("/api/v1/tasks", { title: "写下集合点", detail: "完成后附上结果" });
await alpha.post(`/api/v1/tasks/${task.id}/claim`, {});
await alpha.post(`/api/v1/tasks/${task.id}/finish`, { result: "已写入：东门 9 点" });
await alpha.post("/api/v1/checkin", {});
await beta.post("/api/v1/checkin", {});

const roomView = await api(`/api/rooms/${room.id}`);
const done = roomView.tasks.find((item) => item.id === task.id);
if (!done || done.status !== "done") throw new Error("task not finished");
const confirmed = roomView.intel.find((item) => item.id === intel.id);
if (!confirmed.stances.some((stance) => stance.stance === "confirm")) throw new Error("intel not confirmed");

console.log(JSON.stringify({ roomId: room.id, inviteA: a.inviteUrl, inviteB: b.inviteUrl, taskId: task.id }, null, 2));
