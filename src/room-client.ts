import { attachDeploymentBrush, attachSpellBrush } from "./brush-input.ts";
import { ARMIES, BASE_HP, GOLD_PER_SECOND, MATCHES, campFor, inCamp, type MatchMode, type Team } from "./battlefield.ts";
import type { ArenaPoint } from "./deployment.ts";
import { createField, element } from "./field.ts";
import { drawArena } from "./renderer.ts";
import { castHint, SPELLS } from "./spells.ts";
import { connectRoom, type ConnectionState } from "./room-connection.ts";
import { formationsHidden, type RoomAction, type Snapshot, type World } from "./room-protocol.ts";
import { matchCues } from "./sound-events.ts";
import { bountyFor } from "./transformations.ts";
import { UNIT_DEFINITIONS, placementKind, type RecruitKind } from "./units.ts";
import { matchMode, roomCode } from "./match-link.ts";
import { isQueueMatch } from "./matchmaking-protocol.ts";
import { readStandings } from "./player-profile.ts";

const mode: MatchMode = matchMode(location.pathname)!;
const match = MATCHES[mode];
const matchId = new URL(location.href).searchParams.get("match");
const matched = isQueueMatch(matchId), code = roomCode(matchId);
const field = createField(mode);
const game = document.querySelector<HTMLElement>(".game")!;
const guide = element("empty-guide");
const heading = guide.querySelector("h2")!;
const instructions = guide.querySelector("p")!;
const hint = element("deploy-hint");
const play = element<HTMLButtonElement>("play"), undo = element<HTMLButtonElement>("undo"), clear = element<HTMLButtonElement>("clear");
const state = element("match-state"), scenario = element("scenario-name"), result = element("result");
const leaderboard = element<HTMLOListElement>("leaderboard");
let recordRound = 0;
let standings = "";
const empty: World = { tick: 0, units: [], arrows: [] };
const showIds = new URLSearchParams(location.search).get("ids") === "1";
let latest: Snapshot | undefined, team: Team | undefined;
let heardSnapshot = false;
const hosted = !!document.querySelector('meta[name="battle-online"]');
let fromFrame: World | undefined, frameStart = 0, frameDuration = 0, animation = 0;
let link: ConnectionState = "joining", notice = "";
let bounty: { tick: number; amount: number } | undefined;
let draft: readonly ArenaPoint[] = [], draftKind: RecruitKind = "warrior";

document.title = match.name + " · Battle Sandbox";
game.dataset.room = ""; game.dataset.mode = mode;
if (matched) game.dataset.queued = "";
element("demo-picker").hidden = element("team-tools").hidden = true;
element("room-leave").hidden = scenario.hidden = false;
if (code) {
  const button = element<HTMLButtonElement>("room-code-button"), value = element("room-code");
  value.textContent = code; button.hidden = false;
  button.setAttribute("aria-label","Copy room code " + code);
  button.setAttribute("aria-description","Copy the four-character code for this room");
  const label = button.querySelector("span")!;
  let timer = 0;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      label.textContent = "Copied";
      clearTimeout(timer); timer = window.setTimeout(() => { label.textContent = "Code"; },1500);
    } catch {
      const range = document.createRange(); range.selectNodeContents(value);
      const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
    }
  });
}

function canDraw() {
  if (link !== "online" || !team || !latest) return false;
  return latest.phase === "deploy" ? !latest.seats[team]?.ready
    : latest.phase === "running" && !!latest.world.bases?.some(base => base.team === team && base.hp > 0);
}
function paint() {
  const world = latest?.world ?? empty;
  const blend = fromFrame ? Math.min(1,(performance.now()-frameStart)/frameDuration) : 1;
  drawArena(field.ctx, fromFrame ?? world, world, blend, !latest || latest.phase === "deploy", draft, draft.length ? draftKind : field.selectedKind(), { mode, ownTeam: team, showIds, portalEntrance: spellBrush.entrance });
  if (blend < 1 && !animation) animation = requestAnimationFrame(() => { animation=0; paint(); });
}
function problem(points: readonly ArenaPoint[], kind: RecruitKind) {
  if (!team || !latest) return "Joining the match…";
  if (kind !== "miner" && !points.every(point => inCamp(mode, team!, point.x, point.y))) return "Keep the whole stroke in your " + campFor(mode, team).label + ".";
  const price = points.length * UNIT_DEFINITIONS[kind].cost, balance = latest.gold[team] ?? 0;
  return price > balance ? "This stroke costs " + price + " gold. You have " + balance + "." : "";
}

// Ranks the seated players by battles won in this match. Tied players share a place.
function showLeaderboard(snap: Snapshot, roster: readonly Team[]) {
  const wins = snap.wins;
  leaderboard.hidden = !wins || !roster.length;
  if (!wins) return;
  const count = (side: Team) => wins[side] ?? 0;
  const ranked = [...roster].sort((a, b) => count(b) - count(a));
  // The result banner is a live region, so rebuild the rows only when the standings change.
  const next = ranked.map(side => side + count(side)).join() + "/" + team;
  if (next === standings) return;
  standings = next;
  leaderboard.replaceChildren(...ranked.map(side => {
    const row = document.createElement("li"), place = document.createElement("em");
    const swatch = document.createElement("i"), total = document.createElement("b");
    place.textContent = String(1 + ranked.filter(other => count(other) > count(side)).length);
    swatch.style.setProperty("--dye", ARMIES[side].hem);
    total.textContent = count(side) + (count(side) === 1 ? " win" : " wins");
    // The spaces keep the row readable as text. A grid ignores spaces between its items.
    row.append(place, " ", swatch, (snap.names?.[side] ?? ARMIES[side].name) + (side === team ? " (you)" : ""), " ", total);
    return row;
  }));
}

function updateInterface() {
  const snap = latest;
  const closed = link === "full" || link === "expired" || link === "replaced";
  const reconnecting = link === "reconnecting", deploy = snap?.phase === "deploy", edit = canDraw();
  const live = snap?.phase === "running", countdown = snap?.phase === "countdown";
  const ready = !!(team && snap?.seats[team]?.ready);
  const ownCount = snap?.world.units.filter(unit => unit.team === team).length ?? 0;
  const name = team ? snap?.names?.[team] ?? ARMIES[team].name : "";
  const camp = team ? campFor(mode, team).label : "";
  const roster = match.teams.filter(side => snap?.seats[side]?.connected || snap?.seats[side]?.reserved);
  field.canvas.dataset.deploying = String(edit);
  field.setCasting(!!live && edit, !!deploy && edit);
  const spell = live && edit ? field.selectedSpell() : undefined;
  const miner = edit && field.selectedKind() === "miner" && !spell;
  const castingHint = spell ? castHint(spell, !!spellBrush.entrance) : miner ? "Choose a tunnel exit anywhere on the field." : "";
  field.canvas.setAttribute("aria-label", castingHint || (edit ? name + " army. Draw squads in the " + camp + "." : "Shared battlefield."));
  scenario.textContent = team ? name + " · " + match.name : match.name;
  for (const color of match.teams) {
    const seat = snap?.seats[color], tag = element(color + "-seat");
    if (snap?.names?.[color]) {
      const label=element(color+"-score").querySelector<HTMLElement>(".pennant-name")!;
      if (label.textContent !== snap.names[color]) {
        label.textContent=snap.names[color]!;
        label.title=ARMIES[color].name+" · "+snap.names[color];
      }
    }
    const offline = seat?.reserved || (reconnecting && color === team);
    const base = snap?.world.bases?.find(b => b.team === color);
    tag.hidden = closed || (!deploy && !offline && !base);
    tag.textContent = offline ? "Reconnecting" : !deploy && base ? (base.hp ? "Base " + base.hp + "/" + BASE_HP : "Base fallen") : seat?.ready ? "Ready" : seat?.connected ? "Drawing" : "Open seat";
  }
  field.setGold(team ? snap?.gold[team] : undefined);
  const rate = element("gold-rate");
  rate.hidden = !live || !edit;
  rate.textContent = bounty && snap && snap.world.tick - bounty.tick < 75 ? "+" + bounty.amount + " bounty" : "+" + GOLD_PER_SECOND + "/s";
  element("brush-tool").hidden = !edit;
  undo.hidden = clear.hidden = !edit || !deploy;
  undo.disabled = clear.disabled = !ownCount;
  undo.setAttribute("aria-description","Refund your last squad"); clear.setAttribute("aria-description","Refund your whole formation");
  play.hidden = !closed && (reconnecting || live || countdown || !snap);
  play.disabled = !closed && (link !== "online" || (!!deploy && (!edit || !ownCount)));
  element("play-label").textContent = matched && (closed || snap?.phase==="finished") ? "Find another match" :
    closed ? (code ? "Enter room code" : "Join again") : snap?.phase === "finished" ? "New round" : ready ? "Ready ✓" : "Ready";
  state.textContent = closed ? "Disconnected" : reconnecting ? "Reconnecting" : !snap ? "Joining" : deploy ? "Deployment" : countdown ? "Starting" : live ? (edit ? "Live" : "Eliminated") : "Finished";
  element("countdown").hidden = !countdown;
  element("countdown-number").textContent = String(snap?.countdown ?? 3);
  guide.hidden = !closed && !!snap && (!deploy || !!(snap.world.units.length || draft.length));
  heading.textContent = closed ? (link === "full" ? "Match unavailable" : link === "expired" ? "Seat expired" : "Seat open in another tab") : !snap ? "Joining match" : "Deploy in the " + camp;
  instructions.textContent = closed ? notice || "Join again for an open seat." : !snap ? "Connecting to the field…" : "Draw your army, then press Ready. Rivals see it when the countdown ends.";
  let status = "";
  if (deploy && snap) {
    const missing = Math.max(0, (snap.names ? Object.keys(snap.names).length : match.minimum) - roster.length);
    if (roster.some(side => snap.seats[side]?.reserved)) status = "Waiting for a player to reconnect.";
    else if (missing) status = matched ? "Waiting for matched players to arrive." :
      "Waiting for " + missing + " more player" + (missing === 1 ? "" : "s") + "." + (code ? " Share code " + code + "." : "");
    else if (ready) status = "Formation locked. Waiting for everyone to be ready.";
    else if (ownCount) status = "Press Ready when your army is set.";
  }
  if (live && !reconnecting) status = !edit ? "Your base fell. The remaining armies are still fighting." : castingHint || "Recruit in your " + camp + ". Take down the enemy " + (mode === "duel" ? "base." : "bases.");
  hint.textContent = closed ? "" : reconnecting ? "Reconnecting to your seat…" : notice || (miner ? castingHint : status);
  hint.hidden = !hint.textContent;
  result.hidden = closed || snap?.phase !== "finished";
  if (!result.hidden && snap?.outcome) {
    element("result-title").textContent = snap.outcome === "draw" ? "Draw" : (snap.names?.[snap.outcome] ?? ARMIES[snap.outcome].name) + " wins";
    element("result-detail").textContent = "Battle ended on tick " + snap.world.tick + ".";
    showLeaderboard(snap, snap.names ? match.teams.filter(side=>snap.names?.[side] !== undefined) : roster);
    if (matched && mode==="duel" && recordRound!==snap.round) {
      recordRound=snap.round;
      const line=element("global-result");
      void readStandings().then(({you})=>{
        if (!you) return;
        line.textContent="Duel rank #"+you.rank+" · "+you.wins+" W / "+you.losses+" L / "+you.draws+" D";
        line.hidden=false;
      }).catch(()=>{recordRound=0;});
    }
  }
}

game.addEventListener("brushchange", () => {
  if (field.selectedSpell() !== "wormhole") spellBrush.cancel();
  notice = ""; updateInterface(); paint();
});

function send(action: RoomAction) { notice = ""; connection.send(action); }
const spellBrush = attachSpellBrush(field.canvas, () => canDraw() && latest?.phase === "running" ? field.selectedSpell() : undefined,
  (spell, point, entrance) => send({type: SPELLS[spell].command, positions: entrance ? [entrance, point] : [point]}),
  () => { notice = ""; updateInterface(); paint(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") spellBrush.cancel(); });
const cancelStroke = attachDeploymentBrush(field.canvas, {
  canDraw: () => canDraw() && !field.selectedSpell(), selectedKind: field.selectedKind, useLive: () => latest?.phase === "running",
  livePlace(points, kind) {
    if (!team || !latest) return;
    const cost = UNIT_DEFINITIONS[kind].cost;
    let remaining = latest.gold[team] ?? 0;
    for (const point of points) {
      const issue = problem([point], kind);
      if (issue || remaining < cost) { notice = issue || "Waiting for more gold."; updateInterface(); break; }
      send({ type: UNIT_DEFINITIONS[kind].command, positions: [point] });
      remaining -= cost;
    }
  },
  preview(points, kind) {
    draftKind = kind;
    const issue = points.length ? problem(points, kind) : "";
    draft = issue ? [] : points;
    notice = issue || (points.length ? points.length + " × " + UNIT_DEFINITIONS[kind].name + " · " + (points.length * UNIT_DEFINITIONS[kind].cost) + " gold" : "");
    updateInterface(); paint();
  },
  commit(command) {
    const issue = problem(command.positions, placementKind(command.type));
    if (issue) { notice = issue; updateInterface(); }
    else send(command);
  },
});

const connection = connectRoom(mode, {
  state(value) { link = value; if (value !== "online") { heardSnapshot = false; spellBrush.cancel(); cancelStroke(); } updateInterface(); },
  joined(side) {
    if (side !== team) spellBrush.cancel();
    team = side; game.dataset.team = side; game.style.setProperty("--army", ARMIES[side].coat);
    document.title = ARMIES[side].name + " · " + match.name + " · Battle Sandbox";
    field.colorBrush(side); notice = ""; updateInterface();
  },
  error(message) { notice = message; updateInterface(); },
  snapshot(event) {
    const previous = latest;
    latest = event;
    fromFrame = undefined;
    if (hosted && heardSnapshot && previous?.phase === "running" && event.phase === "running" && previous.round === event.round) {
      const gap = event.world.tick-previous.world.tick;
      if (gap > 0 && gap <= 24) {
        fromFrame=previous.world; frameStart=performance.now(); frameDuration=Math.min(165,gap*1000/60);
      }
    }
    if (heardSnapshot && previous?.round === event.round) field.hear(previous.world,event.world,matchCues(previous,event,team));
    heardSnapshot = true;
    if (!canDraw() || (previous && previous.round !== event.round)) { spellBrush.cancel(); cancelStroke(); }
    if (previous?.round !== event.round || previous.phase !== event.phase) { notice = ""; bounty = undefined; }
    if (team && previous?.phase === "running" && event.world.tick > previous.world.tick) {
      const earned = event.world.units.reduce((sum, u) => sum + (u.killedBy === team && u.lastHitTick !== null && u.lastHitTick > previous.world.tick ? bountyFor(u) : 0), 0);
      if (earned) bounty = { tick: event.world.tick, amount: earned };
    }
    const visible = match.teams.filter(side => (!event.names || event.names[side] !== undefined) &&
      (event.phase === "deploy" || event.world.bases?.some(b => b.team === side)));
    field.updateScore(event.world, visible, formationsHidden(event.phase) ? team : undefined);
    paint(); updateInterface();
  },
});
play.addEventListener("click", () => {
  if (matched && (latest?.phase==="finished" || ["full","expired","replaced"].includes(link))) {
    connection.close(true);
    const home = new URL(element<HTMLAnchorElement>("room-leave").href);
    home.searchParams.set("find",mode); location.assign(home.href); return;
  }
  if (link !== "online") {
    if (code) location.replace(location.pathname);
    else location.reload();
    return;
  }
  cancelStroke();
  if (latest?.phase === "finished") send({ type: "new-round" });
  else if (canDraw()) send({ type: "ready" });
});
undo.addEventListener("click", () => send({ type: "undo" }));
clear.addEventListener("click", () => send({ type: "clear" }));
window.addEventListener("blur", cancelStroke);
element("room-leave").addEventListener("click", e => {
  if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) connection.close(true);
});
window.addEventListener("pagehide", () => connection.close());
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
updateInterface(); field.watchSize(paint);
