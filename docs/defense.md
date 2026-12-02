# Live demo guide

## Before the demo

On Bob's presentation laptop, open PowerShell and switch to the game folder.

```powershell
cd "C:\Users\zhubo\Documents\ChatGPT\CS 378\battle-sandbox"
```

Node.js runs the game server. npm installs the project's tools and runs the shortcuts in [package.json](../package.json). On a fresh checkout with Node.js 22.18 or later, run `npm ci` once to install the versions in the lockfile. Use installed Chrome or run `npx playwright install chromium` once before class. The three commands below each build the game and start their own local server, browsers and database. Demo wins stay in the local database. Leave room on the projector for both a browser and the terminal.

## Demonstration

| Time | What to show |
| --- | --- |
| 0–2 min | Open the [playground](https://bob-zhu3.github.io/battle-sandbox/). Place two opposing troops and pause. Point out **Play modes → Find Duel** and **Find Free-for-all**. |
| 2–6 min | **1.** Run `npm run demo:crash`. Predict the restart states below. Watch the process IDs change. Both times the two browsers draw Warriors 1–5 and Red has 60 gold. |
| 6–8 min | **2.** Run `npm run demo:crash -- --control`. The same purchase now has no receipt. The crash after saving leaves Red with 10 Warriors and zero gold after retry. |
| 8–12 min | Use the slides to walk from a [pending purchase](../src/room-connection.ts) to its [receipt](../server/room.ts) and the [database save](../server/match-database.ts). For the performance slide, open the [200-troop field](https://bob-zhu3.github.io/battle-sandbox/?demo=crowd) and explain why turning drawing off isolated the slow part. |
| 12–17 min | **3.** Run `npm run demo:matchmaking`. Wren and Ibis get a duel. Once Wren wins, the first browser refreshes and pauses on **1 W / 0 L**. Ask the audience to predict what a browser with empty storage will see. Press **Enter in PowerShell**. The second browser restores Wren's key and pauses on the personal standings. Point to Wren's one win and Ibis's one loss. Press **Enter** again to watch three players wait for a fourth, then a separate group fill immediately with four. |
| 17–20 min | Take questions. The checks below can reproduce an exact database count, a lost update or a dropped Ready on demand. |

### Why the key and the result are separate

Two players can both pick the name Wren. The browser makes a random 128-bit secret when a player creates a profile. The server hashes that secret with SHA-256 and uses the hash as the player ID. The matchmaking queue reserves a team for that ID. Whoever holds the key can restore the profile on another browser. To do it by hand, choose **Play modes → Player profile → Copy recovery key** in the first browser. In a fresh browser, choose **Player profile → Use a recovery key → Restore player**, then open **Duel standings**. Keep the key off the projector.

Only public duels feed the global standings. The database commits the final world state and a result with the same transaction. The result table permits one row for each **(match ID, round)**. A request based on an old version cannot change the outcome. The leaderboard adds up those stored results when it is read. Refreshing and restoring the key read the same win.

These screenshots come from the same local demo. To capture a fresh pair, run `npm run demo:matchmaking -- --headless --output demo-captures`.

| Original browser after refreshing | Fresh browser after restoring the key |
| --- | --- |
| ![Wren's result with one win and zero losses](demo/duel-after-refresh.png) | ![Personal standings showing Wren with one win and Ibis with one loss](demo/duel-after-recovery.png) |

**For the database evidence**, run this test.

```powershell
node --test --test-name-pattern="only the winning checkpoint" tests/matchmaking.test.mjs
```

The test sets Blue's base to 1 HP and gives Red the finishing blow. Two requests process the ending. An older request then tries to save Blue as the winner. The test checks that the write is rejected, the result table contains exactly one row, and the record is one win for Red and one loss for Blue. [Test](../tests/matchmaking.test.mjs) · [Unique result](../drizzle/0001_matchmaking.sql) · [Transaction](../server/match-database.ts)

**Other backup checks**

| If asked about | Command and expected result |
| --- | --- |
| Simultaneous purchases | `node --test --test-name-pattern="online invites isolate" tests/online-match.test.mjs` rejects one stale save, then both players see the same six troops. |
| Weakening the version check | `node --test --test-name-pattern="control: without the version check" tests/online-match.test.mjs` shows both players receiving confirmations while one purchase disappears. |
| Wins within an invite room | `node --test --test-name-pattern="leaderboard" tests/online-match.test.mjs` checks the room's win count across concurrent requests and reconnects. |
| Lost Ready or Undo | `npm run demo:commands` retries both controls. Close either demo window to finish. |

## Predict the outcome

Red starts with 120 gold. Five Warriors at 12 gold each cost 60. Blue waits until the recovery check is complete, then places one Warrior so both browsers can see the reveal. In both cases Red sends the same player, round and command ID again.

| When the server dies | At restart, before Red retries | After the retry |
| --- | --- | --- |
| Immediately before saving | Empty army, 120 gold, zero receipts | IDs 1–5, 60 gold, one receipt |
| After saving and before replying | IDs 1–5, 60 gold, one receipt | IDs 1–5, 60 gold, one receipt |

With `--control` no receipt is ever saved. The first row still ends with IDs 1–5 and 60 gold. The second ends with IDs 1–10 and 0 gold.

The [demo](../scripts/demo-crash.mjs) checks the local SQLite file and the IDs actually drawn in both browsers. During recovery, Blue sees its own 120 gold and a hidden Red formation. After the countdown both screens show Red's recovered Warriors. The process being restarted runs the hosted match handler against a disposable local database. Private code rooms use SQLite locally. The original local WebSocket demo rooms live in memory.

## Questions to practice

**If Blue presses Ready and the connection drops before the message arrives, what does the server remember?** Blue is still unready, because the server never saw the message. The browser saved the Ready with a command ID before sending it, the same way it saves purchases, and resends it after reconnecting. The server then applies it once and the countdown starts. If the server had applied it and only the reply was lost, the resend returns the stored receipt instead. `npm run demo:commands` drops Red's Ready before it reaches the server, and an Undo confirmation after the server applied it, then checks that both browsers agree on one countdown and on which squad remains.

**If Red's Wi-Fi drops mid-battle and the connection never closes, what do the two players see?** Neither side gets a close event. Red's browser expects a snapshot at least once a second during a battle. After 5 seconds without one it shows Reconnecting and keeps trying to rejoin with its token. Once back, it resends any unconfirmed command. If Red never returns, Red's browser stops answering the local server's pings, which go out every 10 seconds. The server cuts the socket after a missed ping, and Blue sees Red's seat held for 60 seconds. `node --test tests/room-connection.test.mjs` runs the game's own client through a relay that goes silent mid-battle, and then one that loses a purchase's reply. `node --test --test-name-pattern="answering pings" tests/room.test.mjs` checks the server's side.
