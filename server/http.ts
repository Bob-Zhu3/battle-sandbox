import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import sirv from "sirv";
import { attachRoom } from "./socket.ts";
import { localMatchmaking } from "./local-matchmaking.ts";

export function createGameServer({ matchmakingFile = ":memory:" } = {}) {
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const serve = sirv(dist, { single: true });
  const queue = localMatchmaking(matchmakingFile);
  const http = createServer((request, response) => queue.middleware(request,response,() => serve(request,response)));
  http.once("close",() => queue.close());
  const closeRoom = attachRoom(http,{storedMatches:queue.matches});
  return { http, closeRoom };
}
