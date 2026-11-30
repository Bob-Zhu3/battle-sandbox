# Live demo guide

## Before the demo

Use a fresh clone, Node.js 22.18 or later, and Chrome or Playwright Chromium. Run `npm ci` once. With the dependencies and browser installed, the crash demo runs locally, including its database. Put the terminal where the audience can see the restart messages alongside the two browser windows.

## Demonstration

| Time | What to show |
| --- | --- |
| 0–2 min | Open the [playground](https://bob-zhu3.github.io/battle-sandbox/), place two opposing troops and pause on an exchange. Explain that both browsers in a match receive the server's view of the same fixed-tick battle. |
| 2–7 min | Predict the two restart states in the table below. Run `npm run demo:crash`. Watch the old and new process IDs, the state read from disk, the retry and the five IDs drawn in each window. Then run `npm run demo:crash -- --control` to remove the receipts and watch the second crash charge Red twice. |
| 7–11 min | Walk through one purchase from the [client's pending commands](../src/room-connection.ts) to the [server's receipt](../server/room.ts) and the [database save](../server/match-database.ts). A confirmation can be lost even when the purchase succeeded. |
| 11–14 min | Run `node --test --test-name-pattern="online invites isolate" tests/online-match.test.mjs`. Red buys five Warriors while Blue buys one. One save reads an old version and is rejected. The request reloads, and both browsers get the same six troops. The test checks for the rejected save itself. Then run `node --test --test-name-pattern="control: without the version check" tests/online-match.test.mjs`: with `AND version>=?` both saves land, both players are told they bought, and one player's troops disappear. Finally run `node --test --test-name-pattern="leaderboard" tests/online-match.test.mjs`: a battle that ends inside two concurrent requests still adds one win. |
| 14–17 min | Open the [200-troop fixture](https://bob-zhu3.github.io/battle-sandbox/?demo=crowd). The [before-and-after measurements](../README.md#measuring-a-crowded-field) show how turning drawing off isolated the slow part. Explain what still stutters at this size. |
| 17–20 min | Run `npm run demo:commands` to answer the question below. Leave time for questions. |

## Predict the outcome

Red starts with 120 gold. Five Warriors at 12 gold each cost 60. Blue buys nothing. In both cases Red sends the same player, round and command ID again.

| When the server dies | At restart, before Red retries | After the retry |
| --- | --- | --- |
| Immediately before saving | Empty army, 120 gold, zero receipts | IDs 1–5, 60 gold, one receipt |
| After saving and before replying | IDs 1–5, 60 gold, one receipt | IDs 1–5, 60 gold, one receipt |

With `--control` no receipt is ever saved. The first row still ends with IDs 1–5 and 60 gold. The second ends with IDs 1–10 and 0 gold.

The [demo](../scripts/demo-crash.mjs) checks the local SQLite file and the IDs actually drawn in both browsers. Each browser's gold counter belongs to its own player, so Blue's counter stays at 120. The process being restarted runs the hosted match handler against a disposable local database. Ordinary local WebSocket rooms live in memory.

## Questions to practice

**If Blue presses Ready and the connection drops before the message arrives, what does the server remember?** Blue is still unready, because the server never saw the message. The browser saved the Ready with a command ID before sending it, the same way it saves purchases, and resends it after reconnecting. The server then applies it once and the countdown starts. If the server had applied it and only the reply was lost, the resend returns the stored receipt instead. `npm run demo:commands` drops Red's Ready before it reaches the server, and an Undo confirmation after the server applied it, then checks that both browsers agree on one countdown and on which squad remains.

**If Red's Wi-Fi drops mid-battle and the connection never closes, what do the two players see?** Neither side gets a close event. Red's browser expects a snapshot at least once a second during a battle. After 5 seconds without one it shows Reconnecting and keeps trying to rejoin with its token. Once back, it resends any unconfirmed command. If Red never returns, Red's browser stops answering the local server's pings, which go out every 10 seconds. The server cuts the socket after a missed ping, and Blue sees Red's seat held for 60 seconds. `node --test tests/room-connection.test.mjs` runs the game's own client through a relay that goes silent mid-battle, and then one that loses a purchase's reply. `node --test --test-name-pattern="answering pings" tests/room.test.mjs` checks the server's side.
