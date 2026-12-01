import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { createGameServer } from "../server/http.ts";

const headless=process.argv.includes("--headless");
const {http,closeRoom}=createGameServer();
http.listen(0,"127.0.0.1"); await once(http,"listening");
const home="http://127.0.0.1:"+http.address().port+"/";
const browser=await chromium.launch({headless,channel:existsSync(chromium.executablePath())?undefined:"chrome"});
const pages=[];
const names=["Wren","Ibis","Finch","Kite"];
const wait={timeout:30_000};
async function menu(p,selector) {
  await p.locator("#demo-picker summary").click();
  await p.locator(selector).click();
}
async function enter(p,mode) { await menu(p,'[data-find="'+mode+'"]'); }
async function grouped(players,count) {
  await Promise.all(players.map(p=>p.waitForFunction(()=>!!document.querySelector(".game[data-queued]")?.dataset.team &&
    document.querySelector("#arena").dataset.deploying==="true",null,wait)));
  assert.equal(new Set(players.map(p=>p.url())).size,1);
  const sides=await Promise.all(players.map(p=>p.locator(".game").getAttribute("data-team")));
  assert.equal(new Set(sides).size,count);
  for(const p of players)assert.equal(await p.locator(".pennant:visible").count(),count);
  return sides;
}
async function draw(p,side,large=false) {
  const box=await p.locator("#arena").boundingBox();
  const right=["blue","amber"].includes(side);
  const lower=["violet","amber"].includes(side);
  const x=right?625:large?275:330;
  const y=lower?255:138;
  const point=arenaX=>[box.x+arenaX*box.width/960,box.y+y*box.height/360];
  await p.mouse.move(...point(x)); await p.mouse.down();
  if(large)await p.mouse.move(...point(x+196),{steps:8});
  await p.mouse.up();
}
async function leave(players) {
  for(const p of players)if(await p.locator("#room-leave").isVisible())await p.locator("#room-leave").click();
  await Promise.all(players.map(p=>p.locator("#demo-picker summary").waitFor({state:"visible"})));
}
try {
  for(const [i,name] of names.entries()){
    const ctx=await browser.newContext({viewport:i%2?{width:820,height:660}:{width:1100,height:750},permissions:["clipboard-read","clipboard-write"]});
    const page=await ctx.newPage();pages.push(page);
    await page.goto(home);await menu(page,"#open-profile");
    await page.locator("#player-input").fill(name);await page.locator("#player-save").click();
    await page.locator("#profile-name").getByText(name,{exact:true}).waitFor();
    await page.getByRole("button",{name:"Close player profile"}).click();
  }
  const [a,b,c,d]=pages;
  await enter(a,"duel");await a.getByText("1 / 2 players",{exact:true}).waitFor();
  // The waiting player can still draw in the playground.
  const field=await a.locator("#arena").boundingBox();
  await a.mouse.click(field.x+field.width*.3,field.y+field.height*.46);
  await a.waitForFunction(()=>document.querySelector("#red-count").textContent==="1",null,wait);
  await enter(b,"duel");await enter(c,"duel");
  const teams=await grouped([a,b],2);
  await c.getByText("1 / 2 players",{exact:true}).waitFor();await c.reload();
  await c.getByText("1 / 2 players",{exact:true}).waitFor();
  await c.locator("#queue-cancel").click();await c.locator("#queue-status").waitFor({state:"hidden"});
  console.log("Duel: two browsers share a room; the third keeps its place after refresh and cancels.");
  await draw(a,teams[0],true);await draw(b,teams[1]);
  await Promise.all([a,b].map(p=>p.getByRole("button",{name:"Ready",exact:true}).click()));
  for(const p of [a,b]){
    await p.locator("#global-result").waitFor({state:"visible",timeout:50_000});
    assert.equal(await p.locator("#result-title").textContent(),"Wren wins");
  }
  assert.match(await a.locator("#global-result").textContent(),/1 W \/ 0 L/);
  await a.reload();
  await a.locator("#global-result").waitFor({state:"visible"});
  assert.match(await a.locator("#global-result").textContent(),/1 W \/ 0 L/);
  await leave([a,b]);
  await menu(a,"#open-profile");await a.locator("#copy-player-key").click();
  const recovery=await a.locator("#manual-player-key").isVisible() ? await a.locator("#manual-player-key").inputValue() :
    await a.evaluate(()=>navigator.clipboard.readText());
  await a.getByRole("button",{name:"Close player profile"}).click();
  const spare=await browser.newContext();
  const recovered=await spare.newPage();await recovered.goto(home);await menu(recovered,"#open-profile");
  await recovered.locator("#player-switch").click();await recovered.locator("#player-input").fill(recovery);
  await recovered.locator("#player-save").click();await recovered.locator("#profile-name").getByText("Wren",{exact:true}).waitFor();
  await recovered.getByRole("button",{name:"Close player profile"}).click();await menu(recovered,"#open-standings");
  await recovered.getByText(/Your rank #1 · 1 W/).waitFor();
  await spare.close();
  console.log("Identity: a fresh browser restores Wren's single win with the private key.");
  for(const p of [a,b,c])await enter(p,"ffa");
  await c.getByText(/fourth seat open/).waitFor();
  await grouped([a,b,c],3);
  console.log("Free-for-all: three enter after the ten-second window.");
  await leave([a,b,c]);
  for(const p of [a,b,c])await enter(p,"ffa");
  await c.getByText(/fourth seat open/).waitFor();await enter(d,"ffa");
  const ffa=await grouped(pages,4);
  for(const [i,p] of pages.entries())await draw(p,ffa[i]);
  for(const p of [a,b,c])await p.getByRole("button",{name:"Ready",exact:true}).click();
  assert.equal(await a.locator("#match-state").textContent(),"Deployment");
  await d.getByRole("button",{name:"Ready",exact:true}).click();
  await Promise.all(pages.map(p=>p.waitForFunction(()=>document.querySelector("#match-state").textContent==="Live",null,wait)));
  console.log("Free-for-all: a fourth player fills the last seat; all four deploy and Ready before combat.");
  if(!headless)await new Promise(resolve=>setTimeout(resolve,2000));
} finally {
  await browser.close();
  closeRoom();
  await new Promise(resolve=>http.close(resolve));
}
