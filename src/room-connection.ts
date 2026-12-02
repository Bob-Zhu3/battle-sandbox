import { CLOSE, restoreUnitKinds, type ClientMessage, type ReceiptedCommand, type RoomAction, type ServerMessage, type Snapshot } from "./room-protocol.ts";
import { MATCHES, type MatchMode, type Team } from "./battlefield.ts";
import { isMatchId, roomCode } from "./match-link.ts";
import { OnlineWire } from "./online-wire.ts";
import { isQueueMatch, randomKey } from "./matchmaking-protocol.ts";
import { currentProfile } from "./player-profile.ts";

export type ConnectionState = "joining" | "online" | "reconnecting" | "full" | "expired" | "replaced";
interface Callbacks {
  state(value: ConnectionState): void;
  joined(team: Team): void;
  snapshot(value: Snapshot): void;
  error(message: string): void;
}

interface TabSession { resumeToken?: string; team?: Team; round: number; nextId: number; pending: ReceiptedCommand[] }
function emptySession(): TabSession { return { round: 0, nextId: 1, pending: [] }; }
function sessionKey(mode: MatchMode, id: string | null) {
  return (mode === "duel" ? "battle-room.session.v1" : "battle-ffa.session.v1") + (id ? "." + id : "");
}
let openingSeat: {key:string; session:TabSession} | undefined;
export function rememberHostSeat(mode: MatchMode, match: string, token: string) {
  const key = sessionKey(mode,match), session: TabSession = {...emptySession(),team:"red",resumeToken:token};
  openingSeat = {key,session};
  try { sessionStorage.setItem(key,JSON.stringify(session)); } catch { /* The opening seat also survives navigation within this page. */ }
}
function stored(storageKey: string, team?: Team): TabSession {
  try {
    const raw = team ? localStorage.getItem(storageKey + "." + team) : sessionStorage.getItem(storageKey);
    const item = JSON.parse(raw ?? "null") as TabSession | null;
    if (item && typeof item.resumeToken === "string" && Number.isSafeInteger(item.round) &&
        Number.isSafeInteger(item.nextId) && item.nextId > 0 && Array.isArray(item.pending)) return item;
  } catch { /* The tab can still reconnect from memory when storage is unavailable. */ }
  return emptySession();
}

interface Wire extends EventTarget { readyState: number; send(data: string): void; close(code?: number, reason?: string): void }

export function connectRoom(mode: MatchMode, callbacks: Callbacks, { stallMs = 5000 } = {}) {
  const id = new URL(location.href).searchParams.get("match");
  const storageKey = sessionKey(mode,id);
  let session = openingSeat?.key === storageKey ? openingSeat.session : stored(storageKey);
  openingSeat = undefined;
  let socket: Wire;
  let online = false;
  let stopped = false;
  let seq = 0;
  // Set by each server's join reply. An older server applies a resent Undo again, so controls wait for it.
  let controlReceipts = false;
  let backoff = 350;
  let retryTimer: number | undefined;
  // Whether the last snapshot showed a countdown or battle. The server then sends one every second or faster.
  let live = false;
  // When the current silence began: the last message, or the moment a reply became owed.
  let silentSince = 0;
  const onlineConfig = document.querySelector<HTMLMetaElement>('meta[name="battle-online"]');
  const service = new URL(onlineConfig?.content || "/", location.origin);
  const url = new URL(MATCHES[mode].socket, service);
  if (id !== null) url.searchParams.set("match",id);
  url.protocol = service.protocol === "https:" ? "wss:" : "ws:";
  const hosted = !!onlineConfig;
  const supportsHttp = hosted || !!roomCode(id);
  const matched = isQueueMatch(id);
  const api = new URL("/api/matches/"+mode+"/"+(id ?? "lobby"),service);
  let useHttp = matched && !hosted;

  function save() {
    try {
      if (session.resumeToken) sessionStorage.setItem(storageKey, JSON.stringify(session));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Keep the in-memory copy on this connection. */ }
    try {
      if (session.team && session.resumeToken) localStorage.setItem(storageKey + "." + session.team, JSON.stringify(session));
    } catch { /* A tab session also works without shared browser storage. */ }
  }
  function clearSession(release: boolean) {
    if (release && session.team && stored(storageKey, session.team).resumeToken === session.resumeToken) {
      try { localStorage.removeItem(storageKey + "." + session.team); } catch { /* Storage is optional. */ }
    }
    session = emptySession();
    save();
  }
  function forget(round: number | undefined, commandId: number | undefined) {
    if (session.round !== round || commandId === undefined) return;
    const index = session.pending.findIndex(entry => entry.commandId === commandId);
    if (index < 0) return;
    session.pending.splice(index, 1);
    save();
  }
  function transmit(message: ClientMessage) { socket.send(JSON.stringify(message)); }

  function connect(client = supportsHttp || matched ? (crypto.randomUUID?.() ??
    randomKey().replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5")) : "") {
    const current = socket = useHttp ? new OnlineWire(api,client) : new WebSocket(url);
    let welcomed = false, ended = false;
    const fallback = () => {
      if (stopped || current !== socket || welcomed || !supportsHttp || useHttp) return;
      useHttp = true; connect(client); current.close();
    };
    const handshake = supportsHttp && !useHttp ? window.setTimeout(fallback,2600) : undefined;
    // A link can die without closing: a dropped Wi-Fi network or a host that went to sleep sends no
    // close frame. While the server owes this tab a message (battle snapshots, or the reply to a sent
    // command), that much silence means the link is gone, so reconnect and resend.
    // The HTTPS transport times out each request instead.
    const watchdog = useHttp ? undefined : window.setInterval(() => {
      if (stopped) window.clearInterval(watchdog);
      else if (online && (live || session.pending.length > 0) && performance.now() - silentSince > stallMs) {
        current.close();
        lost(1006);
      }
    }, stallMs / 5);
    seq = 0;
    controlReceipts = false;
    socket.addEventListener("open", () => {
      if (stopped || current !== socket) return;
      const remembered = MATCHES[mode].teams.map(team => stored(storageKey, team)).flatMap(seat => seat.resumeToken ? [seat.resumeToken] : []);
      const seat = session.resumeToken ? {resumeToken:session.resumeToken} : {remembered};
      current.send(JSON.stringify({type:"join",...seat,...(supportsHttp?{client}:{}),...(matched ? {playerKey:currentProfile()?.key} : {})}));
    });
    socket.addEventListener("message", (raw) => {
      if (stopped || current !== socket || ended) return;
      silentSince = performance.now();
      const { data } = raw as MessageEvent<string>;
      const event = JSON.parse(data) as ServerMessage;
      switch (event.type) {
        case "joined": {
          welcomed = true; window.clearTimeout(handshake);
          if (session.resumeToken !== event.resumeToken) session = emptySession();
          const previous = stored(storageKey, event.team);
          if (previous.resumeToken === event.resumeToken &&
              (previous.round > session.round || (previous.round === session.round && previous.nextId >= session.nextId))) session = previous;
          session.resumeToken = event.resumeToken;
          session.team = event.team;
          controlReceipts = event.controlReceipts === true;
          save();
          callbacks.joined(event.team);
          break;
        }
        case "placement-ack":
        case "command-ack":
          forget(event.round, event.commandId);
          break;
        case "error":
          forget(event.round, event.commandId);
          callbacks.error(event.message);
          break;
        case "snapshot":
          live = event.phase === "countdown" || event.phase === "running";
          if (data.includes('"wrestler"')) restoreUnitKinds(event.world);
          if (session.round !== event.round) {
            session = { ...session, round: event.round, nextId: 1, pending: [] };
            save();
          }
          if (!online) {
            online = true;
            backoff = 350;
            callbacks.state("online");
            // Only the first snapshot on this connection authorizes retries for this round.
            const resend = session.pending.filter(entry => "positions" in entry.action || controlReceipts);
            if (resend.length !== session.pending.length) { session.pending = resend; save(); }
            for (const entry of resend) transmit(entry);
          }
          callbacks.snapshot(event);
          break;
      }
    });
    socket.addEventListener("close", raw => lost((raw as CloseEvent).code));
    function lost(code: number) {
      if (ended) return;
      ended = true;
      window.clearTimeout(handshake);
      window.clearInterval(watchdog);
      if (current !== socket) return;
      online = false;
      if (stopped) return;
      if (code === CLOSE.full) { callbacks.state("full"); return; }
      if (code === CLOSE.expired || code === CLOSE.replaced) {
        clearSession(code === CLOSE.expired);
        callbacks.state(code === CLOSE.expired ? "expired" : "replaced");
        return;
      }
      if (supportsHttp && !useHttp && !welcomed) { fallback(); return; }
      callbacks.state("reconnecting");
      retryTimer = window.setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 3000);
    }
  }

  function send(action: RoomAction) {
    if (!online || stopped || socket.readyState !== WebSocket.OPEN) return;
    if ("positions" in action || controlReceipts) {
      // Save the command before sending it, so a reply lost with the connection can be retried.
      const entry = { round: session.round, commandId: session.nextId++, action } as ReceiptedCommand;
      // Outside a battle nothing was owed until now, so an earlier quiet does not count.
      if (!live && !session.pending.length) silentSince = performance.now();
      session.pending.push(entry);
      save();
      transmit(entry);
    } else transmit({ round: session.round, seq: ++seq, action });
  }

  function close(leave = false) {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(retryTimer);
    if (!socket) return;
    if (leave) {
      clearSession(true);
      socket.close(CLOSE.leave, "Left room");
    } else socket.close();
  }
  if (id !== null && !isMatchId(id)) queueMicrotask(() => { callbacks.state("full"); callbacks.error("This room address is incomplete. Enter the host's room code."); });
  else connect();
  return { send, close };
}
