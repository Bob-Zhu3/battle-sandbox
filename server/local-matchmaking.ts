import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { sqliteBinding } from "./sqlite-binding.ts";
import { gameApi, matchPath, queuePath } from "./game-api.ts";
import { isQueueMatch } from "../src/matchmaking-protocol.ts";

export const localQueueFile = () => resolve(".battle-data","matchmaking.sqlite");

export function localMatchmaking(filename: string) {
  let sqlite: DatabaseSync | undefined;
  function open() {
    if (sqlite) return sqlite;
    if (filename !== ":memory:") mkdirSync(dirname(filename),{recursive:true});
    const db = new DatabaseSync(filename);
    try {
      db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
      const migrations = readdirSync(new URL("../drizzle/",import.meta.url)).filter(name=>/^\d+_.*\.sql$/.test(name)).sort();
      for (const name of migrations.slice(version)) db.exec(readFileSync(new URL("../drizzle/"+name,import.meta.url),"utf8"));
      db.exec("PRAGMA user_version="+migrations.length+"; COMMIT");
      sqlite = db;
      return db;
    } catch (error) { db.close(); throw error; }
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/","http://"+(req.headers.host ?? "localhost"));
    const headers = new Headers();
    for (const [name,value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name,value);
    const options: RequestInit & {duplex:"half"} = {method:req.method,headers,duplex:"half"};
    if (req.method === "POST") options.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
    const result = await gameApi(new Request(url,options),sqliteBinding(open()));
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  }
  return {
    middleware(req: IncomingMessage, res: ServerResponse, next: ()=>void) {
      const path = req.url?.split("?")[0] ?? "";
      if (path !== queuePath && !isQueueMatch(matchPath.exec(path)?.[2] ?? null)) return next();
      void serve(req,res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end("Match service temporarily unavailable."); });
    },
    close() { sqlite?.close(); sqlite=undefined; },
  };
}
