import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect as dial, createServer as createRelay } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket as NodeSocket } from "ws";
import { attachRoom } from "../server/socket.ts";
import { connectRoom } from "../src/room-connection.ts";
import { ROOM_SOCKET } from "../src/room-protocol.ts";

// The browser client reads a few page globals. Node already provides WebSocket, timers and performance.
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const storage = () => {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => { items.set(key, String(value)); }, removeItem: key => { items.delete(key); } };
};
define("window", globalThis);
define("document", { querySelector: () => null });

// Longer than the one-second gap between countdown snapshots. The game uses 5 seconds.
const STALL_MS = 2000;
const place = x => ({ type: "place-warriors", positions: [{ x, y: 180 }] });

async function until(check, label) {
  const deadline = performance.now() + 15_000;
  for (;;) {
    const value = check();
    if (value) return value;
    if (performance.now() > deadline) throw Error("Timed out waiting for " + label);
    await delay(5);
  }
}

// A room server, with a relay in front of it for the browser tab. The relay can stop passing bytes in
// either direction while both sockets stay open, as a dropped Wi-Fi link or a sleeping host does.
async function field(t) {
  const server = createServer();
  const stop = attachRoom(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const links = [], tabs = [], players = [];
  const relay = createRelay(inbound => {
    const outbound = dial(port, "127.0.0.1");
    const link = { up: true, down: true, inbound };
    inbound.on("data", data => { if (link.up) outbound.write(data); });
    outbound.on("data", data => { if (link.down) inbound.write(data); });
    for (const [end, other] of [[inbound, outbound], [outbound, inbound]]) {
      end.on("error", () => {});
      end.on("close", () => other.destroy());
    }
    links.push(link);
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(async () => {
    for (const tab of tabs) tab.close();
    for (const socket of players) socket.terminate();
    for (const link of links) link.inbound.destroy();
    relay.close();
    stop();
    await new Promise(resolve => server.close(resolve));
  });

  // The game's own client, in a page served through the relay.
  function tab() {
    define("location", new URL("http://127.0.0.1:" + relay.address().port + "/room/"));
    define("sessionStorage", storage());
    define("localStorage", storage());
    const seen = { states: [], snapshots: [], errors: [], team: undefined, heard: 0 };
    const connection = connectRoom("duel", {
      state: value => seen.states.push({ value, at: performance.now() }),
      joined: team => { seen.team = team; },
      snapshot: event => { seen.snapshots.push(event); seen.heard = performance.now(); },
      error: message => seen.errors.push(message),
    }, { stallMs: STALL_MS });
    tabs.push(connection);
    return { seen, send: connection.send };
  }

  // A second player connected straight to the server.
  function player() {
    const socket = new NodeSocket("ws://127.0.0.1:" + port + ROOM_SOCKET), messages = [];
    players.push(socket);
    socket.on("open", () => socket.send(JSON.stringify({ type: "join" })));
    socket.on("message", raw => messages.push(JSON.parse(String(raw))));
    const command = (commandId, action) => socket.send(JSON.stringify({ round: 1, commandId, action }));
    return { socket, messages, command };
  }
  return { links, tab, player };
}

test("a tab whose link goes silent mid-battle reconnects after the stall limit and rejoins the fight unseen by its opponent", async t => {
  const { links, tab, player } = await field(t);
  const { seen: red, send } = tab();
  await until(() => red.team === "red" && red.snapshots.length, "Red's seat");
  const blue = player();
  await until(() => blue.messages.some(e => e.type === "joined"), "Blue's seat");
  send(place(300));
  blue.command(1, place(660));
  await until(() => red.snapshots.at(-1)?.world.units.length === 1 && blue.messages.some(e => e.type === "placement-ack"), "both purchases");
  blue.command(2, { type: "ready" });
  send({ type: "ready" });
  await until(() => red.snapshots.at(-1)?.phase === "running", "the battle");

  links[0].up = links[0].down = false;
  const dropped = await until(() => red.states.find(s => s.value === "reconnecting"), "the stall to be noticed");
  // The last snapshot over the old link, including any already in flight when the relay went silent.
  const before = red.snapshots.at(-1), quiet = dropped.at - red.heard;
  assert.ok(quiet > STALL_MS - 5 && quiet < 2 * STALL_MS, "noticed after " + Math.round(quiet) + " ms of silence");
  await until(() => red.states.at(-1).value === "online" && red.states.length === 3, "Red's return");
  assert.deepEqual(red.states.map(s => s.value), ["online", "reconnecting", "online"]);
  assert.equal(links.length, 2, "one new connection");
  assert.equal(red.team, "red");
  const back = await until(() => red.snapshots.find(e => e.revision > before.revision), "a fresh snapshot");
  assert.ok(back.world.tick > before.world.tick + STALL_MS * 60 / 1000, "the battle went on while Red was away");
  // The silent socket still held the seat until Red's new connection replaced it, so Blue never saw Red leave.
  const blueSnapshots = blue.messages.filter(e => e.type === "snapshot");
  assert.ok(blueSnapshots.every(e => e.seats.red.connected && !e.seats.red.reserved));
  assert.deepEqual(red.errors, []);
});

test("a quiet link with nothing owed is left alone, and a reply lost on it is noticed and the command resent once", async t => {
  const { links, tab, player } = await field(t);
  const { seen: red, send } = tab();
  await until(() => red.team === "red" && red.snapshots.length, "Red's seat");
  const blue = player();
  await until(() => red.snapshots.at(-1).seats.blue.connected, "Blue's seat");

  // During deployment the server sends nothing until someone acts, so silence alone proves nothing.
  links[0].up = links[0].down = false;
  await delay(1.5 * STALL_MS);
  assert.deepEqual(red.states.map(s => s.value), ["online"]);
  assert.equal(links.length, 1);

  // Red's purchase reaches the server, but its receipt and the new snapshot do not reach Red.
  links[0].up = true;
  const sent = performance.now();
  const priorRevision = red.snapshots.at(-1).revision;
  send(place(300));
  const notice = await until(() => blue.messages.find(e => e.type === "snapshot" && e.revision > priorRevision), "the room update");
  assert.deepEqual(notice.world.units, []);
  const dropped = await until(() => red.states.find(s => s.value === "reconnecting"), "the lost reply to be noticed");
  const noticed = dropped.at - sent;
  assert.ok(noticed > STALL_MS && noticed < 2 * STALL_MS, "noticed after " + Math.round(noticed) + " ms");
  await until(() => red.states.at(-1).value === "online" && red.states.length === 3, "Red's return");
  await until(() => !JSON.parse(sessionStorage.getItem("battle-room.session.v1")).pending.length, "the resent purchase's receipt");
  // The resent purchase returned its stored receipt: one Warrior, charged once.
  const latest = red.snapshots.at(-1);
  assert.deepEqual(latest.world.units.map(u => [u.id, u.team]), [[1, "red"]]);
  assert.equal(latest.gold.red, 108);
  assert.equal(links.length, 2);
  assert.deepEqual(red.errors, []);
});
