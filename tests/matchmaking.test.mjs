import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchmaking } from "../server/matchmaking.ts";
import { matchDatabase } from "../server/match-database.ts";
import { sqliteBinding } from "../server/sqlite-binding.ts";
import { exchange } from "../server/online-match.ts";
import { ARRIVAL_MS, FOURTH_PLAYER_MS, QUEUE_LEASE_MS, randomKey } from "../src/matchmaking-protocol.ts";

async function fixture(t,count) {
  const sql=new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  for (const name of ["0000_online_rooms","0001_matchmaking"]) sql.exec(readFileSync(new URL("../drizzle/"+name+".sql",import.meta.url),"utf8"));
  const db=sqliteBinding(sql), store=matchDatabase(db);
  let time=1_000_000;
  const people=Array.from({length:count},(_,i)=>({key:randomKey(),ticket:randomKey(),client:crypto.randomUUID(),name:i<2?"Robin":"Player "+i}));
  for (const person of people) assert.deepEqual({...await matchmaking(db,{op:"register",...person},time)},{name:person.name});
  const queue=(i,op="join",mode="duel",ticket=people[i].ticket)=>matchmaking(db,{op,mode,ticket,key:people[i].key},time);
  const go=(id,mode,i,op="join",commands=[])=>exchange(store,mode,id,{client:people[i].client,op,commands,
    ...(op==="join"?{hello:{type:"join",playerKey:people[i].key}}:{})},()=>time);
  return {people,sql,db,store,queue,go,advance:ms=>{time+=ms;},now:()=>time};
}
const frame=result=>result.events.findLast(event=>event.type==="snapshot");

test("simultaneous duels pair two distinct identities once, even across retries, duplicate names and tabs",async t=>{
  const f=await fixture(t,4);
  await Promise.all([f.queue(0),f.queue(1),f.queue(2)]);
  const rows=await Promise.all([0,1,2].map(i=>f.queue(i,"poll")));
  const paired=rows.flatMap((v,i)=>v.state==="matched"?[i]:[]), waiting=rows.find(v=>v.state==="waiting");
  assert.equal(paired.length,2); assert.equal(waiting.count,1);
  const [first,second]=paired, id=rows[first].match;
  assert.equal(rows[second].match,id);
  assert.equal(new Set(paired.map(i=>rows[i].team)).size,2);
  assert.equal((await f.queue(first,"join","ffa",randomKey())).match,id);
  const stranger=await f.go(id,"duel",3);
  assert.match(stranger.events[0].message,/reserved/);
  const hello=await f.go(id,"duel",second);
  assert.equal(hello.events[0].team,rows[second].team);
  const original=await f.go(id,"duel",first);
  f.people[first].client=crypto.randomUUID();
  const freshDevice=await f.go(id,"duel",first);
  assert.equal(freshDevice.events[0].resumeToken,original.events[0].resumeToken);
  assert.equal(freshDevice.events[0].team,rows[first].team);
  const restored=await matchmaking(f.db,{op:"recover",key:f.people[first].key});
  assert.equal(restored.name,f.people[first].name);
  assert.match((await matchmaking(f.db,{op:"recover",key:randomKey()})).error,/not found/);
  assert.ok(!JSON.stringify(frame(freshDevice)).includes(f.people[first].key));
});

test("three FFA players get ten seconds for a fourth; an on-time fourth joins, a late one waits",async t=>{
  for (const offset of [-1,0,1]) {
    const f=await fixture(t,4);
    for (const i of [0,1,2]) await f.queue(i,"join","ffa");
    let first=await f.queue(0,"poll","ffa");
    assert.equal(first.state,"waiting");assert.equal(first.remainingMs,FOURTH_PLAYER_MS);
    f.advance(FOURTH_PLAYER_MS+offset);
    const fourth=await f.queue(3,"join","ffa");
    first=await f.queue(0,"poll","ffa");
    assert.equal(first.state,"matched");
    assert.equal(fourth.state,offset>0?"waiting":"matched");
    if(offset<=0) assert.equal(first.match,fourth.match);
    for (const i of [1,2]) assert.equal((await f.queue(i,"poll","ffa")).match,first.match);
  }
});

test("cancel, expiry, refresh and a lost reply do not duplicate or silently re-enroll a queue ticket",async t=>{
  const f=await fixture(t,5);
  for (const i of [0,1,2]) await f.queue(i,"join","ffa");
  f.advance(6000);
  assert.equal((await f.queue(2,"cancel","ffa")).state,"idle");
  assert.equal((await f.queue(2,"join","ffa")).state,"idle");
  assert.equal((await f.queue(0,"poll","ffa")).remainingMs,null);
  const replacement=await f.queue(3,"join","ffa");
  assert.equal(replacement.remainingMs,FOURTH_PLAYER_MS);
  f.advance(FOURTH_PLAYER_MS);
  assert.equal((await f.queue(1,"poll","ffa")).state,"matched");
  assert.equal((await f.queue(3,"join","ffa")).state,"matched");
  await f.queue(4);
  f.advance(QUEUE_LEASE_MS+1);
  assert.equal((await f.queue(4,"poll")).state,"idle");
  const cancelled=randomKey();
  await f.queue(4,"cancel","duel",cancelled);
  assert.equal((await f.queue(4,"join","duel",cancelled)).state,"idle");
  const next=randomKey();
  assert.equal((await f.queue(4,"join","duel",next)).ticket,next);
  assert.equal((await f.queue(4,"join","duel",cancelled)).state,"idle");
  assert.equal((await f.queue(4,"poll","duel",next)).state,"waiting");
});

test("a restarted service and a second database connection recover the same FFA tickets and deadline",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"battle-queue-test-")), file=join(dir,"match.sqlite");
  let first=new DatabaseSync(file);
  const second=new DatabaseSync(file);
  t.after(()=>{first.close();second.close();unlinkSync(file);rmdirSync(dir);});
  for(const name of ["0000_online_rooms","0001_matchmaking"]) first.exec(readFileSync(new URL("../drizzle/"+name+".sql",import.meta.url),"utf8"));
  const people=Array.from({length:3},()=>({key:randomKey(),ticket:randomKey(),mode:"ffa"}));
  const opened=5000;
  for(const person of people){
    await matchmaking(sqliteBinding(first),{...person,op:"register",name:"Taylor"},opened);
    await matchmaking(sqliteBinding(first),{...person,op:"join"},opened);
  }
  first.close();first=new DatabaseSync(file);
  const poll=(db,i,time)=>matchmaking(sqliteBinding(db),{...people[i],op:"poll"},time);
  assert.equal((await poll(first,0,opened+7000)).remainingMs,3000);
  const [a,b]=await Promise.all([poll(first,0,opened+FOURTH_PLAYER_MS),poll(second,1,opened+FOURTH_PLAYER_MS)]);
  assert.equal(a.match,b.match);assert.equal(a.state,"matched");assert.equal(b.state,"matched");
  const c=await poll(first,2,opened+FOURTH_PLAYER_MS+1);
  assert.equal(c.match,a.match); assert.equal(new Set([a.team,b.team,c.team]).size,3);
});

test("a matched four-seat room waits for its fourth Ready, and an absent player releases the group",async t=>{
  const f=await fixture(t,4);
  for (let i=0;i<4;i++) await f.queue(i,"join","ffa");
  const {match}=await f.queue(0,"poll","ffa");
  for (let i=0;i<3;i++) {
    const joined=await f.go(match,"ffa",i);
    const {team}=joined.events[0];
    const x=team==="blue"?800:100,y=team==="violet"?280:80;
    const after=await f.go(match,"ffa",i,"sync",[
      {round:1,commandId:1,action:{type:"place-warriors",positions:[{x,y}]}},
      {round:1,commandId:2,action:{type:"ready"}}]);
    assert.equal(frame(after).phase,"deploy");assert.equal(frame(after).seats[team].ready,true);
  }
  f.advance(ARRIVAL_MS+1);
  assert.match((await f.go(match,"ffa",0,"sync")).events[0].message,/closed/);
  for(let i=0;i<4;i++)assert.equal((await f.queue(i,"poll","ffa")).state,"idle");
});

test("cancelling an assigned deployment frees its players and protects the room from a late join",async t=>{
  const f=await fixture(t,2);
  await f.queue(0);const {match}=await f.queue(1);
  await f.go(match,"duel",0);
  await f.go(match,"duel",0,"leave");
  assert.equal((await f.queue(1,"poll")).state,"idle");
  assert.match((await f.go(match,"duel",1)).events[0].message,/closed/);
});

test("only the winning checkpoint writes a global duel result; refresh and replay count it once",async t=>{
  const f=await fixture(t,2);
  await f.queue(0); const {match}=await f.queue(1);
  await f.go(match,"duel",0); await f.go(match,"duel",1);
  const key="duel/"+match, saved=await f.store.read(key);
  const state=JSON.parse(saved.data);
  // Start one strike before the end, with the winner known from this hand-built position.
  const {createBattle}=await import("../src/simulation.ts");
  const bases=state.room.state.world.bases;
  const blue=bases.find(b=>b.team==="blue"); blue.hp=1;
  state.room.state.world=createBattle([{id:1,team:"red",kind:"warrior",x:blue.x-19,y:blue.y}],0,bases);
  state.room.state.phase="running";
  assert.ok(await f.store.save(key,saved.version,JSON.stringify(state),f.now()));
  const before=await f.store.read(key); f.advance(100);
  const endings=await Promise.all([f.go(match,"duel",0,"sync"),f.go(match,"duel",1,"sync")]);
  for(const end of endings)assert.equal(frame(end).outcome,"red");
  const result={round:1,winner:"blue"};
  assert.equal(await f.store.save(key,before.version,before.data,f.now(),{result,left:[],closeAll:true}),false);
  f.people[0].client=crypto.randomUUID();
  assert.equal(frame(await f.go(match,"duel",0)).outcome,"red");
  const board=await matchmaking(f.db,{op:"standings",key:f.people[0].key});
  assert.deepEqual({...board.you},{name:"Robin",wins:1,losses:0,draws:0,rank:1});
  assert.deepEqual(board.leaders.map(p=>[p.wins,p.losses]),[[1,0],[0,1]]);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM duel_results").get().n,1);
  await f.go(match,"duel",0,"leave");
  assert.deepEqual(frame(await f.go(match,"duel",1,"sync")).wins,{red:1,blue:0});
  assert.equal((await f.queue(0,"join","ffa",randomKey())).state,"waiting");
});
