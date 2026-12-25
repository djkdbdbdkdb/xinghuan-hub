import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { handleApi } from "./lib/handler.js";
import { handleJoin } from "./lib/join.js";
import { seedDemoIfEmpty } from "./lib/demo.js";
import { openStore } from "./lib/store.js";

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
const publicDir = path.join(process.cwd(), "public");

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function toRequest(req, body) {
  const hostHeader = req.headers.host || `127.0.0.1:${port}`;
  const url = `http://${hostHeader}${req.url || "/"}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const init = { method: req.method, headers };
  if (body && body.length) init.body = body;
  return new Request(url, init);
}

async function send(res, response) {
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveStatic(urlPath, res) {
  const clean = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.normalize(path.join(publicDir, clean));
  if (!file.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  try {
    const data = await readFile(file);
    const ext = path.extname(file);
    res.writeHead(200, {
      "content-type": types[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("未找到");
  }
}

await openStore();
await seedDemoIfEmpty();

createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath === "/docs") {
      await serveStatic("/docs.html", res);
      return;
    }
    if (urlPath.startsWith("/j/") || urlPath === "/j") {
      await send(res, await handleJoin(toRequest(req, body)));
      return;
    }
    if (urlPath.startsWith("/api/")) {
      const response = await handleApi(toRequest(req, body));
      if (urlPath.startsWith("/api/v1/") || req.method === "OPTIONS") {
        response.headers.set("access-control-allow-origin", "*");
        response.headers.set("access-control-allow-headers", "authorization, content-type");
      }
      await send(res, response);
      return;
    }
    await serveStatic(urlPath, res);
  } catch {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("服务器出错");
  }
}).listen(port, host, () => {
  console.log(`星环中枢已启动 http://127.0.0.1:${port}`);
});
