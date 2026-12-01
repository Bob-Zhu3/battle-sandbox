import { ARRIVAL_MS, FOURTH_PLAYER_MS, PLAYER_KEY_FORMAT, QUEUE_LEASE_MS, TICKET_FORMAT, type PlayerStanding, type QueueState, type Standings } from "../src/matchmaking-protocol.ts";
import { newMatchId } from "../src/match-link.ts";
import type { MatchMode, Team } from "../src/battlefield.ts";
import type { Database } from "./match-database.ts";
import { record } from "./room.ts";

type Ticket = { id: string; mode: MatchMode; state: string; match_id: string; team: Team };
export interface MatchedSeat { player: string; team: Team; name: string; assigned: number; state: string }

export async function playerId(key: unknown) {
  if (typeof key !== "string" || !PLAYER_KEY_FORMAT.test(key)) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

export async function matchedSeats(db: Database, mode: MatchMode, match: string) {
  const rows = await db.prepare(`SELECT t.player, t.team, t.assigned, t.state, p.name
    FROM queue_tickets t JOIN players p ON p.id=t.player WHERE t.match_id=? AND t.mode=? ORDER BY t.joined,t.rowid`)
    .bind(match, mode).all<MatchedSeat>();
  return rows.results;
}

// Freeze the FIFO candidates before updating any of them. A worker can claim the entire party or none of it.
// A fourth arrival after the deadline belongs to the next group, even when it triggers the first overdue poll.
const allocate = `WITH line AS MATERIALIZED (
    SELECT id, joined, ROW_NUMBER() OVER (ORDER BY joined,seq) AS spot FROM
      (SELECT id,joined,rowid AS seq FROM queue_tickets WHERE mode=? AND state='waiting'
       ORDER BY joined,rowid LIMIT 4)
  ), party AS (
    SELECT CASE
      WHEN ?='duel' THEN CASE WHEN COUNT(*)>=2 THEN 2 ELSE 0 END
      WHEN COUNT(*)=4 AND MAX(joined)<=MAX(CASE WHEN spot=3 THEN joined END)+? THEN 4
      WHEN COUNT(*)>=3 AND MAX(CASE WHEN spot=3 THEN joined END)+?<=? THEN 3
      ELSE 0 END AS size FROM line
  )
  UPDATE queue_tickets SET state='matched', match_id=?, assigned=?,
    team=(SELECT CASE spot WHEN 1 THEN 'red' WHEN 2 THEN 'blue' WHEN 3 THEN 'violet' ELSE 'amber' END FROM line WHERE id=queue_tickets.id)
  WHERE id IN (SELECT id FROM line,party WHERE spot<=size)`;

const ranking = `WITH appearances AS (
  SELECT red AS player, winner='red' AS w, winner='blue' AS l, winner='draw' AS d FROM duel_results
  UNION ALL SELECT blue, winner='blue', winner='red', winner='draw' FROM duel_results
), scores AS (SELECT player,SUM(w) AS wins,SUM(l) AS losses,SUM(d) AS draws FROM appearances GROUP BY player),
ranked AS (SELECT p.id,p.name,wins,losses,draws,RANK() OVER (ORDER BY wins DESC) AS rank
  FROM scores JOIN players p ON p.id=scores.player)
SELECT name,wins,losses,draws,rank FROM ranked`;

async function standings(db: Database, player: string | null): Promise<Standings> {
  const leaders = db.prepare(ranking + " ORDER BY rank, name, id LIMIT 25").bind();
  const rows = await leaders.all<PlayerStanding>();
  const you = player ? await db.prepare(ranking + " WHERE id=?").bind(player).first<PlayerStanding>() : null;
  return {leaders: rows.results, ...(you ? {you} : {})};
}

export async function matchmaking(db: Database, input: unknown, now = Date.now()): Promise<QueueState | Standings | {name: string} | {error: string}> {
  if (!record(input)) return {error:"Invalid matchmaking request."};
  const player = await playerId(input.key);
  if (input.op === "standings") return standings(db, player);
  if (!player) return {error:"Enter a valid player key."};
  if (input.op === "register") {
    const name = typeof input.name === "string" ? input.name.normalize("NFKC").trim().replace(/ +/g, " ") : "";
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '_-]{0,19}$/u.test(name)) return {error:"Use 1–20 letters, numbers, spaces, apostrophes, dashes or underscores."};
    await db.prepare("INSERT OR IGNORE INTO players (id,name) VALUES (?,?)").bind(player,name).run();
  }
  const profile = await db.prepare("SELECT name FROM players WHERE id=?").bind(player).first<{name:string}>();
  if (!profile) return {error:"Player key not found. Check the key or create a player."};
  if (input.op === "register" || input.op === "recover") return profile;
  const {mode,ticket,op} = input;
  if ((mode !== "duel" && mode !== "ffa") || typeof ticket !== "string" || !TICKET_FORMAT.test(ticket) ||
      (op !== "join" && op !== "poll" && op !== "cancel")) return {error:"Invalid queue ticket."};

  const changes = [
    db.prepare("UPDATE queue_tickets SET state='closed' WHERE state='waiting' AND seen<=?").bind(now - QUEUE_LEASE_MS),
    db.prepare(`UPDATE queue_tickets SET state='closed' WHERE state='matched' AND assigned<=?
      AND NOT EXISTS (SELECT 1 FROM online_rooms WHERE id=queue_tickets.mode||'/'||queue_tickets.match_id AND expires>?)`).bind(now-ARRIVAL_MS,now),
    db.prepare(`DELETE FROM queue_tickets WHERE id IN (SELECT id FROM queue_tickets WHERE state='closed' AND seen<?
      AND (match_id IS NULL OR NOT EXISTS (SELECT 1 FROM online_rooms WHERE id=queue_tickets.mode||'/'||queue_tickets.match_id AND expires>?))
      LIMIT 16)`).bind(now-86_400_000,now),
  ];
  if (op === "join" || op === "cancel") {
    // A cancellation may arrive before its join. Remember that ticket so a delayed join cannot recreate it.
    changes.push(db.prepare("INSERT OR IGNORE INTO queue_tickets (id,player,mode,state,joined,seen) VALUES (?,?,?,?,?,?)")
      .bind(ticket,player,mode,op==="join" ? "waiting" : "closed",now,now));
  }
  if (op === "cancel") {
    changes.push(db.prepare("UPDATE queue_tickets SET state='closed' WHERE id=? AND player=? AND state='waiting'").bind(ticket,player));
  } else {
    changes.push(db.prepare("UPDATE queue_tickets SET seen=? WHERE id=? AND player=? AND state='waiting'").bind(now,ticket,player));
  }
  changes.push(db.prepare(allocate).bind(mode,mode,FOURTH_PLAYER_MS,FOURTH_PLAYER_MS,now,"q"+newMatchId(),now));
  await db.batch(changes);

  // An old retry must observe its own cancellation, even when the player has queued again.
  const lookup = op === "join"
    ? "player=? AND (id=? OR state IN ('waiting','matched')) ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END LIMIT 1"
    : "player=? AND id=?";
  const args = op === "join" ? [player,ticket,ticket] : [player,ticket];
  const row = await db.prepare("SELECT id,mode,state,match_id,team FROM queue_tickets WHERE "+lookup).bind(...args).first<Ticket>();
  if (!row || row.state==="closed") return {state:"idle"};
  if (row.state==="matched") return {state:"matched",ticket:row.id,mode:row.mode,match:row.match_id,team:row.team};
  const waiting = await db.prepare("SELECT joined FROM queue_tickets WHERE mode=? AND state='waiting' ORDER BY joined,rowid LIMIT 4")
    .bind(row.mode).all<{joined:number}>();
  const third = waiting.results[2];
  return {state:"waiting",ticket:row.id,mode:row.mode,count:waiting.results.length,
    remainingMs:row.mode==="ffa" && third ? Math.max(0,third.joined+FOURTH_PLAYER_MS-now) : null};
}
