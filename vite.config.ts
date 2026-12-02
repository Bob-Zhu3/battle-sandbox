import { defineConfig } from "vite";
import { attachRoom } from "./server/socket.ts";
import { localMatchmaking, localQueueFile } from "./server/local-matchmaking.ts";
import type { PreviewServer, ViteDevServer } from "vite";

function attachGame(server: ViteDevServer | PreviewServer) {
  if (!server.httpServer) return;
  const queue = localMatchmaking(localQueueFile());
  server.middlewares.use(queue.middleware);
  server.httpServer.once("close",() => queue.close());
  attachRoom(server.httpServer,{storedMatches:queue.matches});
}

export default defineConfig({
  plugins: [{
    name: "battle-rooms",
    configureServer: attachGame,
    configurePreviewServer: attachGame,
  }],
});
