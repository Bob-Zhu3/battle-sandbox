import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const headless = process.argv.includes("--headless");
// The control's servers keep no receipts, so the retry after the save must buy a second squad.
const control = process.argv.includes("--control");
const channel = existsSync(chromium.executablePath()) ? undefined : "chrome";
const ids = [1, 2, 3, 4, 5];
const paid = {ids, gold: 60, receipts: [[1, ids]]};
const empty = {ids: [], gold: 120, receipts: []};
const bought = {ids, gold: 60, receipts: []};
const boughtTwice = {ids: [...ids, 6, 7, 8, 9, 10], gold: 0, receipts: []};
// Disk at restart, disk after the retry, and the IDs in the retry's reply.
const expected = control ? {
  before: {restart: empty, retry: bought, unitIds: ids},
  after: {restart: bought, retry: boughtTwice, unitIds: [6, 7, 8, 9, 10]},
} : {
  before: {restart: empty, retry: paid, unitIds: ids},
  after: {restart: paid, retry: paid, unitIds: ids},
};
const folder = await mkdtemp(join(tmpdir(), "battle-crash-"));
const browsers = [];
const servers = new Set();

function message(child, type) {
  return new Promise((resolve, reject) => {
    function finish(error, value) {
      clearTimeout(timer);
      child.off("message", receive).off("exit", exited).off("error", failed);
      if (error) reject(error); else resolve(value);
    }
    const receive = packet => { if (packet.type === type) finish(null, packet); };
    const exited = (code, signal) => finish(Error("Server exited before " + type + " (" + (signal ?? code) + ")"));
    const failed = error => finish(error);
    const timer = setTimeout(() => finish(Error("Timed out waiting for server " + type)), 20_000);
    child.on("message", receive).once("exit", exited).once("error", failed);
  });
}
async function start(file, port, match, fault) {
  const child = fork(new URL("./crash-server.mjs", import.meta.url), [file, String(port), match, fault, control ? "forget" : "keep"],
    {windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"]});
  servers.add(child);
  const ready = await message(child, "listening");
  return {child, ...ready};
}
async function kill(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    assert.ok(child.kill("SIGKILL"));
    await exited;
  }
  servers.delete(child);
}

async function player(browser, team, url, prepare) {
  const context = await browser.newContext({viewport: team === "red" ? {width: 960, height: 600} : {width: 610, height: 500}});
  const page = await context.newPage();
  const events = [];
  page.on("response", async response => {
    if (response.status() !== 200 || !response.url().includes("/api/matches/")) return;
    try { events.push(...(await response.json()).events); } catch { /* The process may die mid-request. */ }
  });
  await page.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype, clear = proto.clearRect, fill = proto.fillText;
    proto.clearRect = function (...args) {
      if (this.canvas.id === "arena") window.paintedIds = [];
      return clear.apply(this, args);
    };
    proto.fillText = function (label, ...args) {
      if (this.canvas.id === "arena" && /^#\d+(?: · \d+ HP)?$/.test(label)) window.paintedIds.push(parseInt(label.slice(1),10));
      return fill.call(this, label, ...args);
    };
  });
  if (prepare) await prepare(page);
  await page.goto(url);
  await page.waitForFunction(team => document.querySelector(".game")?.dataset.team === team &&
    document.querySelector("#arena").dataset.deploying === "true" && document.querySelector("#gold-balance").textContent === "120", team);
  return {context, page, events};
}

async function caption(peers, stage, detail) {
  if (headless) return;
  await Promise.all(peers.map(({page}) => page.evaluate(([stage, detail]) => {
    let panel = document.getElementById("crash-caption");
    if (!panel) {
      panel = document.createElement("aside");
      panel.id = "crash-caption";
      panel.style.cssText = "position:fixed;z-index:5;top:22%;left:50%;transform:translateX(-50%);padding:6px 13px;background:#fff;color:#252e2a;border:1px solid #252e2a;border-radius:6px;text-align:center;pointer-events:none;font:600 14px system-ui;width:max-content;max-width:94vw";
      panel.append(document.createElement("strong"), document.createElement("br"), document.createElement("span"));
      document.body.append(panel);
    }
    panel.firstElementChild.textContent = stage;
    panel.lastElementChild.textContent = detail;
  }, [stage, detail])));
}

async function verifyOpening(peers, army, gold) {
  for (const [i, {page, events}] of peers.entries()) {
    const ids = i === 0 ? army : [];
    await page.waitForFunction(({count, balance, ids}) =>
      document.querySelector("#red-count").textContent === count &&
      document.querySelector("#gold-balance").textContent === balance &&
      window.paintedIds?.slice().sort((a,b) => a-b).join() === ids,
      {count:i === 0 ? String(army.length) : "?", balance:i === 0 ? String(gold) : "120", ids:ids.join()});
    const deadline = Date.now() + 8000;
    const snapshot = () => events.slice(events.findLastIndex(e => e.type === "joined") + 1)
      .findLast(e => e.type === "snapshot" && e.phase === "deploy" && e.world.units.length === ids.length);
    while (!snapshot() && Date.now() < deadline) await delay(40);
    const view = snapshot();
    assert.ok(view);
    assert.deepEqual(view.world.units.map(u => [u.id,u.team,u.kind]), ids.map(id => [id,"red","warrior"]));
    assert.deepEqual(view.gold, i === 0 ? {red:gold} : {blue:120});
  }
  if (!army.length) return;
  // Blue buys one distant Warrior so both players can ready and see Red's recovered squad.
  const blue = peers[1].page;
  await blue.reload();
  await blue.waitForFunction(() => document.querySelector(".game").dataset.team === "blue" &&
    document.querySelector("#arena").dataset.deploying === "true");
  await blue.getByRole("button",{name:"Warrior",exact:true}).click();
  const arena = blue.locator("#arena"), box = await arena.boundingBox();
  await arena.click({position:{x:Math.floor(box.width * 0.8), y:Math.floor(box.height * 0.62)}});
  await blue.waitForFunction(() => document.querySelector("#blue-count").textContent === "1");
  await Promise.all(peers.map(({page}) => page.getByRole("button",{name:"Ready",exact:true}).click()));
  for (const {page, events} of peers) {
    await page.waitForFunction(ids => document.querySelector("#match-state").textContent === "Live" && document.querySelector("#red-count").textContent === String(ids.length) &&
      ids.every(id => window.paintedIds?.includes(id)), army);
    const live = () => events.find(e => e.type === "snapshot" && e.phase === "running");
    const until = Date.now() + 5000;
    while (!live() && Date.now() < until) await delay(25);
    assert.ok(live(), "The observer received the revealed army");
    assert.deepEqual(live().world.units.filter(u => u.team === "red").map(u => u.id), army);
  }
}

async function demo(fault) {
  const file = join(folder, fault + ".sqlite");
  const match = randomBytes(10).toString("hex");
  const want = expected[fault];
  const original = await start(file, 0, match, fault);
  assert.equal(original.value, null);
  const url = "http://127.0.0.1:" + original.port + "/room/?match=" + match + "&ids=1";
  const retry = Promise.withResolvers();
  const attempts = [];
  const peers = [];
  console.log("\n" + (fault === "before" ? "1. Crash immediately BEFORE saving" : "2. Crash immediately AFTER saving, before replying"));
  try {
    const red = await player(browsers[0], "red", url, page => page.route("**/api/matches/duel/*", async route => {
      const command = route.request().postDataJSON()?.commands?.find(c => c.action?.type === "place-warriors");
      if (command) {
        attempts.push(command);
        if (attempts.length === 1) console.log("   Red sent round " + command.round + ", command " + command.commandId + " (" + command.action.positions.length + " Warriors).");
        // Let the new server report the on-disk state before the browser's own retry arrives.
        if (attempts.length > 1) await retry.promise;
      }
      await route.continue().catch(() => {});
    }));
    peers.push(red);
    peers.push(await player(browsers[1], "blue", url));
    const title = fault === "before" ? "Case 1 · Kill before the save" : "Case 2 · Kill after the save, before the reply";
    await caption(peers, title, control ? "Control · this server keeps no receipts" : "Red draws five Warriors at 12 gold each.");
    if (!headless) await delay(700);
    await red.page.bringToFront();
    await red.page.getByRole("button", {name:"Warrior", exact:true}).click();
    const box = await red.page.locator("#arena").boundingBox();
    const fieldAtStart = await red.page.evaluate(({x,y}) => document.elementFromPoint(x,y)?.id,
      {x:box.x+200, y:box.y+box.height/2});
    assert.equal(fieldAtStart, "arena", "Red's pointer starts on the arena");
    await red.page.evaluate(() => {
      window.demoStroke = [];
      for (const name of ["pointerdown","pointerup","pointercancel","lostpointercapture"]) {
        window.addEventListener(name,e=>window.demoStroke.push([name,e.target.id,e.clientX,e.clientY]),true);
      }
    });
    await red.page.mouse.move(box.x + 200, box.y + box.height / 2);
    await red.page.mouse.down();
    await red.page.mouse.move(box.x + 296, box.y + box.height / 2, {steps: 8});
    const boundary = message(original.child, "boundary");
    await red.page.mouse.up();
    const stopped = await boundary.catch(async error => {
      console.error("Stroke diagnostic", await red.page.evaluate(() => ({
        input:window.demoStroke, phase:document.getElementById("match-state").textContent,
        hint:document.getElementById("deploy-hint").textContent,
      })), red.events.filter(e => e.type === "error").map(e => e.message));
      throw error;
    });
    assert.equal(stopped.fault, fault);
    assert.equal(attempts[0].action.positions.length, 5);
    assert.equal(red.events.some(e => e.type === "placement-ack"), false);
    await kill(original.child);
    console.log("   Killed server PID " + stopped.pid + " before Red received a reply.");
    const restarted = await start(file, original.port, match, "off");
    assert.notEqual(restarted.pid, stopped.pid);
    assert.deepEqual(restarted.value, want.restart);
    const disk = restarted.value;
    console.log("   Restarted PID " + restarted.pid + " from disk: Warriors [" + disk.ids + "], " + disk.gold + " gold, " + disk.receipts.length + " receipt(s).");
    await caption(peers, title, "Recovered from disk · " + disk.ids.length + " Warriors · " + disk.gold + " red gold · " + disk.receipts.length + " saved receipts");
    if (!headless) await delay(1700);
    retry.resolve();
    const ackDeadline = Date.now() + 12_000;
    while (!red.events.some(e => e.type === "placement-ack") && Date.now() < ackDeadline) await delay(40);
    const ack = red.events.find(e => e.type === "placement-ack");
    assert.ok(ack, "The buyer receives a purchase receipt after retry");
    const state = message(restarted.child, "state");
    restarted.child.send("inspect");
    assert.deepEqual((await state).value, want.retry, "Durable balance, army and receipt after retry");
    assert.deepEqual(ack, {type:"placement-ack", round:attempts[0].round, commandId:attempts[0].commandId, unitIds:want.unitIds});
    const {ids: army, gold} = want.retry;
    await verifyOpening(peers, army, gold);
    assert.ok(attempts.length >= 2, "The actual browser resent the purchase");
    for (const attempt of attempts.slice(1)) assert.deepEqual(attempt, attempts[0]);
    if (want.retry === boughtTwice) {
      console.log("   CONTROL  The identical retry bought a second squad: Warriors " + army[0] + "–" + army.at(-1) + ", " + gold + " red gold.");
      await caption(peers, title, "Double charge · Warriors " + army[0] + "–" + army.at(-1) + " · " + gold + " red gold");
    } else {
      console.log("   PASS  Red automatically retried round " + ack.round + ", command " + ack.commandId +
        ". Both browsers drew Warriors 1–5. Red has 60 gold. " + (want.retry.receipts.length ? "One purchase receipt on disk." : "No receipt on disk."));
      await caption(peers, title, "Retry verified · Warrior IDs " + ack.unitIds.join(", ") + " · " + gold + " red gold");
    }
    if (!headless) await delay(2500);
  } finally {
    retry.resolve();
    await Promise.all(peers.map(peer => peer.context.close()));
    for (const child of [...servers]) await kill(child);
    for (const suffix of ["", "-shm", "-wal"]) await rm(file + suffix, {force: true});
  }
}

try {
  for (const [index, width] of [960, 610].entries()) browsers.push(await chromium.launch({channel, headless,
    args: ["--force-device-scale-factor=1", "--disable-backgrounding-occluded-windows",
      "--window-position=" + (index ? 955 : 0) + ",35", "--window-size=" + (width + 16) + ",690"]}));
  if (control) console.log("\nControl run: this server keeps no purchase receipts, so the crash after the save should charge Red twice.");
  await demo("before");
  await demo("after");
  console.log("\n" + (control ? "The control reproduced the double charge." : "Both crash boundaries passed."));
} finally {
  for (const child of [...servers]) await kill(child);
  await Promise.all(browsers.map(browser => browser.close()));
  await rmdir(folder);
}
