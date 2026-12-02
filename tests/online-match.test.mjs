import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { matchDatabase } from "../server/match-database.ts";
import { sqliteBinding } from "../scripts/sqlite-binding.mjs";
import { exchange, privateRoom } from "../server/online-match.ts";
import { CLOSE } from "../src/room-protocol.ts";
import { isMatchId, matchMode, roomCode } from "../src/match-link.ts";

test("room routes accept old invitations, private code rooms and public queue assignments", () => {
  const home = "https://bob-zhu3.github.io/battle-sandbox/";
  const id = "1234567890abcdef1234";
  for (const [route, mode] of [["room/", "duel"], ["ffa/", "ffa"]]) {
    assert.equal(matchMode(new URL(route, home).pathname), mode);
    assert.equal(matchMode("/" + route.slice(0,-1)), mode);
  }
  assert.equal(matchMode(new URL(home).pathname), undefined);
  for (const match of [id,"q"+id,"r8A2Z"+id]) assert.ok(isMatchId(match));
  assert.equal(roomCode("r8A2Z"+id),"8A2Z");
  assert.equal(roomCode("q"+id),undefined);
  assert.equal(isMatchId("8A2Z"),false);
});

function field(rewrite) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../drizzle/0000_online_rooms.sql",import.meta.url),"utf8"));
  const binding = sqliteBinding(sqlite);
  // A control test can rewrite the store's SQL before it reaches SQLite.
  const db = rewrite ? {prepare:sql=>binding.prepare(rewrite(sql))} : binding;
  let now=10_000;
  // Saves the database turned away. A race test reads this to prove its requests really collided.
  // finished lists every attempt to save an ended battle, with the leaderboard it carried.
  const saves={rejected:0,finished:[]};
  return {
    skip(ms){now+=ms;}, db, saves,
    // skew offsets this request's clock, as on another instance whose clock runs fast or slow.
    async request(mode,id,input,skew=0) {
      // A new store on every request also exercises reconnect after a process restart.
      for(let i=0;i<42;i++){
        const store=matchDatabase(db);
        const counted={read:store.read,async save(...args){
          const ok=await store.save(...args),{state}=JSON.parse(args[2]).room;
          if(!ok)saves.rejected++;
          if(state.phase==="finished")saves.finished.push({ok,wins:state.wins});
          return ok;
        }};
        const reply=await exchange(counted,mode,id,input,()=>now+skew);
        if(!reply.retry)return reply;
      }
      assert.fail("The hosted match failed to catch up.");
    },
  };
}
const hello=(client,resumeToken)=>({op:"join",client,hello:{type:"join",resumeToken}});
const sync=(client,...commands)=>({op:"sync",client,commands});
const put=(x,y=180)=>({round:1,commandId:1,action:{type:"place-warriors",positions:[{x,y}]}});
const ready={round:1,seq:1,action:{type:"ready"}};
const snapshot=r=>r.events.find(e=>e.type==="snapshot");

test("a four-character code has one host, resolves across requests and never creates a room on a guest typo",async()=>{
  const f=field(), store=matchDatabase(f.db), now=10_000;
  const code="8AZ2", create=(mode,request)=>({op:"create",mode,code,request}), join=(mode,code)=>({op:"join",mode,code});
  assert.match((await privateRoom(store,join("duel",code),now)).error,/No open room/);
  for (const invalid of ["abc","abcde","A+12","aßb"]) assert.match((await privateRoom(store,join("duel",invalid),now)).error,/four/);
  assert.equal(await store.read("code/"+code),null);
  const orders=[create("duel","a".repeat(32)),create("ffa","b".repeat(32))];
  const replies=await Promise.all(orders.map(order=>privateRoom(store,order,now)));
  assert.equal(replies.filter(r=>r.taken).length,1);
  const i=replies.findIndex(r=>r.match), host=replies[i], order=orders[i];
  assert.equal(roomCode(host.match),code);
  assert.deepEqual(await privateRoom(store,order,now+1),host,"a lost create reply returns the same reserved seat");
  assert.deepEqual(await privateRoom(store,join(order.mode,code.toLowerCase()),now+2),{match:host.match});
  assert.match((await privateRoom(store,join(orders[1-i].mode,code),now+2)).error,/That code is for/);
  const a=crypto.randomUUID(),b=crypto.randomUUID(),req=input=>f.request(order.mode,host.match,input);
  assert.equal((await req(hello(b))).events[0].team,"blue","a quick guest cannot take the host's seat");
  assert.equal((await req(hello(a,host.hostSeat))).events[0].team,"red");
  await req(sync(a,put(150,100)));await req({op:"disconnect",client:a});
  const back=await req(hello(crypto.randomUUID(),host.hostSeat));
  assert.equal(back.events[0].team,"red");
  assert.deepEqual(snapshot(back).world.units.map(u=>u.team),["red"]);
});

test("retiring and reusing a code gives the next group a fresh match and rejects old tabs",async()=>{
  const f=field(), store=matchDatabase(f.db), now=10_000;
  const create=(request,mode="duel")=>({op:"create",mode,code:"L7ME",request:request.repeat(32)});
  const first=await privateRoom(store,create("a"),now), a=crypto.randomUUID();
  await f.request("duel",first.match,hello(a,first.hostSeat));
  await f.request("duel",first.match,{op:"leave",client:a});
  assert.match((await privateRoom(store,{op:"join",mode:"duel",code:"L7ME"},now)).error,/No open room/);
  const next=await privateRoom(store,create("b","ffa"),now);
  assert.notEqual(next.match,first.match);
  assert.equal((await f.request("duel",first.match,hello(a,first.hostSeat))).close,CLOSE.expired);
  assert.equal((await f.request("duel",next.match,hello(a))).close,CLOSE.expired);
  const req={op:"join",mode:"ffa",code:"L7ME"};
  assert.deepEqual(await privateRoom(store,req,now+59000),{match:next.match});
  assert.match((await privateRoom(store,req,now+60001)).error,/No open room/);
  assert.notEqual((await privateRoom(store,create("c","ffa"),now+60001)).match,next.match);
});

test("online invites isolate concurrent games, seats and receipts and survive a lost join or purchase confirmation",async()=>{
  const f=field(),a=crypto.randomUUID(),b=crypto.randomUUID(),c=crypto.randomUUID(), id="11111111111111111111", other="22222222222222222222";
  const [ra,rb,rc]=await Promise.all([f.request("duel",id,hello(a)),f.request("duel",id,hello(b)),f.request("duel",other,hello(c))]);
  assert.ok(f.saves.rejected>0,"Both joins found no match yet, so only one of them can create it");
  assert.equal(ra.events[0].team,"red");assert.equal(rb.events[0].team,"blue");assert.equal(rc.events[0].team,"red");
  assert.equal((await f.request("duel",id,hello(a))).events[0].resumeToken,ra.events[0].resumeToken);
  const stroke=put(205);stroke.action.positions=Array.from({length:5},(_,i)=>({x:205+i*24,y:180}));
  const rejected=f.saves.rejected;
  await Promise.all([f.request("duel",id,sync(a,stroke)),f.request("duel",id,sync(b,put(755)))]);
  assert.ok(f.saves.rejected>rejected,"Both purchases read the same version, so the version check must turn one save away");
  assert.equal(snapshot(await f.request("duel",other,sync(c))).world.units.length,0);
  assert.equal((await f.request("duel",other,hello(crypto.randomUUID(),ra.events[0].resumeToken))).close,CLOSE.expired);
  await f.request("duel",id,{op:"disconnect",client:a});
  const fresh=crypto.randomUUID(),returned=await f.request("duel",id,hello(fresh,ra.events[0].resumeToken));
  assert.equal(returned.events[0].team,"red");
  const receipt=await f.request("duel",id,sync(fresh,stroke)), receipt2=await f.request("duel",id,sync(fresh,stroke));
  assert.deepEqual(receipt.events[0],receipt2.events[0]);
  assert.equal(receipt.events[0].unitIds.length,5);
  const world=snapshot(receipt);
  const blue=snapshot(await f.request("duel",id,sync(b)));
  assert.deepEqual(world.gold,{red:60});assert.deepEqual(blue.gold,{blue:108});
  assert.deepEqual(world.world.units.map(u=>u.id),receipt.events[0].unitIds);
  assert.deepEqual(blue.world.units.map(u=>u.team),["blue"]);
  await f.request("duel",id,sync(fresh,ready));await f.request("duel",id,sync(b,ready));
  f.skip(3000);
  const reveal=snapshot(await f.request("duel",id,sync(fresh)));
  assert.equal(reveal.phase,"running");assert.equal(reveal.world.units.length,6);
  assert.deepEqual(reveal,snapshot(await f.request("duel",id,sync(b))));
  assert.ok(!JSON.stringify(world).includes(ra.events[0].resumeToken));
  assert.equal((await f.request("duel",id,sync(a,put(315)))).close,CLOSE.replaced);
});

test("control: without the version check the same concurrent purchases lose one player's acknowledged troops",async()=>{
  // The README's manual mutation, applied in the binding: a save may overwrite any newer version.
  let mutated=0;
  const f=field(sql=>{
    if(!sql.startsWith("UPDATE"))return sql;
    assert.ok(sql.includes("AND version=?"),"The control no longer finds AND version=? in the save: "+sql);
    mutated++;return sql.replace("AND version=?","AND version>=?");
  });
  const a=crypto.randomUUID(),b=crypto.randomUUID(),req=input=>f.request("duel","55555555555555555555",input);
  assert.equal((await req(hello(a))).events[0].team,"red");assert.equal((await req(hello(b))).events[0].team,"blue");
  const stroke=put(205);stroke.action.positions=Array.from({length:5},(_,i)=>({x:205+i*24,y:180}));
  const before=mutated;
  const [red,blue]=(await Promise.all([req(sync(a,stroke)),req(sync(b,put(755)))])).map(r=>r.events.find(e=>e.type==="placement-ack"));
  assert.equal(mutated-before,2,"Both purchases must save through the rewritten UPDATE");
  assert.equal(f.saves.rejected,0,"Without the version check neither save is turned away");
  // Both requests read the same match, so each player was told it bought and both got IDs from 1.
  assert.ok(red&&blue,"Each player received a placement-ack");
  assert.deepEqual(red.unitIds,[1,2,3,4,5]);assert.deepEqual(blue.unitIds,[1]);
  const stored=await matchDatabase(f.db).read("duel/55555555555555555555");
  const units=JSON.parse(stored.data).room.state.world.units,owner=id=>units.find(u=>u.id===id)?.team;
  assert.ok(units.length<6,"A fresh sync shows fewer than the 6 acknowledged troops");
  // Either save may land last. The field then holds that player's purchase and nothing else.
  const winner=units[0]?.team,[won,lost]=winner==="red"?[red,blue]:[blue,red],loser=winner==="red"?"blue":"red";
  assert.deepEqual(units.map(u=>u.team+u.id),won.unitIds.map(id=>winner+id),"Exactly one purchase survives");
  assert.ok(lost.unitIds.every(id=>owner(id)!==loser),"The other player has none of its acknowledged troops");
  assert.equal(owner(lost.unitIds[0]),winner,"Its first acknowledged ID now names an enemy troop");
});

test("a hosted battle advances with all browsers away and both returning players see the same HP, result and seats",async()=>{
  const f=field(),a=crypto.randomUUID(),b=crypto.randomUUID(),id="33333333333333333333";
  const req=input=>f.request("duel",id,input);
  const j1=(await req(hello(a))).events[0],j2=(await req(hello(b))).events[0];
  const rush=put(430,160);
  rush.action.positions=Array.from({length:8},(_,i)=>({x:430,y:100+i*18}));
  await req(sync(a,rush));await req(sync(b,put(520)));await req(sync(a,ready));await req(sync(b,ready));
  f.skip(4200);const contact=snapshot(await req(sync(b)));
  assert.equal(contact.phase,"running");assert.ok(contact.world.tick>0);
  await req({op:"disconnect",client:a});await req({op:"disconnect",client:b});f.skip(24_000);
  const aa=crypto.randomUUID(),bb=crypto.randomUUID();
  await req(hello(aa,j1.resumeToken));await req(hello(bb,j2.resumeToken));
  const second=snapshot(await req(sync(bb))),first=snapshot(await req(sync(aa)));
  assert.deepEqual(first,second);assert.equal(first.phase,"finished");assert.equal(first.outcome,"red");
  assert.ok(first.world.tick>contact.world.tick);assert.equal(first.world.bases[1].hp,0);
});

test("a battle that ends inside two concurrent requests adds one win to the hosted leaderboard",async()=>{
  const f=field(),a=crypto.randomUUID(),b=crypto.randomUUID(),id="88888888888888888888";
  const req=input=>f.request("duel",id,input);
  const seat=(await req(hello(a))).events[0];await req(hello(b));
  const rush=put(430,160);
  rush.action.positions=Array.from({length:8},(_,i)=>({x:430,y:100+i*18}));
  await req(sync(a,rush));await req(sync(b,put(520)));await req(sync(a,ready));await req(sync(b,ready));
  // Both players sync at the same moments, so every second two requests replay from one saved version.
  let replies,seen=0;
  for(let second=0;second<60;second++){
    f.skip(1000);seen=f.saves.finished.length;
    replies=await Promise.all([req(sync(a)),req(sync(b))]);
    if(snapshot(replies[0]).phase==="finished")break;
  }
  const [red,blue]=replies.map(snapshot);
  assert.equal(red.phase,"finished");assert.equal(red.outcome,"red");assert.deepEqual(blue,red);
  // Each request ended the battle in its own replay and counted the win from the same saved count.
  // A counter kept outside the match row and bumped whenever a request saw the end would now read 2.
  const ending=f.saves.finished.slice(seen);
  assert.equal(ending.length,2,"Both requests must replay the last tick and try to save the ended battle");
  assert.deepEqual(ending.map(save=>save.ok).sort(),[false,true],"The version check must let exactly one save in");
  assert.ok(ending.every(save=>save.wins.red===1&&save.wins.blue===0));
  assert.deepEqual(red.wins,{red:1,blue:0});
  // A returning tab and the rematch both read the count back from the saved match.
  await req({op:"disconnect",client:a});
  const fresh=crypto.randomUUID(),back=await req(hello(fresh,seat.resumeToken));
  assert.equal(back.events[0].team,"red");assert.deepEqual(snapshot(back).wins,{red:1,blue:0});
  const rematch=snapshot(await req(sync(fresh,{round:1,commandId:2,action:{type:"new-round"}})));
  assert.equal(rematch.round,2);assert.equal(rematch.phase,"deploy");assert.deepEqual(rematch.wins,{red:1,blue:0});
});

test("an instance with a slow clock pauses a hosted battle instead of rewinding it, and the reference clock never reports less than a fast one did",async()=>{
  const f=field(),a=crypto.randomUUID(),b=crypto.randomUUID(),req=(input,skew)=>f.request("duel","66666666666666666666",input,skew);
  const view=async(client,skew,...commands)=>{
    const reply=await req(sync(client,...commands),skew),s=snapshot(reply);
    assert.equal(s.phase,"running");
    return {tick:s.world.tick,units:s.world.units,ack:reply.events.find(e=>e.type==="placement-ack")};
  };
  await req(hello(a));await req(hello(b));
  await req(sync(a,put(205)));await req(sync(b,put(755)));await req(sync(a,ready));await req(sync(b,ready));
  // Both are Ready at 10 s on the reference clock. The 3 s countdown ends at 13 s, then 60 ticks per second.
  f.skip(4000);
  const t1=(await view(b)).tick;
  assert.equal(t1,60);
  // Red buys on an instance 2 s slow, so that instance saves. At its own 12 s the countdown has not ended, yet the battle holds at tick 60.
  const late=await view(a,-2000,{round:1,commandId:2,action:{type:"place-warriors",positions:[{x:205,y:250}]}});
  assert.equal(late.tick,t1);assert.equal(late.ack.unitIds.length,1);
  // That save kept the clock: 1 s later on the reference clock (15 s) is 60 ticks on, with Red's purchase on the field.
  f.skip(1000);
  const on=await view(b);
  assert.equal(on.tick,t1+60);assert.ok(on.units.some(u=>u.id===late.ack.unitIds[0]));
  // Blue syncs on an instance 2 s fast (17 s): tick 240. The reference clock reports 240 until it reaches 17 s itself.
  assert.equal((await view(b,2000)).tick,240);
  for(const [ms,tick] of [[0,240],[1000,240],[1000,240],[1000,300]]){f.skip(ms);assert.equal((await view(a)).tick,tick);}
});

test("an online free-for-all requires three seats, accepts four and keeps a fifth friend out",async()=>{
  const f=field(), req=input=>f.request("ffa","44444444444444444444",input);
  const clients=Array.from({length:5},()=>crypto.randomUUID());
  for(let i=0;i<4;i++)assert.equal((await req(hello(clients[i]))).events[0].team,["red","blue","violet","amber"][i]);
  assert.equal((await req(hello(clients[4]))).close,CLOSE.full);
  for(let i=0;i<4;i++){
    await req(sync(clients[i],put(i%2?734:220,i<2?110:250)));
    assert.equal(snapshot(await req(sync(clients[i],ready))).phase,i===3?"countdown":"deploy");
  }
  f.skip(2980);
  for (const [i,team] of ["red","blue","violet","amber"].entries()) {
    const view=snapshot(await req(sync(clients[i])));
    assert.equal(view.phase,"countdown");assert.equal(view.countdown,1);
    assert.deepEqual(view.world.units.map(u=>u.team),[team]);
    assert.deepEqual(Object.keys(view.gold),[team]);
    assert.equal(view.world.bases.length,4);
  }
  f.skip(20);const w=snapshot(await req(sync(clients[0])));
  assert.equal(w.phase,"running");assert.equal(w.world.units.length,4);
  for (const client of clients.slice(1,4)) assert.deepEqual(snapshot(await req(sync(client))),w);
});

test("a hosted Undo resent by a returning player acts once, and so does its Ready",async()=>{
  const f=field(),a=crypto.randomUUID(),b=crypto.randomUUID(),id="77777777777777777777";
  const req=input=>f.request("duel",id,input);
  const seat=(await req(hello(a))).events[0];await req(hello(b));
  assert.equal(seat.controlReceipts,true);
  const second=put(160);second.commandId=2;
  await req(sync(a,put(100),second));
  const undo={round:1,commandId:3,action:{type:"undo"}},readyNow={round:1,commandId:4,action:{type:"ready"}};
  const first=await req(sync(a,undo,readyNow));
  assert.deepEqual(first.events.slice(0,2),[{type:"command-ack",round:1,commandId:3},{type:"command-ack",round:1,commandId:4}]);
  // The replies are lost with the connection. The returning tab resends both saved commands.
  await req({op:"disconnect",client:a});
  const fresh=crypto.randomUUID();
  assert.equal((await req(hello(fresh,seat.resumeToken))).events[0].team,"red");
  const again=await req(sync(fresh,undo,readyNow));
  assert.deepEqual(again.events.slice(0,2),first.events.slice(0,2));
  assert.ok(!again.events.some(e=>e.type==="error"));
  const world=snapshot(again);
  assert.deepEqual(world.world.units.map(u=>u.id),[1],"one Undo removed Warrior 2 only");
  assert.equal(world.gold.red,108);assert.equal(world.seats.red.ready,true);
});
