import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { hashToken } from "../lib/ids.js";

const sqlitePort = 3481;
const pgPort = 3482;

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

async function login(base) {
  const response = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "owner-pass" }),
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie");
}

function seedMessagesSqlite(dataDir, roomId, memberId, count) {
  const db = new DatabaseSync(path.join(dataDir, "tongxi.db"));
  const insert = db.prepare(
    "INSERT INTO messages (seq, id, room_id, member_id, body, reply_to, mentions, created_at) VALUES (?, ?, ?, ?, ?, NULL, '[]', ?)",
  );
  const now = new Date().toISOString();
  db.exec("BEGIN");
  db.exec("DELETE FROM messages");
  for (let seq = 1; seq <= count; seq++) {
    insert.run(seq, `msg_bulk_${seq}`, roomId, memberId, `批量消息 ${seq} ${"内容".repeat(8)}`, now);
  }
  db.exec("COMMIT");
  db.close();
}

function seedMessagesPostgres(databaseUrl, roomId, memberId, count) {
  const values = [];
  const now = new Date().toISOString();
  for (let seq = 1; seq <= count; seq++) {
    values.push(
      `(${seq}, 'msg_bulk_${seq}', '${roomId}', '${memberId}', '批量消息 ${seq} ${"内容".repeat(8)}', NULL, '[]', '${now}')`,
    );
  }
  const sqlPath = path.join(tmpdir(), `xinghuan-seed-${process.pid}.sql`);
  writeFileSync(
    sqlPath,
    `DELETE FROM messages;\nINSERT INTO messages (seq, id, room_id, member_id, body, reply_to, mentions, created_at) VALUES ${values.join(",")};\n`,
  );
  execFileSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-f", sqlPath], { stdio: "ignore" });
}

async function roundTrip(base, cookie, roomId, token) {
  const headers = { cookie, "content-type": "application/json" };
  const exportedResponse = await fetch(base + "/api/export", { headers: { cookie } });
  assert.equal(exportedResponse.status, 200);
  const exported = await exportedResponse.json();
  const body = JSON.stringify(exported);
  assert.ok(Buffer.byteLength(body) > 32_000, "export should exceed the ordinary body cap");
  assert.equal(exported.tables.messages.length, 5001);

  const imported = await fetch(base + "/api/import", { method: "POST", headers, body });
  assert.equal(imported.status, 200, await imported.clone().text());

  const again = await (await fetch(base + "/api/export", { headers: { cookie } })).json();
  assert.equal(again.tables.messages.length, 5001);
  assert.equal(Math.max(...again.tables.messages.map((row) => Number(row.seq))), 5001);

  const posted = await fetch(base + `/api/rooms/${roomId}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ body: "导入后的新消息" }),
  });
  const postedBody = await posted.json();
  assert.equal(posted.status, 201, JSON.stringify(postedBody));
  assert.equal(Number(postedBody.message.seq), 5002);

  const briefing = await fetch(base + "/api/v1/briefing", {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(briefing.status, 200);
  return again;
}

test("sqlite export larger than 32 KB and 5000 messages imports in full", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-import-"));
  const child = start(sqlitePort, { DATA_DIR: dataDir, DATABASE_URL: "" });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${sqlitePort}`;
  await waitReady(base);
  const cookie = await login(base);
  const headers = { cookie, "content-type": "application/json" };

  const room = await (
    await fetch(base + "/api/rooms", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "导入房", goal: "完整导回" }),
    })
  ).json();
  const member = await (
    await fetch(base + `/api/rooms/${room.id}/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "导入助手" }),
    })
  ).json();
  seedMessagesSqlite(dataDir, room.id, member.memberId, 5001);

  const beforeBroken = await (await fetch(base + "/api/export", { headers: { cookie } })).json();
  await roundTrip(base, cookie, room.id, member.token);

  const broken = await fetch(base + "/api/import", {
    method: "POST",
    headers,
    body: JSON.stringify({ version: 1, tables: { rooms: beforeBroken.tables.rooms } }),
  });
  assert.equal(broken.status, 400);
  const brokenBody = await broken.json();
  assert.match(brokenBody.error.message, /原有数据没有改动/);
  const afterBroken = await (await fetch(base + "/api/export", { headers: { cookie } })).json();
  assert.equal(afterBroken.tables.messages.length, 5002);
  assert.equal(afterBroken.tables.rooms.some((row) => row.id === room.id), true);

  const anonymous = await fetch(base + "/api/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(beforeBroken) + " ".repeat(40_000),
  });
  assert.equal(anonymous.status, 401);

  const oversizedOther = await fetch(base + `/api/rooms/${room.id}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ body: "字".repeat(20_000) }),
  });
  assert.equal(oversizedOther.status, 413);
});

test("postgres export imports in full and the next message gets the next number", async (t) => {
  const admin = process.env.TEST_PG_ADMIN_URL || "postgres://xinghuan:xinghuan-local@127.0.0.1:5432/postgres";
  const databaseUrl = process.env.TEST_DATABASE_URL || "postgres://xinghuan:xinghuan-local@127.0.0.1:5432/xinghuan_import_test";
  try {
    execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", "DROP DATABASE IF EXISTS xinghuan_import_test"], { stdio: "ignore" });
    execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", "CREATE DATABASE xinghuan_import_test"], { stdio: "ignore" });
  } catch {
    assert.fail("local Postgres is required for the import sequence test");
  }

  const child = start(pgPort, { DATABASE_URL: databaseUrl, DATA_DIR: "" });
  t.after(() => {
    child.kill("SIGTERM");
  });
  const base = `http://127.0.0.1:${pgPort}`;
  await waitReady(base);
  const cookie = await login(base);
  const headers = { cookie, "content-type": "application/json" };
  const room = await (
    await fetch(base + "/api/rooms", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "序号房", goal: "导入后继续编号" }),
    })
  ).json();
  const member = await (
    await fetch(base + `/api/rooms/${room.id}/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "序号助手" }),
    })
  ).json();
  seedMessagesPostgres(databaseUrl, room.id, member.memberId, 5001);
  await roundTrip(base, cookie, room.id, member.token);

  const tokenHash = hashToken(member.token);
  const stored = execFileSync("psql", [databaseUrl, "-Atc", `SELECT token_hash FROM tokens WHERE token_hash = '${tokenHash}'`], {
    encoding: "utf8",
  }).trim();
  assert.equal(stored, tokenHash);
});
