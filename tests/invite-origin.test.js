import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const dataDir = await mkdtemp(path.join(tmpdir(), "xinghuan-origin-"));
process.env.DATA_DIR = dataDir;
delete process.env.CURSOR_APP_ID;
delete process.env.PUBLIC_URL;
delete process.env.OWNER_PASSWORD;
delete process.env.XINGHUAN_HUB_OWNER_PASSWORD;

const { handleApi } = await import("../lib/handler.js");
const { handleJoin } = await import("../lib/join.js");
const { openStore } = await import("../lib/store.js");
const { HOSTED_PUBLIC_ORIGIN } = await import("../lib/public-url.js");

await openStore();

const internalHost = "https://xinghuan-hub-apps-grok-deadbeef-cursor-user1-abcd.vercel.app";

function request(origin, pathname, options = {}) {
  return new Request(origin + pathname, options);
}

async function read(response) {
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function ownerCookie(origin) {
  const login = await handleApi(
    request(origin, "/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "owner-pass" }),
    }),
  );
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie");
}

async function createInvite(origin, headers) {
  const room = await read(
    await handleApi(
      request(origin, "/api/rooms", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name: "公开地址", goal: "核对邀请主机" }),
      }),
    ),
  );
  assert.equal(room.status, 201);
  const member = await read(
    await handleApi(
      request(origin, `/api/rooms/${room.body.id}/members`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          host: "xinghuan-hub-apps-grok-deadbeef-cursor-user1-abcd.vercel.app",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ name: "外援助手" }),
      }),
    ),
  );
  assert.equal(member.status, 201);
  return member.body;
}

function assertInviteOrigin(invite, origin) {
  assert.equal(invite.inviteUrl, `${origin}/j/${invite.token}`);
  assert.match(invite.instructions, new RegExp(`邀请链接：${origin}/j/`));
  assert.match(invite.instructions, new RegExp(`GET ${origin}/api/v1/briefing`));
  assert.match(invite.checkinPrompt, new RegExp(`链接：${origin}/j/`));
  const blob = `${invite.inviteUrl}\n${invite.instructions}\n${invite.checkinPrompt}`;
  assert.equal(blob.includes("vercel.app"), false);
  assert.equal(blob.includes("evil.example"), false);
}

test("hosted invites use the public address, and invite forms stay on a relative redirect", async (t) => {
  t.after(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  process.env.OWNER_PASSWORD = "owner-pass";
  process.env.CURSOR_APP_ID = "test-hosted-app";
  delete process.env.PUBLIC_URL;

  const cookie = await ownerCookie(internalHost);
  const invite = await createInvite(internalHost, { cookie });
  assertInviteOrigin(invite, HOSTED_PUBLIC_ORIGIN);

  const page = await handleJoin(request(internalHost, `/j/${invite.token}`));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, new RegExp(`action="/j/${invite.token}/message"`));
  assert.equal(html.includes("vercel.app"), false);

  const posted = await handleJoin(
    request(internalHost, `/j/${invite.token}/message`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        host: "xinghuan-hub-apps-grok-deadbeef-cursor-user1-abcd.vercel.app",
        "x-forwarded-host": "evil.example",
      },
      body: "body=" + encodeURIComponent("公开地址上的签到消息"),
    }),
  );
  assert.equal(posted.status, 303);
  const location = posted.headers.get("location");
  assert.equal(location.startsWith(`/j/${invite.token}?done=`), true);
  assert.equal(location.includes("://"), false);
  assert.equal(location.includes("vercel.app"), false);
  assert.equal(location.includes("evil.example"), false);

  const briefing = await read(
    await handleApi(
      request(HOSTED_PUBLIC_ORIGIN, "/api/v1/briefing", {
        headers: { authorization: `Bearer ${invite.token}` },
      }),
    ),
  );
  assert.equal(briefing.status, 200);

  delete process.env.CURSOR_APP_ID;
  const localOrigin = "http://hub.local:3000";
  const localCookie = await ownerCookie(localOrigin);
  const localInvite = await createInvite(localOrigin, { cookie: localCookie });
  assertInviteOrigin(localInvite, localOrigin);

  process.env.PUBLIC_URL = "https://hub.example.test/ignored";
  const configured = await createInvite(internalHost, { cookie: localCookie });
  assertInviteOrigin(configured, "https://hub.example.test");
  delete process.env.PUBLIC_URL;
});
