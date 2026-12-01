import type { MatchStore, MatchTransition } from "./online-match.ts";
import { matchedSeats } from "./matchmaking.ts";

export type SqlValue = string | number | ArrayBuffer;
export interface Statement {
  first<T>(): Promise<T|null>;
  all<T>(): Promise<{results:T[]}>;
  run(): Promise<{meta:{changes:number}}>;
}
export interface Database {
  prepare(query: string): {bind(...values: SqlValue[]): Statement};
  batch(statements: Statement[]): Promise<{meta:{changes:number}}[]>;
}

function transitions(db: Database, key: string, previous: number | null, changes: MatchTransition) {
  const statements: Statement[] = [];
  // These statements run before the checkpoint write in one SQLite transaction. A stale writer
  // changes neither the standings nor the tickets, even if it simulated the same final tick.
  const gate = previous === null ? "NOT EXISTS (SELECT 1 FROM online_rooms WHERE id=?)"
    : "EXISTS (SELECT 1 FROM online_rooms WHERE id=? AND version=?)";
  const args = previous === null ? [key] : [key,previous];
  const match = key.slice(key.indexOf("/")+1);
  if (changes.result) {
    const {round,winner} = changes.result;
    statements.push(db.prepare(`INSERT OR IGNORE INTO duel_results (match_id,round,red,blue,winner)
      SELECT r.match_id,?,r.player,b.player,? FROM queue_tickets r JOIN queue_tickets b ON b.match_id=r.match_id
      WHERE r.team='red' AND b.team='blue' AND r.mode='duel' AND r.match_id=? AND ` + gate)
      .bind(round,winner,match,...args));
  }
  if (changes.closeAll || changes.left.length) {
    const team = changes.closeAll ? "" : " AND team IN ("+changes.left.map(()=>"?").join(",")+")";
    statements.push(db.prepare("UPDATE queue_tickets SET state='closed' WHERE match_id=?"+team+" AND "+gate)
      .bind(match,...(changes.closeAll ? [] : changes.left),...args));
  }
  return statements;
}

export function matchDatabase(db: Database): MatchStore {
  return {
    roster: (mode,id) => matchedSeats(db,mode,id),
    async read(key) {
      const row = await db.prepare("SELECT version,data FROM online_rooms WHERE id=?").bind(key)
        .first<{version:number;data:string|number[]|ArrayBuffer}>();
      if (!row) return null;
      if (typeof row.data === "string") return {version:row.version,data:row.data};
      const zipped = new Response(new Uint8Array(row.data)).body!;
      return {version:row.version,data:await new Response(zipped.pipeThrough(new DecompressionStream("gzip"))).text()};
    },
    async save(key,previous,data,now,change) {
      const expires = now + 24*60*60*1000;
      let value: string | ArrayBuffer = data;
      if (data.length > 16_384) {
        const zipped = new Response(data).body!.pipeThrough(new CompressionStream("gzip"));
        value = await new Response(zipped).arrayBuffer();
      }
      if (previous === null) {
        await db.prepare("DELETE FROM online_rooms WHERE id IN (SELECT id FROM online_rooms WHERE expires < ? LIMIT 16)").bind(now).run();
      }
      const write = previous === null
        ? db.prepare("INSERT OR IGNORE INTO online_rooms (id,version,data,expires) VALUES (?,1,?,?)").bind(key,value,expires)
        : db.prepare("UPDATE online_rooms SET version=version+1,data=?,expires=? WHERE id=? AND version=?").bind(value,expires,key,previous);
      if (change && (change.result || change.closeAll || change.left.length)) {
        const rows = await db.batch([...transitions(db,key,previous,change),write]);
        return rows[rows.length-1].meta.changes === 1;
      }
      return (await write.run()).meta.changes === 1;
    },
  };
}
