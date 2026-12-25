import { handleJoin } from "../../../lib/join.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  return handleJoin(request);
}

export async function POST(request) {
  return handleJoin(request);
}
