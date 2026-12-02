import { MATCHES, type MatchMode, type Team } from "../src/battlefield.ts";
import { CLOSE, type OnlineExchange as Exchange } from "../src/room-protocol.ts";
import { TICKS_PER_SECOND } from "../src/simulation.ts";
import { Room, record, type RoomCheckpoint } from "./room.ts";
import { applyRoomMessage } from "./room-message.ts";
import { ARRIVAL_MS, isQueueMatch } from "../src/matchmaking-protocol.ts";
import { playerId, type MatchedSeat } from "./matchmaking.ts";
import { newMatchId, ROOM_CODE, roomCode } from "../src/match-link.ts";

export interface MatchTransition {
  result?: {round:number; winner:Team|"draw"};
  left: Team[];
  closeAll: boolean;
}
export interface MatchStore {
  read(key: string): Promise<{version:number; data:string} | null>;
  save(key: string, previous: number | null, data: string, now: number, change?: MatchTransition): Promise<boolean>;
  roster?(mode: MatchMode, id: string): Promise<MatchedSeat[]>;
}
interface Lease { client: string; token: string; seen: number; seq: number; disconnected?: number }
interface SavedMatch { room: RoomCheckpoint; clock: number; leases: Partial<Record<Team,Lease>>; invite?: string; assignedAt?: number; cancelled?: boolean }
const slot = (ms: number) => Math.floor(ms*TICKS_PER_SECOND/1000);
const SILENT_MS = 15_000, RESERVE_MS = 60_000;
const active = (r: Room) => r.phase === "running" || r.phase === "countdown";
const error = (message: string, close?: number): Exchange => ({events:[{type:"error",message}],close});
const empty = (): Exchange => ({events:[]});
const leaseEnds = (lease: Lease) => (lease.disconnected ?? lease.seen + SILENT_MS) + RESERVE_MS;
const occupiedAt = (match: SavedMatch, now: number) => Object.values(match.leases).some(lease => leaseEnds(lease) > now);
const codeKey = (code: string) => "code/" + code;

// The code indexes the match itself. A new group using a retired code gets a new match ID and seats.
export async function privateRoom(store: MatchStore, input: unknown, now = Date.now()) {
  if (!record(input) || (input.mode !== "duel" && input.mode !== "ffa") ||
      (input.op !== "create" && input.op !== "join")) return {error:"Choose a private game mode."};
  const typed = typeof input.code === "string" ? input.code.trim() : "";
  if (!ROOM_CODE.test(typed)) return {error:"Enter four letters or numbers."};
  const code = typed.toUpperCase();
  const {mode, op} = input;
  const request = typeof input.request === "string" ? input.request : "";
  if (op === "create" && !/^[a-f0-9]{32}$/.test(request)) return {error:"Please try creating the room again."};
  const key = codeKey(code);
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await store.read(key);
    const saved: SavedMatch | null = row ? JSON.parse(row.data) : null;
    if (saved?.invite && occupiedAt(saved, now)) {
      if (op === "join") {
        if (saved.room.state.mode !== mode) return {error:"That code is for " + MATCHES[saved.room.state.mode].name + "."};
        return {match:saved.invite};
      }
      const host = saved.leases.red;
      // A lost create reply can be retried by the original host before they claim the seat.
      if (host && host.client === request && saved.room.state.mode === mode) return {match:saved.invite, hostSeat:host.token};
      return {error:"That code is already in use.", taken:true};
    }
    if (op === "join") return {error:"No open room has that code. Check it with the host."};
    const room = new Room(mode), host = room.join()!;
    room.disconnect(host.team);
    const match = "r" + code + newMatchId();
    const state: SavedMatch = {invite:match, room:room.checkpoint(0), clock:slot(now),
      leases:{red:{client:request, token:host.resumeToken, seen:now, disconnected:now, seq:0}}};
    if (await store.save(key,row?.version ?? null,JSON.stringify(state),now)) return {match, hostSeat:host.resumeToken};
  }
  return {error:"The room is busy. Try again."};
}

export async function exchange(store: MatchStore, mode: MatchMode, id: string, input: unknown, time = Date.now): Promise<Exchange> {
  if (!record(input) || typeof input.client !== "string" || !/^[a-f0-9-]{36}$/.test(input.client)) return error("Invalid connection.",1008);
  const {op,client} = input;
  if (op !== "join" && op !== "sync" && op !== "leave" && op !== "disconnect") return error("Unknown match request.",1008);
  const commands = input.commands ?? [];
  if (!Array.isArray(commands) || commands.length > 32) return error("Send up to 32 commands at a time.",1008);
  const hello = input.hello;
  if (op === "join" && (!record(hello) || hello.type !== "join" ||
    (hello.resumeToken !== undefined && typeof hello.resumeToken !== "string") ||
    (hello.remembered !== undefined && (!Array.isArray(hello.remembered) || hello.remembered.length > MATCHES[mode].teams.length ||
      !hello.remembered.every(v => typeof v === "string"))))) return error("Invalid join request.",1008);

  const code = roomCode(id), key = code ? codeKey(code) : mode + "/" + id;
  const queued = isQueueMatch(id);
  let members: MatchedSeat[] | undefined, assigned: MatchedSeat | undefined;
  const unavailable = () => error("This match has closed. Find another match from the playground.",CLOSE.expired);
  if (queued && op === "join" && record(hello)) {
    const player = await playerId(hello.playerKey);
    if (!player) return error("Use the player key that joined this queue.",CLOSE.full);
    members = await store.roster?.(mode,id);
    assigned = members?.find(member => member.player === player);
    if (!assigned) return error("This match is reserved for its matched players.",CLOSE.full);
  }
  for (let attempt=0; attempt<8; attempt++) {
    const row = await store.read(key), now = time(), wall = slot(now);
    const saved: SavedMatch | null = row ? JSON.parse(row.data) : null;
    if (code && (!saved || saved.invite !== id || saved.room.state.mode !== mode || !occupiedAt(saved,now))) {
      return op === "disconnect" || op === "leave" ? empty() : error("This room has closed. Enter a room code to play again.",CLOSE.expired);
    }
    if (!row && op !== "join") return error("Your seat reservation has ended.",CLOSE.expired);
    if (saved?.cancelled || (assigned?.state === "closed" && saved?.room.state.phase !== "finished")) return unavailable();
    const names = members && Object.fromEntries(members.map(member => [member.team,member.name]));
    const room = saved ? Room.restore(saved.room) : new Room(mode,names);
    const leases = saved?.leases ?? {};
    const assignedAt = saved?.assignedAt ?? assigned?.assigned;
    const change: MatchTransition = {left:[],closeAll:false};
    let cancelled = false;
    let revision = saved?.room.state.revision ?? 0, clock = saved?.clock ?? wall, dirty = false;
    const start = clock;
    function advance(until: number) {
      while (clock < until && active(room)) {
        room.advance(); clock++; revision++;
        if (queued && room.outcome !== null) {
          change.closeAll = true;
          if (mode === "duel") change.result = {round:room.round,winner:room.outcome};
        }
      }
      clock = Math.max(until,clock);
    }
    function release(team: Team) {
      if (queued) {
        change.left.push(team);
        if (room.phase === "deploy" || room.phase === "countdown") cancelled = change.closeAll = true;
      }
      room.leave(team); delete leases[team];
    }

    // A reconnect includes all elapsed game time, even if the host put the room to sleep.
    // Bound one request's work. Longer gaps resume from the committed checkpoint on the next request.
    const occupied = room.sides.filter(team => leases[team]);
    if (occupied.length && occupied.every(team => leaseEnds(leases[team]!) <= now)) {
      for (const team of occupied) { release(team); revision++; }
      clock = wall; dirty = true;
    }
    const through = active(room) ? Math.min(wall,clock+180) : wall;
    const timeouts = room.sides.flatMap(team => {
      const l = leases[team];
      if (!l) return [];
      const marks = [{team,at:leaseEnds(l),release:true}];
      if (l.disconnected === undefined) marks.push({team,at:l.seen+SILENT_MS,release:false});
      return marks;
    }).sort((a,b) => a.at-b.at);
    for (const mark of timeouts) {
      if (slot(mark.at) > through) break;
      advance(slot(mark.at));
      if (mark.release) { release(mark.team); }
      else { room.disconnect(mark.team); leases[mark.team]!.disconnected = mark.at; }
      revision++; dirty = true;
    }
    const wasActive = active(room);
    advance(through);
    if (assignedAt !== undefined && room.phase === "deploy" && now-assignedAt >= ARRIVAL_MS && room.sides.some(team => !leases[team])) {
      cancelled = change.closeAll = dirty = true;
    }
    const result: Exchange = empty();
    if (cancelled) {
      dirty = true;
    } else if (clock < wall && active(room)) {
      result.retry = true; dirty = true;
    } else {
      clock = Math.max(clock,wall);
      const side = room.sides.find(team => leases[team]?.client === client);
      const lease = side && leases[side];
      let viewer = side;
      if (op === "join" && record(hello)) {
        const joined = assigned ? room.join(undefined,[],assigned.team) : lease && side ? room.join(lease.token) :
          room.join(hello.resumeToken as string | undefined,hello.remembered as string[] | undefined);
        if (!joined) return hello.resumeToken !== undefined ? error("Your seat reservation has ended.",CLOSE.expired) :
          error(room.phase === "deploy" ? "All seats are taken." : "This round is already under way.",CLOSE.full);
        leases[joined.team] = {client,token:joined.resumeToken,seen:now,seq:lease?.seq ?? 0};
        viewer = joined.team;
        result.events.push(joined); revision++; dirty = true;
      } else if (!lease || !side) {
        return op === "disconnect" || op === "leave" ? empty() : error("This connection no longer holds the seat.",CLOSE.replaced);
      } else if (op === "leave") {
        release(side); revision++; dirty = true;
      } else if (op === "disconnect") {
        if (lease.disconnected === undefined) {
          room.disconnect(side); lease.disconnected = now; revision++; dirty = true;
        }
      } else {
        if (lease.disconnected !== undefined) {
          room.join(lease.token); delete lease.disconnected; revision++; dirty = true;
        }
        if (now-lease.seen >= 4000) dirty = true;
        for (const message of commands) {
          const applied = applyRoomMessage(room,side,message,lease.seq);
          if (applied.changed) revision++;
          if (applied.changed || lease.seq !== applied.seq) dirty = true;
          lease.seq = applied.seq;
          if (applied.reply) result.events.push(applied.reply);
        }
        lease.seen = now;
      }
      if (op === "sync" || op === "join") {
        if (input.after !== revision || op === "join") result.events.push(room.snapshot(revision, viewer));
      }
    }
    if (!dirty && !(wasActive && (clock-start >= 45 || !active(room)))) return result;
    const data: SavedMatch = {room:room.checkpoint(revision),clock,leases,...(code ? {invite:id} : {}),...(queued ? {assignedAt,cancelled} : {})};
    if (await store.save(key,row?.version ?? null,JSON.stringify(data),now,queued ? change : undefined)) return cancelled ? unavailable() : result;
  }
  return {events:[],retry:true};
}
