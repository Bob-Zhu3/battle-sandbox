import assets from "virtual:battle-assets";
import { isMatchId, matchMode } from "../src/match-link.ts";
import { matchDatabase, type Database } from "./match-database.ts";
import { gameApi, matchPath, privatePath, queuePath } from "./game-api.ts";
import { openHostedSocket, type WorkerContext } from "./hosted-socket.ts";
import { matchService, publicGame } from "./published-site.ts";

const noStore = {"Cache-Control":"no-store"};
function text(message: string, status: number, headers: HeadersInit = noStore) { return new Response(message,{status,headers}); }

export default {
  async fetch(request: Request, env: {DB: Database}, ctx: WorkerContext) {
    const url = new URL(request.url), path = url.pathname;
    if (path === queuePath || path === privatePath || matchPath.test(path)) return gameApi(request,env.DB);
    if (path === "/room/socket" || path === "/ffa/socket") {
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin && origin !== publicGame.origin) return text("This match belongs to a different site.",403);
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return text("A WebSocket upgrade is required.",426);
      const id = url.searchParams.get("match");
      if (id !== null && !isMatchId(id)) return text("Invalid match link.",400);
      return openHostedSocket(matchDatabase(env.DB),path === "/ffa/socket" ? "ffa" : "duel",id ?? "lobby",ctx);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed.",405);
    // Old invitations stay on their original origin so an existing player can reclaim their seat.
    if (url.origin === matchService.origin) {
      const mode = matchMode(path);
      const newMatch = mode && !url.searchParams.has("match");
      if (path === "/" || path === "/index.html" || newMatch) {
        const target = new URL(newMatch ? (mode === "duel" ? "room/" : "ffa/") : "",publicGame);
        target.search = url.search;
        return Response.redirect(target.href,302);
      }
    }
    const page = ["/","/room","/room/","/ffa","/ffa/","/index.html"].includes(path);
    const file = Object.hasOwn(assets,page?"/index.html":path) ? assets[page?"/index.html":path] : undefined;
    if (!file) return text("Page not found.",404);
    const headers = {"Content-Type":file.type,"Cache-Control":page?"no-cache":"public, max-age=31536000, immutable","X-Content-Type-Options":"nosniff"};
    if (request.method === "HEAD") return new Response(null,{headers});
    const bytes = Uint8Array.from(atob(file.data),c => c.charCodeAt(0));
    return new Response(bytes,{headers});
  },
};
