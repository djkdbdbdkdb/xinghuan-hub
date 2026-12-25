import { handleApi } from "../../../lib/handler.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function route(request) {
  const response = await handleApi(request);
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/v1/") || request.method === "OPTIONS") {
    response.headers.set("access-control-allow-origin", "*");
    response.headers.set("access-control-allow-headers", "authorization, content-type");
  }
  return response;
}

export const GET = route;
export const POST = route;
export const DELETE = route;
export const OPTIONS = route;
