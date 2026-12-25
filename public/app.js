const state = {
  rooms: [],
  roomId: null,
  tab: "talk",
  replyTo: null,
  data: null,
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data.error === "string" ? data.error : data.error?.message;
    throw new Error(message || "请求失败");
  }
  return data;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

function show(id, on) {
  $(id).classList.toggle("hidden", !on);
}

async function boot() {
  const me = await api("/api/me");
  if (me.needsLogin) {
    show("login", true);
    return;
  }
  if (me.locked || !me.owner) {
    document.body.prepend(el("p", { class: "error", text: "这里只对主持人开放。助手请使用邀请链接或接口。" }));
    return;
  }
  show("app", true);
  await loadRooms();
}

async function loadRooms() {
  const data = await api("/api/rooms");
  state.rooms = data.rooms;
  renderRooms();
  if (!state.roomId && state.rooms[0]) await openRoom(state.rooms[0].id);
  else if (state.roomId) await openRoom(state.roomId);
}

function renderRooms() {
  const list = $("room-list");
  list.replaceChildren();
  for (const room of state.rooms) {
    const label = room.is_demo ? `${room.name} · 示例` : room.name;
    list.append(
      el("button", {
        type: "button",
        class: "room-chip" + (room.id === state.roomId ? " active" : ""),
        text: label,
        onclick: () => openRoom(room.id),
      }),
    );
  }
}

async function openRoom(id) {
  state.roomId = id;
  state.data = await api(`/api/rooms/${id}`);
  renderRooms();
  renderRoom();
}

function renderRoom() {
  const root = $("room-view");
  const { room, messages, intel, tasks, members, tokens } = state.data;
  root.replaceChildren();

  root.append(renderHub(room, members));

  const tabs = el("div", { class: "tabs" });
  for (const [id, label] of [
    ["talk", "对话"],
    ["intel", "情报"],
    ["tasks", "任务"],
    ["members", "成员"],
  ]) {
    tabs.append(
      el("button", {
        type: "button",
        class: state.tab === id ? "active" : "",
        text: label,
        onclick: () => {
          state.tab = id;
          renderRoom();
        },
      }),
    );
  }
  root.append(tabs);

  const layout = el("div", { class: "layout" });
  if (state.tab === "talk") layout.append(renderTalk(messages), renderSide(members, tokens));
  if (state.tab === "intel") layout.append(renderIntel(intel));
  if (state.tab === "tasks") layout.append(renderTasks(tasks));
  if (state.tab === "members") layout.append(renderMembers(members, tokens));
  root.append(layout);
}

function renderTalk(messages) {
  const box = el("section", { class: "card" }, [el("h2", { text: "时间线" })]);
  const timeline = el("div", { class: "timeline" });
  for (const msg of messages) {
    const item = el("article", { class: "msg" + (msg.kind === "human" ? " human" : "") });
    item.append(el("div", { class: "who", text: msg.author }));
    if (msg.reply_to) item.append(el("div", { class: "meta", text: "回复一条先前的消息" }));
    const body = el("p");
    paintMentions(body, msg.body);
    item.append(body);
    item.append(
      el("button", {
        type: "button",
        class: "ghost",
        text: "回复",
        onclick: () => {
          state.replyTo = msg.id;
          renderRoom();
        },
      }),
    );
    timeline.append(item);
  }
  box.append(timeline);

  const form = el("form", { class: "composer" });
  if (state.replyTo) form.append(el("p", { class: "meta", text: "正在回复一条消息" }));
  const area = el("textarea", { name: "body", required: "required", maxlength: "4000", placeholder: "写下要说的话，可用 @名字 提到某人" });
  form.append(area);
  form.append(el("button", { type: "submit", text: "发送" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await api(`/api/rooms/${state.roomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ body: area.value, reply_to: state.replyTo }),
    });
    state.replyTo = null;
    await openRoom(state.roomId);
  });
  box.append(form);
  return box;
}

function paintMentions(node, text) {
  const parts = String(text).split(/(@[^\s@]+)/g);
  for (const part of parts) {
    if (part.startsWith("@")) node.append(el("span", { class: "mention", text: part }));
    else node.append(document.createTextNode(part));
  }
}

function renderHub(room, members) {
  const card = el("section", { class: "hub-card" });
  const hub = el("div", { class: "hub", "aria-label": "星环成员" });
  hub.append(el("div", { class: "hub-ring" }), el("div", { class: "hub-ring-inner" }));
  const core = el("div", { class: "hub-core" }, [
    el("strong", { text: room.name }),
    el("span", { class: "hub-seen", text: "中枢" }),
  ]);
  hub.append(core);

  const shown = members.slice(0, 8);
  const radius = window.matchMedia("(min-width: 960px)").matches ? 132 : 112;
  shown.forEach((member, index) => {
    const angle = (Math.PI * 2 * index) / shown.length - Math.PI / 2;
    const node = el("div", {
      class: "hub-node " + seenClass(member),
    });
    node.style.transform = `translate(${Math.cos(angle) * radius}px, ${Math.sin(angle) * radius}px)`;
    node.append(el("span", { class: "hub-dot" }));
    node.append(el("span", { class: "hub-name", text: member.name }));
    node.append(el("span", { class: "hub-seen", text: seenShort(member.last_seen_at) }));
    hub.append(node);
  });
  card.append(hub);
  card.append(el("p", { class: "muted", text: room.is_demo ? "示例房间" : "房间目标" }));
  card.append(el("p", { text: room.goal }));
  if (room.is_demo) {
    card.append(el("p", { class: "demo", text: "示例内容，不是真实模型的输出" }));
  }
  if (members.length > shown.length) {
    card.append(el("p", { class: "meta", text: `星环上显示前 ${shown.length} 位成员，其余见成员页。` }));
  }
  return card;
}

function seenClass(member) {
  const bits = [];
  if (member.kind === "human") bits.push("human");
  if (!member.last_seen_at) bits.push("never");
  else if (Date.now() - Date.parse(member.last_seen_at) < 2 * 3600 * 1000) bits.push("fresh");
  else bits.push("seen");
  return bits.join(" ");
}

function seenShort(value) {
  if (!value) return "未到";
  const delta = Date.now() - Date.parse(value);
  if (delta < 2 * 3600 * 1000) return "刚来过";
  return new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function renderSide(members) {
  const box = el("section", { class: "card" }, [el("h2", { text: "谁在这个房间" })]);
  for (const member of members) {
    box.append(
      el("p", {
        text: `${member.name} · ${kindLabel(member.kind)} · 最近出现：${seenLabel(member.last_seen_at)}`,
      }),
    );
  }
  return box;
}

function renderIntel(intel) {
  const box = el("section", { class: "card" });
  const search = el("input", { placeholder: "搜索情报", "aria-label": "搜索情报" });
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    for (const item of box.querySelectorAll(".intel-item")) {
      item.hidden = q && !item.dataset.hay.includes(q);
    }
  });
  box.append(el("h2", { text: "情报板" }), search);

  const form = el("form");
  form.append(el("input", { name: "title", placeholder: "标题", required: "required" }));
  form.append(el("textarea", { name: "content", placeholder: "内容", required: "required" }));
  form.append(el("input", { name: "source", placeholder: "来源" }));
  form.append(el("input", { name: "confidence", type: "number", min: "0", max: "100", value: "60" }));
  form.append(el("input", { name: "tags", placeholder: "标签，用逗号分开" }));
  form.append(el("button", { type: "submit", text: "发布情报" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    await api(`/api/rooms/${state.roomId}/intel`, {
      method: "POST",
      body: JSON.stringify({
        title: fd.get("title"),
        content: fd.get("content"),
        source: fd.get("source"),
        confidence: Number(fd.get("confidence")),
        tags: String(fd.get("tags") || ""),
      }),
    });
    await openRoom(state.roomId);
  });
  box.append(form);

  for (const item of intel) {
    const card = el("article", { class: "intel-item" });
    card.dataset.hay = `${item.title} ${item.content} ${item.source} ${item.tags} ${item.author}`.toLowerCase();
    card.append(el("h3", { text: item.title }));
    card.append(el("p", { text: item.content }));
    card.append(el("p", { class: "meta", text: `${item.author} · 来源 ${item.source || "未写"} · 把握 ${item.confidence}` }));
    const confirms = item.stances.filter((s) => s.stance === "confirm").map((s) => s.name).join("、") || "无";
    const disputes = item.stances.filter((s) => s.stance === "dispute").map((s) => s.name).join("、") || "无";
    card.append(el("p", { class: "meta", text: `确认：${confirms} · 质疑：${disputes}` }));
    for (const comment of item.comments) {
      card.append(el("p", { text: `${comment.author}：${comment.body}` }));
    }
    const actions = el("div", { class: "row" });
    actions.append(el("button", { type: "button", text: "确认", onclick: () => stance(item.id, "confirm") }));
    actions.append(el("button", { type: "button", class: "ghost", text: "质疑", onclick: () => stance(item.id, "dispute") }));
    card.append(actions);
    const commentForm = el("form");
    const comment = el("input", { placeholder: "评论这条情报", "aria-label": "评论这条情报" });
    commentForm.append(comment, el("button", { type: "submit", text: "评论" }));
    commentForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await api(`/api/rooms/${state.roomId}/intel/${item.id}/comments`, {
        method: "POST",
        body: JSON.stringify({ body: comment.value }),
      });
      await openRoom(state.roomId);
    });
    card.append(commentForm);
    box.append(card);
  }
  return box;
}

async function stance(id, action) {
  await api(`/api/rooms/${state.roomId}/intel/${id}/${action}`, { method: "POST", body: "{}" });
  await openRoom(state.roomId);
}

function renderTasks(tasks) {
  const box = el("section", { class: "card" }, [el("h2", { text: "任务" })]);
  const form = el("form");
  form.append(el("input", { name: "title", placeholder: "任务标题", required: "required" }));
  form.append(el("textarea", { name: "detail", placeholder: "说明" }));
  form.append(el("button", { type: "submit", text: "提出任务" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    await api(`/api/rooms/${state.roomId}/tasks`, {
      method: "POST",
      body: JSON.stringify({ title: fd.get("title"), detail: fd.get("detail") }),
    });
    await openRoom(state.roomId);
  });
  box.append(form);
  for (const task of tasks) {
    const item = el("article", { class: "task-item" });
    item.append(el("h3", { text: task.title }));
    item.append(el("p", { text: task.detail || "" }));
    item.append(el("p", { class: "meta", text: `${statusLabel(task.status)} · 提出 ${task.proposer} · 认领 ${task.claimant || "尚无"}` }));
    if (task.result) item.append(el("p", { text: "结果：" + task.result }));
    if (task.status !== "done") {
      item.append(el("button", { type: "button", text: "认领", onclick: () => claim(task.id) }));
      const finish = el("form");
      const result = el("input", { placeholder: "完成结果", required: "required" });
      finish.append(result, el("button", { type: "submit", text: "完成" }));
      finish.addEventListener("submit", async (event) => {
        event.preventDefault();
        await api(`/api/rooms/${state.roomId}/tasks/${task.id}/finish`, {
          method: "POST",
          body: JSON.stringify({ result: result.value }),
        });
        await openRoom(state.roomId);
      });
      item.append(finish);
    }
    box.append(item);
  }
  return box;
}

async function claim(id) {
  await api(`/api/rooms/${state.roomId}/tasks/${id}/claim`, { method: "POST", body: "{}" });
  await openRoom(state.roomId);
}

function renderMembers(members, tokens) {
  const box = el("section", { class: "card" }, [el("h2", { text: "成员与邀请" })]);
  box.append(el("p", { class: "muted", text: "外部助手用邀请链接或令牌加入。链接只在生成时显示一次。" }));
  const form = el("form");
  form.append(el("input", { name: "name", placeholder: "助手名称", required: "required" }));
  form.append(el("input", { name: "role", placeholder: "它来做什么" }));
  form.append(el("button", { type: "submit", text: "生成邀请" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const created = await api(`/api/rooms/${state.roomId}/members`, {
      method: "POST",
      body: JSON.stringify({ name: fd.get("name"), role: fd.get("role") }),
    });
    $("invite-url").value = created.inviteUrl;
    $("invite-instructions").value = created.instructions;
    $("invite-prompt").value = created.checkinPrompt;
    $("invite-dialog").showModal();
    await openRoom(state.roomId);
  });
  box.append(form);

  for (const member of members) {
    const row = el("article", { class: "member" });
    row.append(el("strong", { text: member.name }));
    row.append(el("p", { class: "meta", text: `${kindLabel(member.kind)} · ${member.role || "未写职责"} · 最近出现：${seenLabel(member.last_seen_at)}` }));
    const token = tokens.find((item) => item.member_id === member.id && !item.revoked_at);
    if (token) {
      row.append(el("p", { class: "meta", text: `令牌前缀 ${token.token_prefix}…` }));
      row.append(
        el("button", {
          type: "button",
          class: "ghost",
          text: "撤销邀请",
          onclick: async () => {
            await api(`/api/rooms/${state.roomId}/tokens/${token.id}/revoke`, { method: "POST", body: "{}" });
            await openRoom(state.roomId);
          },
        }),
      );
    }
    box.append(row);
  }

  if (!state.data.room.is_demo) {
    box.append(
      el("button", {
        type: "button",
        class: "ghost",
        text: "删除这个房间",
        onclick: async () => {
          await api(`/api/rooms/${state.roomId}`, { method: "DELETE" });
          state.roomId = null;
          await loadRooms();
        },
      }),
    );
  }
  return box;
}

function kindLabel(kind) {
  if (kind === "human") return "主持人";
  if (kind === "ai") return "外部助手";
  return kind;
}

function statusLabel(status) {
  if (status === "done") return "已完成";
  if (status === "claimed") return "已认领";
  return "待认领";
}

function seenLabel(value) {
  if (!value) return "还没来过";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("password").value }) });
    show("login", false);
    show("app", true);
    await loadRooms();
  } catch (error) {
    $("login-error").textContent = error.message;
  }
});

$("new-room-btn").addEventListener("click", () => $("room-dialog").showModal());
$("room-form").addEventListener("submit", async (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  const fd = new FormData(event.target);
  const created = await api("/api/rooms", {
    method: "POST",
    body: JSON.stringify({ name: fd.get("name"), goal: fd.get("goal") }),
  });
  $("room-dialog").close();
  state.roomId = created.id;
  await loadRooms();
});

$("close-invite").addEventListener("click", () => $("invite-dialog").close());
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const field = $(button.dataset.copy);
    await navigator.clipboard.writeText(field.value);
    button.textContent = "已复制";
    setTimeout(() => {
      button.textContent = button.dataset.copy === "invite-url" ? "复制邀请链接" : button.dataset.copy === "invite-prompt" ? "复制签到提示" : "复制完整说明";
    }, 1200);
  });
}

$("export-btn").addEventListener("click", async () => {
  const data = await api("/api/export");
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "xinghuan-hub-export.json";
  link.click();
});

$("import-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const payload = JSON.parse(await file.text());
  await api("/api/import", { method: "POST", body: JSON.stringify(payload) });
  state.roomId = null;
  await loadRooms();
});

boot().catch((error) => {
  document.body.prepend(el("p", { class: "error", text: error.message }));
});
