import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-public-"));
process.env.DATA_DIR = dataDir;
delete process.env.CURSOR_APP_ID;
delete process.env.OWNER_PASSWORD;
delete process.env.XINGHUAN_HUB_OWNER_PASSWORD;

const { handleApi } = await import("../lib/handler.js");
const { openStore } = await import("../lib/store.js");
const { resetLimits } = await import("../lib/limits.js");

await openStore();

function request(pathname, options = {}) {
  return handleApi(new Request("http://127.0.0.1" + pathname, options));
}

async function read(response) {
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

test("public visitors cannot manage rooms, owner password can", async (t) => {
  t.after(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  const warm = await request("/api/health");
  assert.equal(warm.status, 200);

  process.env.CURSOR_APP_ID = "test-public-app";
  process.env.XINGHUAN_HUB_OWNER_PASSWORD = "generated-owner-password";
  resetLimits();

  const me = await read(await request("/api/me"));
  assert.equal(me.body.owner, false);
  assert.equal(me.body.needsLogin, true);
  assert.equal(JSON.stringify(me.body).includes("generated-owner-password"), false);

  const rooms = await read(await request("/api/rooms"));
  assert.equal(rooms.status, 401);

  const forged = await read(
    await request("/api/rooms", {
      headers: { "x-cursor-identity": "not-a-real-identity" },
    }),
  );
  assert.equal(forged.status, 401);

  const created = await read(
    await request("/api/rooms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "不该出现", goal: "匿名不能建" }),
    }),
  );
  assert.equal(created.status, 401);

  const exported = await read(await request("/api/export"));
  assert.equal(exported.status, 401);

  for (let i = 0; i < 10; i++) {
    const bad = await read(
      await request("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "wrong" }),
      }),
    );
    assert.equal(bad.status, 401);
  }
  const limited = await read(
    await request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    }),
  );
  assert.equal(limited.status, 429);

  resetLimits();
  const login = await request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "generated-owner-password" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  assert.ok(cookie);

  const ownerRooms = await read(await request("/api/rooms", { headers: { cookie } }));
  assert.equal(ownerRooms.status, 200);

  const roomA = await read(
    await request("/api/rooms", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "甲房", goal: "只给甲" }),
    }),
  );
  const roomB = await read(
    await request("/api/rooms", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "乙房秘密", goal: "只给乙" }),
    }),
  );
  const inviteA = await read(
    await request(`/api/rooms/${roomA.body.id}/members`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "甲助手" }),
    }),
  );
  await request(`/api/rooms/${roomB.body.id}/messages`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ body: "乙房里的秘密句子" }),
  });

  const listed = JSON.stringify(ownerRooms.body);
  assert.equal(listed.includes(inviteA.body.token), false);

  const seen = await read(
    await request("/api/v1/messages?since=0", {
      headers: { authorization: `Bearer ${inviteA.body.token}` },
    }),
  );
  assert.equal(seen.status, 200);
  assert.equal(JSON.stringify(seen.body).includes("乙房里的秘密句子"), false);
  assert.equal(JSON.stringify(seen.body).includes("乙房秘密"), false);

  const huge = await read(
    await request("/api/v1/messages", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inviteA.body.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ body: "字".repeat(40000) }),
    }),
  );
  assert.equal(huge.status, 413);
});
