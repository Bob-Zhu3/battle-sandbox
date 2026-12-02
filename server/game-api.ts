import { publicGame } from "./published-site.ts";
import { matchDatabase, type Database } from "./match-database.ts";
import { exchange, privateRoom } from "./online-match.ts";
import { matchmaking } from "./matchmaking.ts";

export const matchPath = /^\/api\/matches\/(duel|ffa)\/(lobby|q?[a-f0-9]{20}|r[A-Z0-9]{4}[a-f0-9]{20})$/;
export const queuePath = "/api/matchmaking";
export const privatePath = "/api/private-rooms";

export async function gameApi(request: Request, db: Database) {
  const url = new URL(request.url), route = matchPath.exec(url.pathname);
  const origin = request.headers.get("Origin");
  const headers = new Headers({"Cache-Control":"no-store","Vary":"Origin"});
  const text = (message: string,status: number) => new Response(message,{status,headers});
  if (origin && origin !== url.origin && origin !== publicGame.origin) return text("This match belongs to a different site.",403);
  if (origin) headers.set("Access-Control-Allow-Origin",origin);
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers","Content-Type");
    headers.set("Access-Control-Max-Age","86400");
    return new Response(null,{status:204,headers});
  }
  if (request.method !== "POST") return text("Use POST.",405);
  if (!route && url.pathname !== queuePath && url.pathname !== privatePath) return text("Unknown route.",404);
  if (Number(request.headers.get("Content-Length")) > 16_384) return text("Command too large.",413);
  const reader = request.body?.getReader();
  if (!reader) return text("Missing command.",400);
  const decoder = new TextDecoder();
  let body = "", length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > 16_384) { void reader.cancel(); return text("Command too large.",413); }
    body += decoder.decode(part.value,{stream:true});
  }
  let input: unknown;
  try { input = JSON.parse(body + decoder.decode()); } catch { return text("Invalid JSON.",400); }
  const result = route ? await exchange(matchDatabase(db),route[1] === "duel" ? "duel" : "ffa",route[2],input)
    : url.pathname === privatePath ? await privateRoom(matchDatabase(db),input) : await matchmaking(db,input);
  return Response.json(result,{headers,status:"error" in result ? 400 : 200});
}
