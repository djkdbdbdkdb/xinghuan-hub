import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { hashToken } from "../lib/ids.js";

const flowPort = 3496;
const sqliteMigratePort = 3497;
const pgMigratePort = 3498;
const importPort = 3499;

function start(port, extraEnv = {}) {
  return spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.js"], {
    cwd: path.resolve("."),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      OWNER_PASSWORD: "owner-pass",
      CURSOR_APP_ID: "",
      VERCEL: "",
      DATABASE_URL: "",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitReady(base) {
  for (let i = 0; i < 60; i++) {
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

async function json(base, pathname, options) {
  const response = await fetch(base + pathname, options);
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function login(base) {
  const response = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "owner-pass" }),
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie");
}

async function makeRoom(base, cookie, name) {
  const room = await json(base, "/api/rooms", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name, goal: "情报签到" }),
  });
  assert.equal(room.response.status, 201);
  return room.body.id;
}

async function makeMember(base, cookie, roomId, name) {
  const member = await json(base, `/api/rooms/${roomId}/members`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  assert.equal(member.response.status, 201);
  return member.body;
}

function auth(token) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function postIntel(base, token, title) {
  const posted = await json(base, "/api/v1/intel", {
    method: "POST",
    headers: auth(token),
    body: JSON.stringify({ title, content: title + "内容", source: "测试", confidence: 70, tags: ["测"] }),
  });
  assert.equal(posted.response.status, 201);
  return posted.body.id;
}

test("new intel count follows check-in time, not the last message", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-intel-"));
  const child = start(flowPort, { DATA_DIR: dataDir });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${flowPort}`;
  await waitReady(base);
  const cookie = await login(base);
  const roomId = await makeRoom(base, cookie, "情报房");
  const alpha = await makeMember(base, cookie, roomId, "甲助手");
  const beta = await makeMember(base, cookie, roomId, "乙助手");

  const before = await json(base, `/api/rooms/${roomId}`, { headers: { cookie } });
  const marker = await json(base, "/api/v1/messages", {
    method: "POST",
    headers: auth(alpha.token),
    body: JSON.stringify({ body: "签到前的一条消息。" }),
  });
  assert.equal(marker.response.status, 201);
  const earlyIntel = await postIntel(base, beta.token, "签到前情报");
  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(alpha.token), body: "{}" });

  const afterCheckin = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(afterCheckin.body.new_intel_count, 0);
  assert.equal(afterCheckin.body.new_message_count, 0);
  const compactAfter = await json(base, "/api/v1/briefing?compact=1", { headers: auth(alpha.token) });
  const earlyItem = compactAfter.body.briefing.recent_intel.find((item) => item.id === earlyIntel);
  assert.deepEqual(Object.keys(earlyItem).sort(), ["id", "title"]);

  const ownIntel = await postIntel(base, alpha.token, "自己的情报");
  const ownProbe = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(ownProbe.body.new_intel_count, 0);
  const compactOwn = await json(base, "/api/v1/briefing?compact=1", { headers: auth(alpha.token) });
  const ownItem = compactOwn.body.briefing.recent_intel.find((item) => item.id === ownIntel);
  assert.deepEqual(Object.keys(ownItem).sort(), ["id", "title"]);

  const laterIntel = await postIntel(base, beta.token, "签到后情报");
  const laterProbe = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(laterProbe.body.new_intel_count, 1);
  assert.equal(laterProbe.body.new_message_count, 0);
  const compactLater = await json(base, "/api/v1/briefing?compact=1", { headers: auth(alpha.token) });
  const laterItem = compactLater.body.briefing.recent_intel.find((item) => item.id === laterIntel);
  assert.equal(laterItem.content, "签到后情报内容");

  const seen = await json(base, `/api/rooms/${roomId}`, { headers: { cookie } });
  const seenBefore = seen.body.members.find((member) => member.name === "甲助手").last_seen_at;
  await json(base, "/api/v1/messages", {
    method: "POST",
    headers: auth(alpha.token),
    body: JSON.stringify({ body: "普通发言会更新最近出现时间。" }),
  });
  const seenAfter = await json(base, `/api/rooms/${roomId}`, { headers: { cookie } });
  const seenNow = seenAfter.body.members.find((member) => member.name === "甲助手").last_seen_at;
  assert.notEqual(seenNow, seenBefore);
  const stillNew = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(stillNew.body.new_intel_count, 1);

  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(alpha.token), body: "{}" });
  const cleared = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(cleared.body.new_intel_count, 0);
  assert.equal(before.response.status, 200);
});

test("older export without last_checkin_at still imports", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-intel-import-"));
  const child = start(importPort, { DATA_DIR: dataDir });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${importPort}`;
  await waitReady(base);
  const cookie = await login(base);
  const roomId = await makeRoom(base, cookie, "旧导出房");
  const alpha = await makeMember(base, cookie, roomId, "甲助手");
  const beta = await makeMember(base, cookie, roomId, "乙助手");
  await json(base, "/api/v1/messages", {
    method: "POST",
    headers: auth(alpha.token),
    body: JSON.stringify({ body: "旧文件里的消息。" }),
  });
  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(alpha.token), body: "{}" });

  const exported = await (await fetch(base + "/api/export", { headers: { cookie } })).json();
  assert.ok(exported.tables.members.every((row) => "last_checkin_at" in row));
  for (const row of exported.tables.members) delete row.last_checkin_at;

  const imported = await fetch(base + "/api/import", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(exported),
  });
  assert.equal(imported.status, 200, await imported.clone().text());

  const again = await (await fetch(base + "/api/export", { headers: { cookie } })).json();
  assert.ok(again.tables.members.every((row) => row.last_checkin_at == null));

  await postIntel(base, beta.token, "导入后的情报");
  const probe = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(probe.body.new_intel_count, 1);
  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(alpha.token), body: "{}" });
  const cleared = await json(base, "/api/v1/probe", { headers: auth(alpha.token) });
  assert.equal(cleared.body.new_intel_count, 0);
});

async function seedOldSqlite(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, "tongxi.db"));
  db.exec(await readFile(path.resolve("migrations/001_init.sql"), "utf8").then((sql) =>
    sql.replaceAll("BIGSERIAL PRIMARY KEY", "INTEGER PRIMARY KEY AUTOINCREMENT"),
  ));
  db.exec(await readFile(path.resolve("migrations/002_visits.sql"), "utf8"));
  db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY)");
  db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run("001_init.sql");
  db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run("002_visits.sql");
  const now = "2026-12-25T01:00:00.000Z";
  const later = "2026-12-25T01:00:01.000Z";
  const token = "tx_old_sqlite_token_for_migration_test";
  db.prepare("INSERT INTO rooms (id, name, goal, is_demo, created_at) VALUES (?, ?, ?, 0, ?)").run(
    "room_old",
    "旧库房",
    "迁移",
    now,
  );
  db.prepare(
    "INSERT INTO members (id, room_id, kind, name, role, model, created_at, last_seen_at, last_visit_seq) VALUES (?, ?, 'ai', ?, '', '', ?, ?, ?)",
  ).run("mem_old_a", "room_old", "甲助手", now, now, 1);
  db.prepare(
    "INSERT INTO members (id, room_id, kind, name, role, model, created_at, last_seen_at, last_visit_seq) VALUES (?, ?, 'ai', ?, '', '', ?, ?, 0)",
  ).run("mem_old_b", "room_old", "乙助手", now, now);
  db.prepare(
    "INSERT INTO tokens (id, room_id, member_id, token_hash, token_prefix, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
  ).run("tok_old_a", "room_old", "mem_old_a", hashToken(token), token.slice(0, 8), now);
  db.prepare(
    "INSERT INTO messages (seq, id, room_id, member_id, body, reply_to, mentions, created_at) VALUES (1, ?, ?, ?, ?, NULL, '[]', ?)",
  ).run("msg_old", "room_old", "mem_old_a", "旧消息", now);
  db.prepare(
    "INSERT INTO intel (id, room_id, member_id, title, content, source, confidence, tags, created_at) VALUES (?, ?, ?, ?, ?, '', 50, '[]', ?)",
  ).run("intel_old", "room_old", "mem_old_b", "迁移前情报", "消息之后签到之前", later);
  db.close();
  return token;
}

test("sqlite database from the previous schema gains last_checkin_at", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-intel-migrate-"));
  const token = await seedOldSqlite(dataDir);
  const child = start(sqliteMigratePort, { DATA_DIR: dataDir });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${sqliteMigratePort}`;
  await waitReady(base);

  const probe = await json(base, "/api/v1/probe", { headers: auth(token) });
  assert.equal(probe.response.status, 200);
  assert.equal(probe.body.new_intel_count, 1);

  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(token), body: "{}" });
  const cleared = await json(base, "/api/v1/probe", { headers: auth(token) });
  assert.equal(cleared.body.new_intel_count, 0);

  const db = new DatabaseSync(path.join(dataDir, "tongxi.db"));
  const columns = db.prepare("PRAGMA table_info(members)").all().map((row) => row.name);
  const row = db.prepare("SELECT last_checkin_at, last_visit_seq FROM members WHERE id = 'mem_old_a'").get();
  db.close();
  assert.ok(columns.includes("last_checkin_at"));
  assert.ok(row.last_checkin_at);
  assert.equal(Number(row.last_visit_seq), 1);
});

test("postgres database from the previous schema gains last_checkin_at", async (t) => {
  const admin = process.env.TEST_PG_ADMIN_URL || "postgres://xinghuan:xinghuan-local@127.0.0.1:5432/postgres";
  const databaseUrl = "postgres://xinghuan:xinghuan-local@127.0.0.1:5432/xinghuan_checkin_test";
  try {
    execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", "DROP DATABASE IF EXISTS xinghuan_checkin_test"], {
      stdio: "ignore",
    });
    execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", "CREATE DATABASE xinghuan_checkin_test"], {
      stdio: "ignore",
    });
  } catch {
    assert.fail("local Postgres is required for the check-in migration test");
  }

  const init = await readFile(path.resolve("migrations/001_init.sql"), "utf8");
  const visits = await readFile(path.resolve("migrations/002_visits.sql"), "utf8");
  execFileSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-c", init], { stdio: "ignore" });
  execFileSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-c", visits], { stdio: "ignore" });
  execFileSync(
    "psql",
    [
      databaseUrl,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    ],
    { stdio: "ignore" },
  );
  execFileSync(
    "psql",
    [databaseUrl, "-v", "ON_ERROR_STOP=1", "-c", "INSERT INTO schema_migrations (name) VALUES ('001_init.sql'), ('002_visits.sql')"],
    { stdio: "ignore" },
  );

  const token = "tx_old_pg_token_for_migration_test";
  const now = "2026-12-25T01:00:00.000Z";
  const later = "2026-12-25T01:00:01.000Z";
  execFileSync(
    "psql",
    [
      databaseUrl,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `INSERT INTO rooms (id, name, goal, is_demo, created_at) VALUES ('room_pg', '旧库房', '迁移', 0, '${now}');
       INSERT INTO members (id, room_id, kind, name, role, model, created_at, last_seen_at, last_visit_seq)
         VALUES ('mem_pg_a', 'room_pg', 'ai', '甲助手', '', '', '${now}', '${now}', 1),
                ('mem_pg_b', 'room_pg', 'ai', '乙助手', '', '', '${now}', '${now}', 0);
       INSERT INTO tokens (id, room_id, member_id, token_hash, token_prefix, revoked_at, created_at)
         VALUES ('tok_pg_a', 'room_pg', 'mem_pg_a', '${hashToken(token)}', '${token.slice(0, 8)}', NULL, '${now}');
       INSERT INTO messages (seq, id, room_id, member_id, body, reply_to, mentions, created_at)
         VALUES (1, 'msg_pg', 'room_pg', 'mem_pg_a', '旧消息', NULL, '[]', '${now}');
       INSERT INTO intel (id, room_id, member_id, title, content, source, confidence, tags, created_at)
         VALUES ('intel_pg', 'room_pg', 'mem_pg_b', '迁移前情报', '消息之后签到之前', '', 50, '[]', '${later}');`,
    ],
    { stdio: "ignore" },
  );

  const child = start(pgMigratePort, { DATABASE_URL: databaseUrl, DATA_DIR: "" });
  t.after(() => {
    child.kill("SIGTERM");
  });
  const base = `http://127.0.0.1:${pgMigratePort}`;
  await waitReady(base);

  const probe = await json(base, "/api/v1/probe", { headers: auth(token) });
  assert.equal(probe.response.status, 200);
  assert.equal(probe.body.new_intel_count, 1);
  await json(base, "/api/v1/checkin", { method: "POST", headers: auth(token), body: "{}" });
  const cleared = await json(base, "/api/v1/probe", { headers: auth(token) });
  assert.equal(cleared.body.new_intel_count, 0);

  const column = execFileSync(
    "psql",
    [databaseUrl, "-Atc", "SELECT last_checkin_at FROM members WHERE id = 'mem_pg_a'"],
    { encoding: "utf8" },
  ).trim();
  assert.ok(column);
});
