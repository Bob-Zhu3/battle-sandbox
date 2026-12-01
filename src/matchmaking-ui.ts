import type { MatchMode } from "./battlefield.ts";
import { randomKey, TICKET_FORMAT, type QueueState } from "./matchmaking-protocol.ts";
import { currentProfile, LobbyInputError, lobbyRequest, readStandings, rememberProfile } from "./player-profile.ts";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const picker = element<HTMLDetailsElement>("demo-picker");
const dock = element("queue-status"), message = element("queue-message");
const profile = element<HTMLDialogElement>("player-dialog"), board = element<HTMLDialogElement>("standings-dialog");
const form = element<HTMLFormElement>("player-form"), input = element<HTMLInputElement>("player-input");
const cancel = element<HTMLButtonElement>("queue-cancel");
type Search = {mode:MatchMode; ticket:string; op:"join"|"poll"|"cancel"};
const ticketKey = "battle.queue.v1";
let search: Search | undefined, pendingMode: MatchMode | undefined;
let restoring = false, busy = false, timer = 0, leaving = false;
let afterCancel: string | undefined;
let registrationKey = randomKey();

function saveSearch(next?: Search) {
  search = next;
  try {
    if (next) sessionStorage.setItem(ticketKey,JSON.stringify(next));
    else sessionStorage.removeItem(ticketKey);
  } catch { /* A search can still run in this tab. */ }
}
function roomURL(mode: MatchMode, match: string) {
  const url = new URL(mode==="duel" ? "room/" : "ffa/",element<HTMLAnchorElement>("room-leave").href);
  url.searchParams.set("match",match);
  return url.href;
}
function drawDock(title:string, detail:string) {
  dock.hidden=false;
  element("queue-title").textContent=title;
  if (message.textContent !== detail) message.textContent=detail;
  cancel.textContent=search ? "Cancel" : "Close";
  cancel.disabled=search?.op==="cancel";
}
function schedule(ms: number) {
  clearTimeout(timer);
  timer=window.setTimeout(() => void sync(),ms);
}
async function sync() {
  if (busy || !search || leaving) return;
  const request = search;
  busy=true;
  let nextPoll=1500;
  try {
    const reply = await lobbyRequest<QueueState>({...request,key:currentProfile()?.key});
    if (search !== request || leaving) { nextPoll=0; return; }
    if (reply.state==="matched") {
      saveSearch();
      leaving=true;
      location.assign(roomURL(reply.mode,reply.match));
      return;
    }
    if (reply.state==="idle") {
      saveSearch();
      if (request.op==="cancel") {
        dock.hidden=true;
        if (afterCancel) { leaving=true; location.assign(afterCancel); }
      }
      else drawDock("Search ended","Open Play modes to find another match.");
      return;
    }
    saveSearch({ticket:reply.ticket,mode:reply.mode,op:"poll"});
    const title = reply.mode==="duel" ? "Finding a duel" : "Finding a free-for-all";
    const detail = reply.remainingMs!==null ? "3 players · fourth seat open for "+Math.ceil(reply.remainingMs/1000)+"s"
      : reply.count+" / "+(reply.mode==="duel" ? "2 players" : "4 players · starts with 3");
    drawDock(title,detail);
    if (reply.remainingMs!==null) nextPoll=Math.min(1000,Math.max(100,reply.remainingMs));
  } catch (error) {
    if (search===request && error instanceof LobbyInputError) {
      saveSearch(); drawDock("Search ended",error.message);
    } else if (search===request) drawDock("Reconnecting to queue","Trying again…");
  } finally {
    busy=false;
    if (search && !leaving) schedule(search.op==="cancel" && request.op!=="cancel" ? 0 : nextPoll);
  }
}
function start(mode: MatchMode) {
  picker.open=false;
  if (search) { void sync(); return; }
  afterCancel=undefined;
  if (!currentProfile()) { pendingMode=mode; openProfile(); return; }
  saveSearch({mode,ticket:randomKey(),op:"join"});
  drawDock(mode==="duel" ? "Finding a duel" : "Finding a free-for-all","Joining the queue…");
  void sync();
}
function setForm(recover: boolean) {
  restoring=recover;
  form.hidden=false;
  element("player-saved").hidden=true;
  element("player-error").textContent="";
  element("player-heading").textContent=recover ? "Restore player" : "Your player";
  element("player-label").textContent=recover ? "Private recovery key" : "Display name";
  input.value=""; input.type=recover ? "password" : "text"; input.maxLength=recover ? 48 : 20;
  input.setAttribute("autocomplete",recover ? "off" : "nickname");
  element("player-save").textContent=recover ? "Restore player" : pendingMode ? "Find match" : "Save player";
  element("player-switch").textContent=recover ? "Use a display name" : "Use a recovery key";
  input.focus();
}
function openProfile() {
  picker.open=false;
  const saved=currentProfile();
  if (!profile.open) profile.showModal();
  element("manual-player-key").hidden=true;
  element("copy-player-key").textContent="Copy recovery key";
  if (!saved) return setForm(false);
  element("player-heading").textContent="Player profile";
  element("profile-name").textContent=saved.name;
  element("player-saved").hidden=false;
  element<HTMLButtonElement>("restore-player").disabled=!!search;
  form.hidden=true;
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-find]")) {
  button.addEventListener("click",()=>start(button.dataset.find==="ffa" ? "ffa" : "duel"));
}
cancel.addEventListener("click",()=>{
  if (!search) { dock.hidden=true; return; }
  saveSearch({...search,op:"cancel"});
  drawDock("Leaving the queue","Cancelling…");
  void sync();
});
picker.addEventListener("click",event=>{
  const anchor=event.target instanceof Element ? event.target.closest("a") : null;
  if (!search || !anchor || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  afterCancel=anchor.href;
  picker.open=false;
  cancel.click();
});
element("open-profile").addEventListener("click",()=>{pendingMode=undefined;openProfile();});
element("player-switch").addEventListener("click",()=>setForm(!restoring));
element("restore-player").addEventListener("click",()=>setForm(true));
profile.addEventListener("close",()=>{
  const manual=element<HTMLInputElement>("manual-player-key");
  manual.value=""; manual.hidden=true; input.value=""; pendingMode=undefined;
});
for (const dialog of [profile,board]) dialog.querySelector("button.dialog-close")?.addEventListener("click",()=>dialog.close());
form.addEventListener("submit",async event=>{
  event.preventDefault();
  const submit=element<HTMLButtonElement>("player-save");
  if (submit.disabled) return;
  submit.disabled=true;
  const key=restoring ? input.value.trim().replace(/[\s-]/g,"").toLowerCase() : registrationKey;
  try {
    const saved=await lobbyRequest<{name:string}>(restoring ? {op:"recover",key} : {op:"register",key,name:input.value});
    rememberProfile({name:saved.name,key});
    registrationKey=randomKey();
    if (!profile.open) return;
    const mode=pendingMode;
    if (mode) { profile.close(); start(mode); }
    else openProfile();
  } catch (error) { element("player-error").textContent=error instanceof Error ? error.message : "Could not save player."; }
  finally { submit.disabled=false; }
});
element("copy-player-key").addEventListener("click",async()=>{
  const key=currentProfile()?.key;
  if (!key) return;
  try { await navigator.clipboard.writeText(key); element("copy-player-key").textContent="Key copied"; }
  catch {
    const manual=element<HTMLInputElement>("manual-player-key");
    manual.value=key;manual.hidden=false;manual.focus();manual.select();
  }
});
element("open-standings").addEventListener("click",async()=>{
  picker.open=false;
  const note=element("standings-note"), table=element<HTMLTableElement>("standings-table");
  table.hidden=true; note.textContent="Loading…"; board.showModal();
  try {
    const {leaders,you}=await readStandings();
    note.textContent=you ? "Your rank #"+you.rank+" · "+you.wins+" W / "+you.losses+" L / "+you.draws+" D"
      : leaders.length ? "Public duels · ranked by wins" : "The first completed public duel opens the standings.";
    table.tBodies[0].replaceChildren();
    for (const row of leaders) {
      const tr=table.tBodies[0].insertRow();
      for (const value of [row.rank,row.name,row.wins,row.losses,row.draws]) tr.insertCell().textContent=String(value);
    }
    table.hidden=!leaders.length;
  } catch { note.textContent="Standings are temporarily unavailable."; }
});
window.addEventListener("online",()=>{ if(search) schedule(0); });
document.addEventListener("visibilitychange",()=>{ if(!document.hidden && search) schedule(0); });
try {
  const saved=JSON.parse(sessionStorage.getItem(ticketKey) ?? "null");
  if (saved && currentProfile() && TICKET_FORMAT.test(saved.ticket) && ["duel","ffa"].includes(saved.mode) && ["join","poll","cancel"].includes(saved.op)) search=saved;
} catch { /* A fresh tab opens the playground. */ }
const url=new URL(location.href), mode=url.searchParams.get("find");
if (mode==="duel" || mode==="ffa") { url.searchParams.delete("find"); history.replaceState(null,"",url); }
if (search) { drawDock("Finding your match","Rejoining the queue…"); void sync(); }
else if (mode==="duel" || mode==="ffa") start(mode);
