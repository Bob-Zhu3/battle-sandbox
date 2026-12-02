import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { Room } from "../server/room.ts";
import { attachRoom } from "../server/socket.ts";
import { createBattle, stepBattle } from "../src/simulation.ts";
import { CLOSE, ROOM_SOCKET, TEAM_LIMIT } from "../src/room-protocol.ts";

const place = (...positions) => ({ type: "place-warriors", positions });
const at = (x, y = 180) => ({ x, y });

test("a room rejects a whole invalid stroke and assigns authoritative units only after validation", () => {
  const room = new Room();
  room.join();
  room.join();
  assert.match(room.control("red", { type: "ready" }), /Place a squad/);
  for (const bad of [
    null, { type: "place-mages", positions: [at(100)] }, place(), place(at(470), at(480)),
    place(at(-1)), place(at(230, 361)), place(at(Infinity)), place(at(10, NaN)), place(at("20")),
    place(at(10), at(100)), place(...Array.from({ length: TEAM_LIMIT + 1 }, () => at(100))),
  ]) {
    assert.equal(typeof room.place("red", 1, 1, bad), "string");
    assert.equal(room.world.units.length, 0);
  }
  for (const badId of [undefined, 0, -1, 1.2, "1", 2 ** 53]) {
    assert.match(room.place("red", 1, badId, place(at(456))), /command ID/);
  }
  assert.match(room.place("blue", 1, 1, place(at(479.9))), /half/);
  assert.deepEqual(room.place("red", 1, 1, place({ ...at(456), id: 4000, team: "blue", hp: 900, kind: "archer" })).ack.unitIds, [1]);
  assert.deepEqual(room.place("blue", 1, 1, { type: "place-archers", positions: [at(480)] }).ack.unitIds, [2]);
  assert.deepEqual(room.world.units.map(u => [u.id, u.x, u.kind, u.team, u.hp]), [[1,456,"warrior","red",40],[2,480,"archer","blue",27]]);

  room.control("red", { type: "undo" });
  assert.deepEqual(room.world.units.map(u => u.id), [2]);
  room.place("red", 1, 2, place(at(24)));
  room.control("blue", { type: "clear" });
  assert.deepEqual(room.world.units.map(u => u.id), [3]);
});

test("receipts are scoped to a player and round, and survive Undo, a full field, and Ready", () => {
  const room = new Room();
  room.join();
  const blue = room.join();
  const first = { type: "place-archers", positions: [at(100)] };
  const accepted = room.place("red", 1, 1, first);
  assert.ok(accepted.fresh);
  assert.deepEqual(room.place("blue", 1, 1, place(at(700))).ack.unitIds, [2]);
  assert.match(room.place("red", 1, 1, place(at(100))), /different stroke/);
  assert.match(room.place("red", 1, 1, { ...first, positions: [at(101)] }), /different stroke/);
  room.control("red", { type: "undo" });
  const retry = () => assert.deepEqual(room.place("red", 1, 1, first), { ack: accepted.ack, fresh: false });
  retry();
  assert.deepEqual(room.world.units.map(u => u.id), [2]);
  assert.ok(room.place("red", 1, 2, { type: "place-archers", positions: Array.from({ length: TEAM_LIMIT }, () => at(200)) }).fresh);
  assert.equal(room.gold.red, 0);
  retry();
  room.control("red", { type: "ready" });
  retry();
  assert.equal(room.world.units.length, TEAM_LIMIT + 1);

  room.leave("blue");
  assert.equal(room.join(blue.resumeToken), undefined);
  assert.equal(room.join().team, "blue");
  assert.match(room.place("red", 1, 1, first), /round has ended/);
  room.control("red", { type: "clear" });
  const next = room.place("red", 2, 1, first);
  assert.equal(next.fresh, true);
  assert.notDeepEqual(next.ack.unitIds, accepted.ack.unitIds);
});

test("a resent Undo or Ready returns its receipt instead of acting twice, even from a restored checkpoint", () => {
  const room = new Room();
  assert.equal(room.join().controlReceipts, true);
  room.join();
  const ack = commandId => ({ type: "command-ack", round: 1, commandId });
  room.place("red", 1, 1, place(at(100)));
  room.place("red", 1, 2, place(at(150), at(150, 204)));
  // Red holds two squads: #1 is Warrior 1, #2 is Warriors 2 and 3. 120 - 3 × 12 = 84 gold.
  assert.equal(room.gold.red, 84);
  assert.deepEqual(room.command("red", 1, 3, { type: "undo" }), { ack: ack(3), fresh: true });
  assert.deepEqual(room.command("red", 1, 3, { type: "undo" }), { ack: ack(3), fresh: false });
  assert.deepEqual(room.world.units.map(u => u.id), [1], "the resent Undo leaves the first squad");
  assert.equal(room.gold.red, 108);
  assert.match(room.command("red", 1, 3, { type: "clear" }), /different command/);
  assert.match(room.command("red", 1, 1, { type: "undo" }), /different command/);
  assert.match(room.place("red", 1, 3, place(at(100))), /different stroke/);
  for (const badId of [undefined, 0, -1, 1.5, "4"]) assert.match(room.command("red", 1, badId, { type: "ready" }), /command ID/);
  assert.match(room.command("red", 2, 4, { type: "ready" }), /round has ended/);

  room.place("blue", 1, 1, place(at(700)));
  assert.deepEqual(room.command("blue", 1, 2, { type: "ready" }).fresh, true);
  assert.deepEqual(room.command("red", 1, 4, { type: "ready" }), { ack: ack(4), fresh: true });
  assert.equal(room.phase, "countdown");
  // The same Ready without its receipt would now be refused.
  assert.match(room.control("red", { type: "ready" }), /Deployment has ended/);
  const restored = Room.restore(JSON.parse(JSON.stringify(room.checkpoint(9))));
  assert.deepEqual(restored.command("red", 1, 4, { type: "ready" }), { ack: ack(4), fresh: false });
  assert.deepEqual(restored.command("red", 1, 3, { type: "undo" }), { ack: ack(3), fresh: false });
  assert.deepEqual(restored.world.units.map(u => u.id), [1, 4]);

  // New round restarts command IDs, so it keeps no receipt: its old round number turns a resend away.
  restored.phase = "finished";
  assert.deepEqual(restored.command("blue", 1, 3, { type: "new-round" }), { ack: { type: "command-ack", round: 1, commandId: 3 }, fresh: true });
  assert.equal(restored.round, 2);
  assert.match(restored.command("blue", 1, 3, { type: "new-round" }), /round has ended/);
  assert.equal(restored.round, 2);
  // Command 3 is free again in round 2. Troop IDs keep counting: 1–4 were used, so the next is 5.
  assert.deepEqual(restored.place("blue", 2, 3, place(at(700))), { ack: { type: "placement-ack", round: 2, commandId: 3, unitIds: [5] }, fresh: true });
});

test("the leaderboard counts each won battle once, survives a checkpoint and clears a seat that changes hands", () => {
  const room = new Room();
  room.join();
  room.join();
  assert.deepEqual(room.snapshot(0).wins, { red: 0, blue: 0 });
  const until = phase => {
    for (let ticks = 0; room.phase !== phase; ticks++) {
      assert.ok(ticks < 30_000, "The room never reached " + phase);
      room.advance();
    }
  };
  // Red's two Warriors beat Blue's one and then take Blue's base, as in the WebSocket duel below.
  const deploy = () => {
    assert.ok(room.place("red", room.round, 1, place(at(460, 168), at(460, 192))).ack);
    assert.ok(room.place("blue", room.round, 1, place(at(500))).ack);
    assert.equal(room.control("red", { type: "ready" }), undefined);
    assert.equal(room.control("blue", { type: "ready" }), undefined);
  };
  deploy();
  until("finished");
  assert.equal(room.outcome, "red");
  assert.deepEqual(room.snapshot(1).wins, { red: 1, blue: 0 });
  // A finished battle ignores later ticks, so its win cannot be added again.
  for (let i = 0; i < 120; i++) room.advance();
  assert.deepEqual(room.wins, { red: 1, blue: 0 });

  // A restored checkpoint keeps the count. One saved before the leaderboard existed starts at zero.
  const saved = JSON.parse(JSON.stringify(room.checkpoint(1)));
  assert.deepEqual(Room.restore(saved).snapshot(1).wins, { red: 1, blue: 0 });
  delete saved.state.wins;
  assert.deepEqual(Room.restore(saved).snapshot(1).wins, { red: 0, blue: 0 });

  // A rematch adds to the same count.
  assert.equal(room.control("blue", { type: "new-round" }), undefined);
  assert.deepEqual(room.snapshot(2).wins, { red: 1, blue: 0 });
  deploy();
  until("finished");
  assert.deepEqual(room.wins, { red: 2, blue: 0 });

  // Red leaves mid-battle. Its army still wins, but the seat is empty, so nobody is credited.
  room.control("red", { type: "new-round" });
  deploy();
  until("running");
  room.leave("red");
  assert.deepEqual(room.wins, { red: 0, blue: 0 });
  until("finished");
  assert.equal(room.outcome, "red");
  assert.deepEqual(room.wins, { red: 0, blue: 0 });
  // The next player in Red's seat starts at zero.
  room.control("blue", { type: "new-round" });
  assert.equal(room.join().team, "red");
  assert.deepEqual(room.snapshot(3).wins, { red: 0, blue: 0 });
});

test("a fresh tab reclaims its remembered team only when that player is disconnected", () => {
  const room = new Room();
  const red = room.join();
  const blue = room.join(undefined, [red.resumeToken]);
  assert.equal(blue.team, "blue");
  assert.equal(room.join(undefined, [red.resumeToken, blue.resumeToken]), undefined);
  room.leave("red");
  room.place("blue", room.round, 1, place(at(620)));
  room.disconnect("blue");
  assert.deepEqual(room.join(undefined, [red.resumeToken, blue.resumeToken]), blue);
  assert.deepEqual(room.world.units.map(u => u.id), [1]);
  assert.notEqual(room.join().resumeToken, red.resumeToken);
});

test("departing players release their seat and reset readiness without moving the other player's squad", () => {
  const room = new Room();
  assert.equal(room.join().team, "red");
  assert.equal(room.join().team, "blue");
  assert.equal(room.join(), undefined);
  room.place("blue", 1, 1, place(at(550)));
  room.place("red", 1, 1, place(at(410)));
  room.control("red", { type: "ready" });
  room.control("blue", { type: "ready" });
  room.advance();
  assert.equal(room.phase, "countdown");
  assert.equal(room.world.tick, 0);
  room.leave("blue");
  assert.deepEqual([room.round, room.phase, room.world.tick, room.seats.red.ready], [2,"deploy",0,false]);
  assert.deepEqual(room.world.units.map(u => [u.id, u.team, u.x]), [[2,"red",410]]);
  assert.equal(room.join().team, "blue");
  assert.equal(room.seats.blue.ready, false);
});

async function serve(t, options) {
  const server = createServer();
  const stop = attachRoom(server, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { stop(); await new Promise(resolve => server.close(resolve)); });
  return "ws://127.0.0.1:" + server.address().port + ROOM_SOCKET;
}

function client(url, { resumeToken, drop, answersPings = true } = {}) {
  const socket = new WebSocket(url, { autoPong: answersPings });
  const messages = [];
  socket.on("open", () => socket.send(JSON.stringify({ type: "join", resumeToken })));
  socket.on("message", raw => {
    const event = JSON.parse(raw.toString());
    if (!drop?.(event, socket)) messages.push(event);
  });
  async function wait(predicate, after = 0) {
    const deadline = performance.now() + 16000;
    while (performance.now() < deadline) {
      const event = messages.slice(after).find(predicate);
      if (event) return event;
      await delay(8);
    }
    throw Error("Timed out waiting for a room message. Last event type: " + messages.at(-1)?.type);
  }
  function send(id, round, action) {
    const key = "positions" in action ? "commandId" : "seq";
    socket.send(JSON.stringify({ [key]: id, round, action }));
  }
  // Current clients number Ready, Undo and Clear with the purchases' command IDs.
  const command = (commandId, round, action) => socket.send(JSON.stringify({ commandId, round, action }));
  return { socket, messages, wait, send, command };
}

test("deployment survives a lost five-Warrior receipt and retries return the original five IDs", async t => {
  const url = await serve(t);
  let dropped;
  const red = client(url, { drop(event, socket) {
    if (event.type !== "placement-ack") return false;
    dropped = event;
    socket.terminate();
    return true;
  } });
  const seat = await red.wait(e => e.type === "joined");
  const blue = client(url);
  await blue.wait(e => e.type === "joined");
  const stroke = place(...[120, 144, 168, 192, 216].map(x => at(x)));
  red.send(1, 1, stroke);
  const held = await blue.wait(e => e.type === "snapshot" && e.seats.red.reserved);
  assert.deepEqual([held.round, held.world.tick, held.phase, held.seats.red.connected], [1, 0, "deploy", false]);
  assert.deepEqual(held.world.units, []);
  assert.deepEqual(held.gold, {blue:120});
  const ids = dropped.unitIds;
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
  assert.equal(red.messages.some(e => e.type === "placement-ack"), false);
  const newcomer = client(url);
  assert.equal((await once(newcomer.socket, "close"))[0], CLOSE.full);

  const again = client(url, { resumeToken: seat.resumeToken });
  assert.deepEqual(await again.wait(e => e.type === "joined"), seat);
  again.send(1, 1, stroke);
  assert.deepEqual(await again.wait(e => e.type === "placement-ack"), dropped);
  again.send(1, 1, { type: "ready" }); // A fresh snapshot from the server after the retry.
  const done = e => e.type === "snapshot" && e.seats.red.ready;
  const [a, b] = await Promise.all([again.wait(done), blue.wait(done)]);
  assert.deepEqual(b.world, held.world);
  assert.deepEqual(a.world.units.map(u => u.id), ids);
  assert.equal(a.gold.red, 60);
  blue.send(1, 1, place(at(720)));
  blue.send(1, 1, {type:"ready"});
  const live = e => e.type === "snapshot" && e.phase === "running";
  const [reveal, other] = await Promise.all([again.wait(live), blue.wait(live)]);
  assert.deepEqual(reveal, other);
  assert.deepEqual(reveal.world.units.filter(u => u.team === "red").map(u => u.id), ids);
  assert.deepEqual([a.round, a.phase, a.world.tick], [1, "deploy", 0]);
});

const dropFirst = type => {
  const held = {};
  return { held, drop(event, socket) {
    if (event.type !== type || held.event) return false;
    held.event = event;
    socket.terminate();
    return true;
  } };
};

test("an Undo whose confirmation was lost is resent after reconnecting and removes only one squad", async t => {
  const url = await serve(t);
  const lost = dropFirst("command-ack");
  const red = client(url, lost);
  const seat = await red.wait(e => e.type === "joined");
  const blue = client(url);
  await blue.wait(e => e.type === "joined");
  red.send(1, 1, place(at(120)));
  red.send(2, 1, place(at(240), at(264)));
  await red.wait(e => e.type === "snapshot" && e.world.units.length === 3);
  red.command(3, 1, { type: "undo" });
  const held = await blue.wait(e => e.type === "snapshot" && e.seats.red.reserved);
  assert.deepEqual(held.world.units, []);
  assert.deepEqual(lost.held.event, { type: "command-ack", round: 1, commandId: 3 });

  const again = client(url, { resumeToken: seat.resumeToken });
  assert.deepEqual(await again.wait(e => e.type === "joined"), seat);
  again.command(3, 1, { type: "undo" });
  assert.deepEqual(await again.wait(e => e.type === "command-ack"), lost.held.event);
  again.command(4, 1, { type: "ready" });
  const done = e => e.type === "snapshot" && e.seats.red.ready;
  const [a, b] = await Promise.all([again.wait(done), blue.wait(done)]);
  assert.deepEqual(b.world.units, []);
  assert.equal(b.gold.red, undefined);
  assert.deepEqual(a.world.units.map(u => u.id), [1], "Warrior 1 survives the resent Undo");
  assert.equal(a.gold.red, 108);
  assert.deepEqual(again.messages.filter(e => e.type === "error"), []);
});

test("a Ready whose confirmation was lost returns its receipt, and both players see the countdown it started", async t => {
  const url = await serve(t);
  const lost = dropFirst("command-ack");
  const red = client(url, lost);
  const seat = await red.wait(e => e.type === "joined");
  const blue = client(url);
  await blue.wait(e => e.type === "joined");
  red.send(1, 1, place(at(300)));
  blue.send(1, 1, place(at(660)));
  await blue.wait(e => e.type === "snapshot" && e.world.units.length === 1);
  blue.command(2, 1, { type: "ready" });
  await blue.wait(e => e.type === "command-ack");
  red.command(2, 1, { type: "ready" });
  const counting = await blue.wait(e => e.type === "snapshot" && e.phase === "countdown");
  assert.deepEqual([counting.round, counting.seats.red.ready, counting.seats.blue.ready], [1, true, true]);
  await blue.wait(e => e.type === "snapshot" && e.seats.red.reserved);
  assert.deepEqual(lost.held.event, { type: "command-ack", round: 1, commandId: 2 });

  const again = client(url, { resumeToken: seat.resumeToken });
  await again.wait(e => e.type === "joined");
  const back = await again.wait(e => e.type === "snapshot");
  assert.equal(back.phase, "countdown");
  assert.deepEqual(back.world.units.map(u => u.team), ["red"]);
  assert.deepEqual(counting.world.units.map(u => u.team), ["blue"]);
  again.command(2, 1, { type: "ready" });
  assert.deepEqual(await again.wait(e => e.type === "command-ack"), lost.held.event);
  const running = await again.wait(e => e.type === "snapshot" && e.phase === "running");
  assert.deepEqual(await blue.wait(e => e.type === "snapshot" && e.revision === running.revision), running);
  const phases = blue.messages.filter(e => e.type === "snapshot").map(e => e.phase);
  assert.equal(phases.filter((phase, i) => phase === "countdown" && phases[i - 1] === "deploy").length, 1, "one countdown began");
  assert.deepEqual(again.messages.filter(e => e.type === "error"), []);
});

test("a superseded connection cannot release a seat, and expiry invalidates its token", async t => {
  const url = await serve(t, { rejoinGraceMs: 150 });
  const red = client(url);
  const seat = await red.wait(e => e.type === "joined");
  const blue = client(url);
  await blue.wait(e => e.type === "joined");
  const closed = once(red.socket, "close");
  const replacement = client(url, { resumeToken: seat.resumeToken });
  assert.deepEqual(await replacement.wait(e => e.type === "joined"), seat);
  assert.equal((await closed)[0], CLOSE.replaced);
  replacement.send(1, 1, place(at(300)));
  await replacement.wait(e => e.type === "snapshot" && e.world.units.length === 1 && e.seats.red.connected);
  replacement.socket.terminate();
  await blue.wait(e => e.type === "snapshot" && e.seats.red.reserved && e.round === 1);
  const expired = await blue.wait(e => e.type === "snapshot" && e.round === 2);
  assert.deepEqual(expired.world.units, []);
  assert.equal(expired.seats.red.reserved, false);
  const stale = client(url, { resumeToken: seat.resumeToken });
  assert.equal((await once(stale.socket, "close"))[0], CLOSE.expired);
  const fresh = client(url);
  const joined = await fresh.wait(e => e.type === "joined");
  assert.equal(joined.team, "red");
  assert.notEqual(joined.resumeToken, seat.resumeToken);
});

test("a seat whose browser stops answering pings is reserved for its return, while a tab that answers keeps its seat", async t => {
  const url = await serve(t, { heartbeatMs: 150 });
  const red = client(url);
  await red.wait(e => e.type === "joined");
  // A socket that stays open but answers nothing stands in for a laptop that went to sleep.
  const start = performance.now();
  const blue = client(url, { answersPings: false });
  const seat = await blue.wait(e => e.type === "joined");
  const closed = once(blue.socket, "close");
  const held = await red.wait(e => e.type === "snapshot" && e.seats.blue.reserved);
  // The first ping goes out 150 ms after Blue connects. Missing it is noticed at the second, 300 ms in.
  assert.ok(performance.now() - start >= 225, "a socket gets a full interval to answer");
  assert.deepEqual(held.seats, { red: { connected: true, reserved: false, ready: false }, blue: { connected: false, reserved: true, ready: false } });
  assert.equal((await closed)[0], 1006, "the server cut the socket without a closing handshake");
  await delay(600);
  assert.equal(red.socket.readyState, WebSocket.OPEN, "Red answered four more pings and kept its seat");
  const back = client(url, { resumeToken: seat.resumeToken });
  assert.deepEqual(await back.wait(e => e.type === "joined"), seat);
  const returned = await red.wait(e => e.type === "snapshot" && e.seats.blue.connected);
  assert.equal(returned.seats.red.connected, true);
});

test("a tab that floods the room is cut off after its allowance, and its return can resend a full allowance", async t => {
  const url = await serve(t);
  const red = client(url);
  const seat = await red.wait(e => e.type === "joined");
  const blue = client(url);
  await blue.wait(e => e.type === "joined");
  await red.wait(e => e.type === "snapshot" && e.seats.blue.connected);
  const seen = blue.messages.length;
  const closed = once(red.socket, "close");
  // 100 purchases, each undone. Every one served rebuilds the field and sends Blue a snapshot.
  for (let id = 1; id <= 200; id += 2) {
    red.send(id, 1, place(at(120)));
    red.command(id + 1, 1, { type: "undo" });
  }
  const [code, reason] = await Promise.race([closed, delay(10_000, [0, "Still open after 10 seconds."], { ref: false })]);
  assert.deepEqual([code, String(reason)], [1008, "Too many commands."]);
  const served = red.messages.filter(e => "commandId" in e);
  // The join spent one of the 40, and less than one more refills while the flood is served.
  assert.ok(served.length >= 39 && served.length <= 41, served.length + " commands were served");
  assert.deepEqual(served.filter(e => e.type === "error"), []);
  const held = await blue.wait(e => e.type === "snapshot" && e.seats.red.reserved, seen);
  const changes = blue.messages.slice(seen).filter(e => e.type === "snapshot" && !e.seats.red.reserved);
  assert.equal(changes.length, served.length, "Blue received a snapshot only for the commands served");
  assert.deepEqual(held.world.units, []);
  assert.equal(blue.socket.readyState, WebSocket.OPEN);

  // A reconnect resends its unconfirmed commands together. A full allowance of 40 is served.
  const back = client(url, { resumeToken: seat.resumeToken });
  assert.equal((await back.wait(e => e.type === "snapshot")).world.units.length, served.length % 2);
  await delay(100); // The message spent on the join refills.
  for (let id = 201; id <= 240; id += 2) {
    back.send(id, 1, place(at(240)));
    back.command(id + 1, 1, { type: "undo" });
  }
  await back.wait(e => e.commandId === 240);
  assert.equal(back.messages.filter(e => e.type === "placement-ack" || e.type === "command-ack").length, 40);
  assert.equal(back.socket.readyState, WebSocket.OPEN);
});

test("Blue misses a hit while disconnected, rejoins the live duel, and gets the same final result as Red", async t => {
  const url = await serve(t);
  const red = client(url);
  await red.wait(e => e.type === "joined");
  const blue = client(url);
  const seat = await blue.wait(e => e.type === "joined");
  assert.equal(seat.team, "blue");
  const { round } = await red.wait(e => e.type === "snapshot" && e.seats.blue.connected);
  red.send(1, round, place(at(325)));
  await red.wait(e => e.type === "snapshot" && e.world.units.length === 1);
  blue.send(1, round, place(at(640)));
  await blue.wait(e => e.type === "snapshot" && e.world.units.length === 1);
  red.send(1, round, { type: "ready" });
  blue.send(1, round, { type: "ready" });

  function checkWarriors(frame, hp, hitTick) {
    assert.equal(frame.round, round);
    assert.deepEqual(frame.world.units.map(u => [u.id, u.team, u.hp, u.lastHitTick]),
      [[1, "red", hp, hitTick], [2, "blue", hp, hitTick]]);
  }
  const hit = await blue.wait(e => e.type === "snapshot" && e.world.units.some(u => u.lastHitTick !== null));
  checkWarriors(hit, 30, 90);
  blue.socket.terminate();
  const reserved = await red.wait(e => e.type === "snapshot" && e.seats.blue.reserved);
  checkWarriors(reserved, 30, 90);
  const missed = await red.wait(e => e.type === "snapshot" && e.seats.blue.reserved && e.world.tick > reserved.world.tick && e.world.units[0].hp === 20);
  assert.deepEqual([missed.phase, missed.seats.blue.connected, missed.seats.red.connected], ["running", false, true]);
  checkWarriors(missed, 20, 120);

  const returned = client(url, { resumeToken: seat.resumeToken });
  assert.deepEqual(await returned.wait(e => e.type === "joined"), seat);
  const catchUp = await returned.wait(e => e.type === "snapshot");
  assert.equal(catchUp.phase, "running");
  assert.ok(catchUp.world.tick >= missed.world.tick);
  assert.deepEqual(catchUp.seats.blue, { connected: true, reserved: false, ready: true });
  checkWarriors(catchUp, 20, 120);
  const wipe = await red.wait(e => e.type === "snapshot" && e.world.tick === 180);
  checkWarriors(wipe, 0, 180);
  assert.equal(wipe.phase,"running");
  assert.deepEqual(wipe.gold,{red:126,blue:126});
  red.send(2,round,place(...[132,156,180,204,228].map(y=>at(468,y))));
  const finished = e => e.type === "snapshot" && e.phase === "finished";
  const [a, b] = await Promise.all([red.wait(finished), returned.wait(finished)]);
  assert.deepEqual(a, b);
  assert.equal(a.outcome,"red");
  assert.equal(a.world.bases.find(base=>base.team==="blue").hp,0);
  assert.deepEqual(a.world.units.slice(0,2).map(u=>u.hp),[0,0]);
  const shared = e => e.type === "snapshot" && e.revision >= catchUp.revision;
  assert.deepEqual(returned.messages.filter(shared), red.messages.filter(shared));
});

test("two WebSockets see private openings, then share the authoritative battle and base result", async (t) => {
  const url = await serve(t);
  const red = client(url);
  assert.equal((await red.wait(e => e.type === "joined")).team, "red");
  const blue = client(url);
  assert.equal((await blue.wait(e => e.type === "joined")).team, "blue");
  const third = client(url);
  const [code] = await once(third.socket, "close");
  assert.equal(code, CLOSE.full);
  const connected = await red.wait(e => e.type === "snapshot" && e.seats.blue.connected);
  const { round } = connected;
  red.send(1, round, place(at(460,168),at(460,192)));
  blue.send(1, round, place(at(500)));
  const placed = n => e => e.type === "snapshot" && e.phase === "deploy" && e.world.units.length === n;
  const [a, b] = await Promise.all([red.wait(placed(2)), blue.wait(placed(1))]);
  assert.deepEqual(a.world.units.map(u => u.team), ["red","red"]);
  assert.deepEqual(b.world.units.map(u => u.team), ["blue"]);
  assert.deepEqual(a.world.bases, b.world.bases);

  red.send(1, round, place(at(200)));
  await red.wait(e => e.type === "error" && e.message.includes("different stroke"));
  red.send(2, round, { type: "ready" });
  const waiting = await blue.wait(e => e.type === "snapshot" && e.seats.red.ready);
  assert.deepEqual([waiting.phase,waiting.world.tick], ["deploy",0]);
  red.send(2, round, { type: "clear" });
  await red.wait(e => e.type === "error" && e.message.includes("already received"));
  red.send(3, round, { type: "clear" });
  await red.wait(e => e.type === "error" && e.message.includes("already ready"));
  blue.send(2, round, { type: "ready" });
  const ended = e => e.type === "snapshot" && e.phase === "finished";
  const [endA, endB] = await Promise.all([red.wait(ended),blue.wait(ended)]);
  assert.deepEqual(endA, endB);
  assert.equal(endA.outcome, "red");
  assert.equal(endA.world.bases[1].hp, 0);
  assert.deepEqual(endA.wins, { red: 1, blue: 0 });

  for (const [peer, team] of [[red, "red"], [blue, "blue"]]) {
    const opening = peer.messages.filter(e => e.type === "snapshot" && (e.phase === "deploy" || e.phase === "countdown"));
    assert.ok(opening.some(e => e.countdown === 1));
    assert.ok(opening.every(e => e.world.units.every(u => u.team === team) && Object.keys(e.gold).join() === team));
  }
  const frames = red.messages.filter(e => e.type === "snapshot" && (e.phase === "running" || e.phase === "finished"));
  assert.ok(frames.length > 10);
  let expected = createBattle([...a.world.units, ...b.world.units].sort((x,y) => x.id - y.id));
  expected.bases = structuredClone(a.world.bases);
  for (const frame of frames) {
    while (expected.tick < frame.world.tick) expected = stepBattle(expected);
    assert.deepEqual(frame.world, JSON.parse(JSON.stringify(expected)));
    assert.deepEqual(blue.messages.find(e => e.revision === frame.revision), frame);
  }
  red.send(4, round, { type: "new-round" });
  const next = await blue.wait(e => e.type === "snapshot" && e.round === round + 1);
  assert.deepEqual(next.world, { tick: 0, units: [], arrows: [], bases: a.world.bases });
  assert.deepEqual(next.gold, {blue:120});
  assert.deepEqual(next.wins, { red: 1, blue: 0 });
  blue.send(3, round, { type: "ready" });
  await blue.wait(e => e.type === "error" && e.message.includes("round has ended"));
  blue.socket.close(CLOSE.leave, "Left room");
  const alone = await red.wait(e => e.type === "snapshot" && e.round === round + 2 && !e.seats.blue.connected);
  assert.deepEqual(alone.wins, { red: 1, blue: 0 });
});
