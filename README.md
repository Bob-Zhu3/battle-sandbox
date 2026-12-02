# Battle Sandbox

Paint troops onto a shared field and watch them fight, alone in the playground or against one to three other players. The project's own work is underneath the field: a deterministic combat engine, and a match server that charges each purchase once even when a reply is lost, a player reconnects or the server crashes mid-save.

[Play online](https://bob-zhu3.github.io/battle-sandbox/) · [How to play](docs/gameplay.md) · [Live demo guide](docs/defense.md)

Choose **Play modes → Find Duel** or **Find Free-for-all** to meet other players. Choose a display name once and keep drawing in the playground while you wait. Two players get a duel immediately. The third free-for-all player opens a ten-second window for a fourth. A full group enters immediately. At the deadline the group of three enters deployment. Everyone draws their opening army and presses **Ready**. [Find a duel](https://bob-zhu3.github.io/battle-sandbox/?find=duel) · [Find a free-for-all](https://bob-zhu3.github.io/battle-sandbox/?find=ffa)

Run `npm run demo:spells` for a paused volley of lightning, a falling meteor, and a fault opening beneath the front line. Press Space to see the impacts and their fading marks, then choose a spell to cast it yourself.

Run `npm run demo:pixels` to open a 32-troop skirmish just before a meteor lands. The pixel artwork runs in the playground, duels and free-for-all matches. Press Play to see what happens when a Lancer meets a Warrior and a raised shield, or when a Rhino Rider charges a front rank. [Lancer demo](https://bob-zhu3.github.io/battle-sandbox/?demo=lancer) · [Rhino Rider demo](https://bob-zhu3.github.io/battle-sandbox/?demo=rhino)

![A flaming Meteor drops toward a Cyclops as lightning strikes the towers. The selected Meteor card shows the same cracked stone.](media/spell-volley.png)

## Starting point and contributions

- **Starting point.** An empty TypeScript canvas project, tagged [`project-start`](https://github.com/Bob-Zhu3/battle-sandbox/tree/project-start) at commit `6019281`. Everything after the tag is project work: [all changes since the start](https://github.com/Bob-Zhu3/battle-sandbox/compare/project-start...main).
- **Change from the proposal.** This game replaces the agent-delivery simulator in the proposal. A live match puts concurrent purchases, reconnects and a server crash on screen in two browser windows at once.
- **Team and contributions.** Bob Zhu and Cunzhou Ran designed the game, multiplayer failure behavior and checks together. Bob shaped troop interactions, the purchase-and-retry demo, public matchmaking and the cross-browser win check. Cunzhou shaped failure and retry tests, directed the room leaderboard work, and added checks for simultaneous saves and silent connections. Codex helped implement the game, matchmaking and demo scripts. Claude Code helped with the room leaderboard, Ready/Undo/Clear receipts and connection checks. Both agents helped test the game and prepare the slides. The [commit history](https://github.com/Bob-Zhu3/battle-sandbox/commits/main) records the changes.
- **Reused.** Vite bundles the game, `ws` carries local WebSocket traffic, `sirv` serves the production build, Playwright drives the browser checks, and Node's built-in SQLite backs the local crash check and the hosted-match tests. The [animation credits](third_party/pixelfx/README.md) and [sound credits](src/audio/SOURCES.md) list the sources used. GitHub Pages hosts the public game. The [hosted match service](.openai/hosting.json) keeps matches in a D1 SQLite database.

## Components

Three parts hold the project's own decisions. Each has checks whose expected results are worked out by hand.

| Component | What it decides | Main files | Checked by |
| --- | --- | --- | --- |
| Combat engine | Movement, targeting and damage on a fixed 60-tick clock. Distance ties break by stable ID and all damage on a tick lands together, so the same placements always produce the same battle. | [src/simulation.ts](src/simulation.ts), [src/units.ts](src/units.ts) | [tests/duel.test.mjs](tests/duel.test.mjs): two 40 HP Warriors in reach trade 10-damage hits on ticks 1, 31, 61 and 91 and fall on the same tick. |
| Match server | Territory and gold checks, troop IDs, seats held for 60 seconds after a disconnect, receipts for purchases, Ready, Undo and Clear, and the match's leaderboard of battles won. The hosted service saves the world, seats, receipts and leaderboard in one version-checked write. The local server pings every browser every 10 seconds and cuts a socket that misses a ping, which starts that seat's 60 seconds. It disconnects a tab that sends more than 40 messages at once or more than 20 a second after that. | [server/room.ts](server/room.ts), [server/online-match.ts](server/online-match.ts), [server/match-database.ts](server/match-database.ts), [server/socket.ts](server/socket.ts) | `npm run demo:crash`, [tests/online-match.test.mjs](tests/online-match.test.mjs), [tests/room.test.mjs](tests/room.test.mjs) |
| Reconnecting client | Saves each purchase, Ready, Undo and Clear in browser storage before sending it, resends the unconfirmed ones after reconnecting, reclaims the seat with its token, reconnects when an expected snapshot or reply has not arrived for 5 seconds, and switches from WebSockets to HTTPS when the hosted socket doesn't open. | [src/room-connection.ts](src/room-connection.ts), [src/online-wire.ts](src/online-wire.ts) | [tests/room-connection.test.mjs](tests/room-connection.test.mjs), `npm run demo:retry`, `npm run demo:commands`, `npm run demo:reconnect`, `npm run check:invites` |

The 44 troops and buildings, 10 spells, artwork and sound are game content built on the engine, not separate components. [docs/gameplay.md](docs/gameplay.md) describes them.

## Run it

Use Node.js 22.18 or newer. From a fresh clone:

```sh
npm ci
npm run play
```

The playground opens in your browser. Choose **Play modes** for a duel or a free-for-all. For a private game, pick **Duel** or **Free-for-all** and **Create room**. Choose a four-character code or leave the field blank to generate one. Friends open the game, pick the same mode, enter the code and choose **Join room**. On Wi-Fi, everyone opens the same **Network URL** printed by the host's terminal.

`npm run dev` serves the game on loopback only. To serve the production build, run `npm run build` and `npm start`. The Node server defaults to `127.0.0.1:4173` and accepts `HOST` and `PORT`.

## Checks

For the live demo, run `npm run demo:crash`, `npm run demo:crash -- --control`, then `npm run demo:matchmaking`. Each starts its own server and disposable local database. Use `--headless` after the argument separator to rehearse without stopping at the browser prompts. The [recorded run](docs/evidence/multiplayer.txt) includes both crash points, the missing-receipt control, the new-browser standings, and the test results.

To repeat the database and connection checks separately, run `node --test tests/online-match.test.mjs tests/room-connection.test.mjs tests/matchmaking.test.mjs`. For the single leaderboard race, use `node --test --test-name-pattern="only the winning checkpoint" tests/matchmaking.test.mjs`.

To repeat the [starter comparison](docs/evidence/duel.txt), run these commands from the game repository in PowerShell. They copy the same test into a separate checkout of the original canvas. The first test command exits with a missing simulation module. The second runs the test against the finished game.

```powershell
git worktree add --detach ../battle-starter project-start
New-Item -ItemType Directory -Force ../battle-starter/tests | Out-Null
Copy-Item tests/duel.test.mjs ../battle-starter/tests/duel.test.mjs
node --test ../battle-starter/tests/duel.test.mjs
node --test tests/duel.test.mjs
```

Run `npm run demo:matchmaking` for the matchmaking demo. It pairs Wren and Ibis while a third player waits. It pauses on Wren's one win after a refresh. Press Enter in the terminal to restore Wren's key in a separate browser with empty storage. Press Enter again at the standings to see both free-for-all group sizes. It uses its own local database. Add `-- --headless` to run it unattended.

Expected values are worked out by hand rather than read back from the code under test. For example, five Warriors at 12 gold each leave Red 60 of its 120 gold, and two 40 HP Warriors trading 10-damage hits both fall on the fourth exchange.

| Command | What it demonstrates |
| --- | --- |
| `npm test` | Fixed-tick combat, troop interactions, towers, spells, returning to a full-roster fight, brush spacing, spending, the leaderboard, two real WebSocket clients, the server cutting a silent or flooding socket, and the game's own client recovering when its link goes silent |
| `npm run typecheck` | Strict TypeScript across the game and the server |
| `npm run demo:crash` | Kill and restart the server at both sides of a purchase save and verify both windows and the recovered database |
| `npm run demo:crash -- --control` | Repeat both crashes against a server that keeps no receipts. The crash after the save then buys a second squad: Warriors 1–10 and 0 gold. The run fails if that double charge does not appear |
| `npm run demo:retry` | Drop confirmation of a five-Warrior stroke, disconnect and return with the original five IDs and one charge |
| `npm run demo:commands` | Lose Red's Undo confirmation after the server applied it, then lose Red's Ready before the server sees it. The real client reconnects and resends both: one squad is removed, one countdown starts, and both windows agree |
| `npm run demo:reconnect` | Disconnect Blue after the first hit, catch up to the live fight and verify both browsers agree through the fall of a base |
| `npm run demo:room -- --headed` | Two browser windows drawing at the same time, then recruiting during a base battle |
| `npm run check:invites` | Create two independent duels, enter a private room code from a second, phone-sized browser, reconnect during combat, and start a three-player free-for-all. Pass a running site's URL to exercise the deployed game, and add `--http --duel-only` to exercise the HTTPS fallback. |
| `npm run check:modes` | All 54 portraits, touch scrolling, recorded battle voices, live spell purchases, desktop and phone reconnects after a spell or reflected bolt, and complete three- and four-player matches with their leaderboards and rematches |
| `npm run bench:crowd` | Repeat the same 80- and 200-troop fights, report browser frame intervals and simulation times, and fail if the world at tick 152 differs from the reference |
| `npm run check:engines` | Replay both benchmark fights in V8 and in macOS's JavaScriptCore shell (Safari's engine). Fail unless every tick's world is identical, and on a mismatch name the first tick, field and Math call that differ |

Browser checks use Playwright Chromium when available or installed Chrome. Use `npx playwright install chromium` to install the test browser. The two disconnect demos leave their result windows open until you close one. Add `-- --headless` for unattended use or `-- --output <directory>` to save both views and the comparison.

Pushing to `main` runs `npm test`, then `npm run build:pages`, which type-checks before building, and publishes the game to GitHub Pages. To check a release, run `npm run check:invites -- https://bob-zhu3.github.io/battle-sandbox/`.

## Demonstrate a server crash

Run `npm run demo:crash` from this directory. It opens Red and Blue in two browser windows. Each case starts a fresh match with 120 gold and has Red draw five Warriors at 12 gold each. The controller kills the local server process, starts a new one on the same database, reads the recovered state, then lets Red's automatic retry reach the server.

| When the process dies | On disk at restart | After the same command arrives again |
| --- | --- | --- |
| Immediately before the save | No Warriors, 120 gold, no receipt | Warriors 1–5, 60 gold, one receipt |
| After the save and before replying | Warriors 1–5, 60 gold, one receipt | Warriors 1–5, 60 gold, one receipt |

The match server saves the troops, balance, and receipt in one version-checked SQLite write. The receipt is scoped to the player, round, and command ID. A retry can therefore finish an interrupted purchase or return the IDs assigned by the first attempt. The check inspects the new process's database, observes the buyer retransmit the identical command, and reads the ID labels actually painted in both windows. It runs the hosted server's HTTP handler against a local SQLite file. Use `npm run demo:crash -- --headless` for an unattended check.

To see what the receipt prevents, run `npm run demo:crash -- --control`. Both servers in that run keep no receipts: the crash harness strips them from every read and write of the match row, so the shipped handler is unchanged. The crash before the save still ends with Warriors 1–5 and 60 gold, because nothing had been bought yet. After the save, the identical retry buys a second squad: Warriors 1–10 and 0 gold, in both windows and on disk. The control fails if that double charge does not appear.

The crash database runs SQLite in WAL mode with `synchronous=FULL` and `fullfsync=ON`. On macOS, `fsync` alone does not flush the drive's write cache. A killed process cannot show either setting at work, because its writes are already in the operating system's cache. The demo tests the two commit boundaries and the retry, not a power loss.

## Design decisions

### 1. Save each purchase's receipt in the same write as the world

- **Choice.** Each purchase carries its round and a command ID. The server stores its reply, the receipt, together with the troops and gold the purchase changed, in one version-checked write. A repeated command gets the stored reply instead of buying again. Ready, Undo and Clear use the same command IDs and receipts. Undo is the one that needs it: it is not idempotent, so a resent Undo without a receipt would remove a second squad.
- **Alternative.** Resend unconfirmed purchases without receipts. A crash after the save but before the reply then buys the squad twice. `npm run demo:crash -- --control` reproduces exactly that: ten Warriors and zero gold.
- **Commits.** Receipts in the room server: [ac05092](https://github.com/Bob-Zhu3/battle-sandbox/commit/ac05092). Saved with the hosted match: [bf314bd](https://github.com/Bob-Zhu3/battle-sandbox/commit/bf314bd). Crash check: [07cd57f](https://github.com/Bob-Zhu3/battle-sandbox/commit/07cd57f).
- **Check.** `npm run demo:crash` ends both cases with Warriors 1–5, 60 gold and one receipt, and its `--control` run shows the double charge without receipts. `npm run demo:commands` loses an Undo reply and a Ready request in real browsers and checks that each acts once.

### 2. Keep hosted matches as saved checkpoints, not running processes

- **Choice.** The hosted service holds no match in memory. Each request loads the match's checkpoint, advances the deterministic simulation by the ticks that have elapsed (at most 180 per request), applies the player's commands and saves with a version check. If two requests read the same version, only one save succeeds. The other reloads and tries again, up to 8 times.
- **Alternative.** Keep each match in one long-running process, as the local server does. That is simpler, but a crash or host restart loses the match, and every request for a match has to reach that one process.
- **Commit.** [bf314bd](https://github.com/Bob-Zhu3/battle-sandbox/commit/bf314bd).
- **Check.** [tests/online-match.test.mjs](tests/online-match.test.mjs) sends two players' purchases at the same moment and fails unless the version check turns one save away. A control test runs the same race against a store whose save accepts any newer version (`AND version>=?`). Neither save is turned away and both players are told they bought, yet only one purchase is left on the field, and an ID acknowledged to the other player now belongs to an enemy troop. Making that edit in [server/match-database.ts](server/match-database.ts) itself fails the race test and the control's guard. The same file also opens a new store for every request, disconnects both players mid-battle for 24 seconds, and expects both returning players to see the same finished battle: Red wins and Blue's base is at 0 HP. A further test sends requests on clocks 2 seconds slow and 2 seconds fast: the slow instance pauses the saved battle instead of rewinding it.

### 3. Count a win in the same save as the battle that decided it

- **Choice.** The leaderboard ranks the players seated in a match by battles won. Each room keeps those counts in its snapshot and adds a win on the tick the battle ends, so the hosted service saves the win in the same version-checked write as that tick. A request that replays the final tick starts from its checkpoint's count. If its save loses the race, it discards the replay and reloads the saved count.
- **Alternative.** Keep the leaderboard in its own table and add a win whenever a request sees a battle end. Two instances replaying the same final tick would each add one, and a crash between the two writes would count the battle again when the next request replayed its end.
- **Check.** [tests/online-match.test.mjs](tests/online-match.test.mjs) ends a hosted battle inside two concurrent requests. Both replay the final tick and try to save the ended battle, the version check lets one in, and the leaderboard shows one win, also to a returning tab and after the rematch. [tests/room.test.mjs](tests/room.test.mjs) checks that a finished battle ignores later ticks, a checkpoint keeps the count, a rematch adds to it, and a seat that changes hands starts at zero. `npm run check:modes` and `npm run demo:reconnect` read the leaderboard drawn in every window.

## Debugging story: crowded fights fell to 7 frames per second

- **Symptom.** In the benchmark's mirrored armies, the 80-troop fight ran at 17.0 frames/s and the 200-troop fight at 7.1, with 95th-percentile frame intervals of 79 ms and 196 ms.
- **Cause.** `npm run bench:crowd -- --sim-only` turns drawing off. On the earlier version, `93f1d7e`, the 80-troop loop then reached 240 frames/s and produced the same state. That ruled out the simulation as the main cost and pointed at drawing.
- **Fix.** The renderer now reuses each troop's drawing between pose changes and staggers ordinary pose redraws in large crowds ([07d8b57](https://github.com/Bob-Zhu3/battle-sandbox/commit/07d8b57), with a follow-up for high-density screens in [a673698](https://github.com/Bob-Zhu3/battle-sandbox/commit/a673698)). A separate change limits crowd contact checks to neighboring grid cells, applied in the original order ([e7852be](https://github.com/Bob-Zhu3/battle-sandbox/commit/e7852be)).
- **Check.** The benchmark replays identical fights and fails unless the world at tick 152 matches the reference hash. After the fix, the 80-troop fight runs at 156.6 frames/s and the 200-troop fight at 39.4. [Measuring a crowded field](#measuring-a-crowded-field) has the full results.

## Known limitations

- **Private rooms and matchmaking survive a restart.** Code rooms, public queues and matched rooms use SQLite locally (`.battle-data/matchmaking.sqlite`) and D1 online. The older local WebSocket demos use in-memory rooms. `npm run demo:crash` runs the hosted handler against a disposable SQLite file.
- **Ready, Undo and Clear are resent only by a matching match service.** The client resends them after a reconnect only when the server's join reply says it keeps receipts for them (`controlReceipts`). GitHub Pages publishes the client on every push, but the hosted match service is deployed separately. Until it is redeployed, the new client sends these three the old way and does not resend them ([src/room-connection.ts](src/room-connection.ts)).
- **Determinism is checked on two engines, for two fights.** `npm run check:engines` finds V8 (Node) and JavaScriptCore (Safari's engine) identical at every tick of both benchmark crowds. Those fights call only `Math.hypot` and `Math.sqrt`, which agree bit for bit. `Math.sin`, `Math.cos` and `Math.atan2` do not: across 20,000 inputs, sin and cos differed in about 3% of results and atan2 in about 18% between Node 22 and Chrome 158, and JavaScriptCore differed from both. Troops whose movement uses them can drift by a rounding step between engines. SpiderMonkey (Firefox) is untested. Matches are unaffected because browsers draw the server's snapshots, sent every 3 ticks. Only the single-player playground runs the simulation in the browser.
- **Some silent links go unnoticed.** During deployment the server sends nothing until someone acts, so a browser whose link died without closing finds out only when it next sends a command. The hosted socket has no heartbeat. It syncs with the saved match on the browser's behalf while the socket is open, so a browser that vanishes without closing keeps its seat marked as connected until the platform drops the socket. A browser on the HTTPS fallback that stops polling is marked disconnected after 15 seconds.
- **Only the local server limits floods.** The hosted socket closes a tab that queues more than 64 messages, and each HTTPS request carries at most 32 commands, but nothing limits how often requests arrive. A player can also grow a hosted match's saved receipts for the rest of a round by buying and undoing in a loop.
- **Large crowds still stutter.** At 200 troops, roughly a third of frame intervals exceed 25 ms.
- **A killed process is not a power loss.** `npm run demo:crash` kills the server with SIGKILL, so every write it made is still in the operating system's cache. It tests the two commit boundaries and the retry, not a torn write or a power cut. The crash database sets `synchronous=FULL` and `fullfsync=ON`, but nothing here cuts power. The hosted service relies on D1's durability instead.
- **Clock skew can show a player a tick that a later save contradicts.** Game time comes from the clock of whichever instance handles a request. The saved match never moves backward, but a request that advances fewer than 45 ticks with no change does not save. A request on an instance whose clock is behind then replays from the older checkpoint and reports an earlier tick. In a local probe, an instance 100 ms behind reported tick 84 after the client had been shown 90. A purchase on that instance lands at the earlier tick. Seat deadlines also use each instance's own clock.
- **Duel records belong to player keys.** Two people can share a display name. A key restores its owner's record on another device. Losing both the browser data and the recovery key loses access to that record. Historical invite games and free-for-alls have room standings. The global board ranks completed public duels by wins, with equal wins sharing a rank.

## How it works

### The field

The browser playground and Node match server share a deterministic 60-tick simulation. Targets break distance ties by stable ID. Troops have circular footprints, separate when crowded and stay inside the arena. Buildings stay rooted. Arrows fly at 300 arena units per second, starting on the tick after release. They pass allies and strike the first living enemy troop or base along their line. Damage on a tick resolves together. Instant lightning and completed ground smashes interrupt wind-ups before charged attacks land. A Warrior duel beginning in reach deals simultaneous hits on ticks 1, 31, 61 and 91. Both 40 HP Warriors fall on the fourth hit. [Combat simulation](src/simulation.ts) · [Troop definitions](src/units.ts)

### Matches

Public matchmaking admits the oldest waiting players. Each profile has one active ticket across both queues. Contacts refresh that ticket, and 25 seconds of silence releases a waiting place. The database assigns an entire group and its team colors in a single transaction. A player key admits only its assigned team. If an assigned player fails to arrive within 60 seconds or leaves during deployment, the group can search again. A completed public duel saves one outcome per match and round in the transaction that commits its final battle tick. Global wins, losses and draws come from those outcomes. [Queue](server/matchmaking.ts) · [Checkpoint write](server/match-database.ts) · [Failure checks](tests/matchmaking.test.mjs)

The server validates territory and funds and assigns troop IDs. During deployment and the three-second countdown, each player receives only their own troops and gold. Bases and Ready status are public. Once combat begins, every browser receives the full 960 × 360 field. The local Node server broadcasts invite games over WebSockets. The hosted game also supports HTTPS when a network blocks the socket connection. A four-character code identifies an active private room. Once the last seat is released, a new group can reuse its code with a fresh match ID. Each browser stores its own separate seat token for that match. In an invite room, the result banner ranks seated players by battles won in that room and carries those counts into a rematch.

GitHub Pages serves the game, artwork, and sound. The separate match server saves the world, seat reservations and command receipts together in a database. Each update checks the previous version before committing, so purchases from two players can land together. When a match wakes, the shared simulation advances by the elapsed number of ticks. Expired room records are reclaimed as new matches are created. Run `npm run build:site` to build the match server and its database migration. When changing shared rules or the multiplayer protocol, deploy that server with the matching client release.

### Reconnecting

A connection loss reserves your seat for 60 seconds. Reopen the match to reclaim your color, gold and current view of the battle. The server keeps running while you are away. Accepted purchases have IDs scoped to the player and round. Retrying a stroke or spell returns the original IDs and charges once. Ready, Undo and Clear share those IDs, so a resent Undo returns its receipt instead of removing another squad. **Leave match** releases the seat immediately. A departure before battle unlocks the other players' formations. During battle, a departed army fights on while another player remains. A link can also die without closing, as when Wi-Fi drops or a laptop sleeps. The local server pings each browser every 10 seconds and cuts a socket that misses a ping, which starts the reservation. During a countdown or battle the server sends a snapshot at least once a second, and every command gets a reply. If an expected message does not arrive for 5 seconds, the browser reconnects and resends.

## Measuring a crowded field

For the before/after comparison in the slides, run the following from the final checkout after `npm ci`. The fixture places the same mirrored armies every run and uses no random seed. [Recorded browser output](docs/evidence/crowd.txt) includes each revision, frame rate and final world hash. Frame rates depend on the browser and hardware.

```sh
git worktree add --detach ../battle-crowd-before 93f1d7e
git worktree add --detach ../battle-crowd-after 07d8b57
npm ci --prefix ../battle-crowd-before
npm ci --prefix ../battle-crowd-after
npm run bench:crowd -- --root ../battle-crowd-before --sim-only
npm run bench:crowd -- --root ../battle-crowd-before
npm run bench:crowd -- --root ../battle-crowd-after
```

`npm run bench:crowd` plays the same two mirrored armies used by the public crowd links. It measures browser animation-frame intervals over ticks 33–152, with one warm-up and three measured fights per army size. The old and new versions produced the same complete simulation-state hashes at tick 152, with 49 and 156 troops alive respectively. The Lancer charge in `1d285ed` later changed both fights (49 and 152 alive), so the benchmark now checks the current hashes in [scripts/crowd-references.mjs](scripts/crowd-references.mjs) and still accepts the earlier pair for `--root` runs of older checkouts.

| Initial troops | Before, frames/s | After, frames/s | Before, 95th-percentile frame interval | After, 95th-percentile frame interval |
| ---: | ---: | ---: | ---: | ---: |
| 80 | 17.0 | 156.6 | 79.1 ms | 12.5 ms |
| 200 | 7.1 | 39.4 | 195.7 ms | 50.1 ms |

These runs used headless Chromium 157, a 1280 × 720 viewport, device pixel ratio 1, sound muted, and Intel integrated graphics on a 240 Hz display. At 200 troops, roughly a third of the new frame intervals still exceeded 25 ms. For a high-density screen, run `npm run bench:crowd -- --dpr 2`. The benchmark can also take `--root <checkout>` to measure the earlier source at commit `93f1d7e` with the same fixture and timing code.

To isolate the bottleneck, the same benchmark can turn drawing off with `--sim-only`. On the earlier version the 80-troop loop then reached 240 frames/s and still produced the same state. In crowded fights the renderer now reuses each troop's drawing between pose changes. Movement and projectiles interpolate every display frame, and an attack or impact refreshes the troop at its actual tick. The simulation still runs at 60 ticks per second. For crowded footprints it examines neighboring grid cells and applies contact corrections in the original order.

Below 48 visible troops the renderer draws the original vectors each frame. In larger crowds it staggers ordinary body poses across four ticks, or eight ticks with 128 or more visible troops. In the largest crowds on high-density screens, the body drawings use one image pixel per CSS pixel. The arena, projectiles, effects and text retain the screen's full resolution. At device pixel ratio 2 this version measured 75.1 frames/s for 80 troops and 31.5 for 200. Drawing every 200-troop body tile at native resolution in an otherwise comparable trial measured 11.2 frames/s.

To play the benchmark's opening, load either formation and press **Play**. Both start at tick zero and you can add to them while they fight. [Play 80 troops](https://bob-zhu3.github.io/battle-sandbox/?demo=crowd&size=80) · [Play 200 troops](https://bob-zhu3.github.io/battle-sandbox/?demo=crowd)
