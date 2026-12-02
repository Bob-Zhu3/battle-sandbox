import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { ROOM_SOCKET } from "../src/room-protocol.ts";

// Ready and Undo use the purchases' command IDs and receipts. Lose one reply after the
// server acted and one request before the server saw it; the game itself resends both.
export async function runCommandRetry({ openPlayer, move, checkCanvas, capture, headed }) {
  const sent = [], delivered = [], joins = [], redSnapshots = [], redErrors = [];
  const gates = new Map();
  const close = { code: 4010, reason: "Demo connection lost" };
  let connections = 0, dropAck, dropRequest, droppedAck, droppedRequest;
  const holdNextJoin = () => {
    const gate = Promise.withResolvers();
    gates.set(connections + 1, gate);
    return gate;
  };

  async function interceptRed(page) {
    await page.routeWebSocket(url => url.pathname === ROOM_SOCKET, route => {
      const connection = ++connections;
      const server = route.connectToServer();
      route.onMessage(async raw => {
        const message = JSON.parse(String(raw));
        if (message.type === "join") await gates.get(connection)?.promise;
        if (message.action && !("positions" in message.action)) {
          sent.push({ connection, message });
          if (dropRequest?.(message)) {
            droppedRequest = message; dropRequest = undefined;
            await Promise.all([server.close(close), route.close(close)]);
            return;
          }
        }
        server.send(raw);
      });
      server.onMessage(async raw => {
        const event = JSON.parse(String(raw));
        if (event.type === "joined") joins.push(event);
        if (event.type === "snapshot") redSnapshots.push(event);
        if (event.type === "error") redErrors.push(event.message);
        if (event.type === "command-ack") {
          if (dropAck) {
            // The server already applied this command before replying.
            droppedAck = event; dropAck = undefined;
            await Promise.all([server.close(close), route.close(close)]);
            return;
          }
          delivered.push({ connection, event });
        }
        route.send(raw);
      });
    });
  }
  // Each stroke ends a few units past its last sample, so window scaling cannot drop a Warrior.
  async function stroke(player, x, ys) {
    await player.page.getByRole("button", { name: "Warrior", exact: true }).click();
    await move(player, x, ys[0]);
    await player.page.mouse.down();
    for (const y of [...ys.slice(1), ys.at(-1) + 4]) {
      await move(player, x, y);
      if (headed) await delay(150);
    }
    await player.page.mouse.up();
  }
  const pending = page => page.evaluate(() => JSON.parse(sessionStorage.getItem("battle-room.session.v1." + new URL(location.href).searchParams.get("match"))).pending);
  const seat = (player, text) => player.page.waitForFunction(text =>
    document.querySelector("#red-seat").textContent === text, text, timeout);
  const count = (player, n) => player.page.waitForFunction(n =>
    document.querySelector("#red-count").textContent === String(n), n, timeout);
  const timeout = { timeout: 10_000 };
  const units = frame => frame.world.units.map(({ id, team, kind, x, y }) => ({ id, team, kind, x, y }));

  const red = await openPlayer("red", 960, 600, 8, interceptRed);
  const blue = await openPlayer("blue", 600, 480, 992);
  const players = [red, blue];
  await seat(blue, "Drawing");
  await red.page.waitForFunction(() => document.querySelector("#blue-seat").textContent === "Drawing", null, timeout);
  await stroke(red, 312, [120, 144, 168]);
  await count(red, 3);
  await stroke(blue, 648, [132, 156]);
  await blue.page.waitForFunction(() => document.querySelector("#blue-count").textContent === "2", null, timeout);
  await stroke(red, 264, [120, 144]);
  await count(red, 5);
  console.log("1. Red draws two squads: Warriors 1–3, then Warriors 6–7 after Blue's 4–5.");
  await capture(players, "Red has two squads", 700);

  // Case 1: the server applies Undo, then the confirmation is lost with the connection.
  const firstReturn = holdNextJoin();
  dropAck = true;
  await red.page.locator("#undo").click();
  try {
    await seat(blue, "Reconnecting");
    await count(blue, "?");
    await red.page.waitForFunction(() => document.querySelector("#match-state").textContent === "Reconnecting", null, timeout);
    const undo = { round: 1, commandId: 3, action: { type: "undo" } };
    assert.deepEqual(droppedAck, { type: "command-ack", round: 1, commandId: 3 });
    assert.deepEqual(sent.map(s => s.message), [undo]);
    assert.deepEqual(await pending(red.page), [undo], "Red saved its Undo before sending it");
    assert.deepEqual(units(blue.frames.at(-1)).map(u => u.id), [4, 5]);
    console.log("2. The server undid Warriors 6–7. Red's confirmation was lost. Blue sees only its own two Warriors.");
    await capture(players, "Undo applied, confirmation lost", 1500);
    if (headed) await delay(1200);
  } finally { firstReturn.resolve(); }
  await red.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("battle-room.session.v1." + new URL(location.href).searchParams.get("match"))).pending.length === 0, null, timeout);
  await Promise.all([count(red, 3), count(blue, "?")]);
  assert.deepEqual(sent.map(s => s.connection), [1, 2]);
  assert.deepEqual(sent[1].message, sent[0].message, "the returning tab resent the identical Undo");
  assert.deepEqual(delivered.map(d => d.event), [droppedAck], "the resent Undo returned the stored receipt");
  console.log("3. Red reclaimed its seat and resent Undo 3. The server returned its receipt. Warriors 1–3 remain.");

  // Case 2: Red's Ready is lost before it reaches the server.
  await blue.page.getByRole("button", { name: "Ready", exact: true }).click();
  await red.page.waitForFunction(() => document.querySelector("#blue-seat").textContent === "Ready", null, timeout);
  const secondReturn = holdNextJoin();
  dropRequest = message => message.action.type === "ready";
  await red.page.getByRole("button", { name: "Ready", exact: true }).click();
  const ready = { round: 1, commandId: 4, action: { type: "ready" } };
  try {
    await seat(blue, "Reconnecting");
    assert.deepEqual(droppedRequest, ready);
    const held = blue.frames.at(-1);
    assert.deepEqual([held.phase, held.seats.red.ready, held.seats.red.reserved, held.seats.blue.ready], ["deploy", false, true, true]);
    assert.deepEqual(await pending(red.page), [ready], "Red kept its unsent Ready");
    console.log("4. Red pressed Ready, but the message was lost before the server saw it. The server still has Red unready.");
    await capture(players, "Ready lost before it arrived", 1500);
    if (headed) await delay(1200);
  } finally { secondReturn.resolve(); }
  await Promise.all(players.map(p => p.page.locator("#countdown").waitFor({ state: "visible", ...timeout })));
  await red.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("battle-room.session.v1." + new URL(location.href).searchParams.get("match"))).pending.length === 0, null, timeout);
  assert.deepEqual(sent.map(s => [s.connection, s.message]), [[1, sent[0].message], [2, sent[0].message], [2, ready], [3, ready]]);
  assert.deepEqual(delivered.map(d => [d.connection, d.event]), [[2, droppedAck], [3, { type: "command-ack", round: 1, commandId: 4 }]]);
  assert.equal(connections, 3);
  assert.ok(joins.every(event => event.resumeToken === joins[0].resumeToken && event.controlReceipts === true));

  const phases = blue.frames.map(f => f.phase);
  assert.equal(phases.filter((phase, i) => phase === "countdown" && phases[i - 1] === "deploy").length, 1, "one countdown began");
  const counting = blue.frames.find(f => f.phase === "countdown");
  assert.deepEqual(Object.keys(counting.gold), ["blue"]);
  assert.deepEqual(units(counting).map(u => u.id), [4,5]);
  await red.page.waitForFunction(() => Number(document.querySelector("#tick").textContent) > 0, null, timeout);
  const started = blue.frames.find(f => f.phase === "running");
  assert.deepEqual(redSnapshots.find(f => f.revision === started.revision), started, "both browsers received the same opening field");
  assert.deepEqual(units(started).filter(u => u.team === "red").map(u => u.id), [1, 2, 3]);
  assert.equal(started.gold.red, 84);
  for (const p of players) {
    await checkCanvas(p, units(started));
    assert.deepEqual(p.errors, []);
  }
  assert.deepEqual(redErrors, []);
  console.log("PASS  Red resent Ready 4 after reconnecting. The countdown began once, with Warriors 1–3 and 84 red gold in both windows.");
  await capture(players, "Both windows count down once", 1500);
  return { players, proof: {
    commands: sent.map(({ connection, message }) => ({ connection, ...message })),
    droppedConfirmation: droppedAck, droppedRequest, receipts: delivered.map(d => d.event),
    connections, countdownRevision: counting.revision, redUnits: units(started).filter(u => u.team === "red"), gold: started.gold,
  } };
}
