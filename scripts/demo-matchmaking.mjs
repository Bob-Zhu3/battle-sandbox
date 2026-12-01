import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { createGameServer } from "../server/http.ts";

const {values}=parseArgs({options:{headless:{type:"boolean",default:false},output:{type:"string"}}});
const headless=values.headless;
const output=values.output && resolve(values.output);
if(output)await mkdir(output,{recursive:true});
const {http,closeRoom}=createGameServer();
http.listen(0,"127.0.0.1"); await once(http,"listening");
const home="http://127.0.0.1:"+http.address().port+"/";
const launchOptions={headless,channel:existsSync(chromium.executablePath())?undefined:"chrome"};
const browser=await chromium.launch(launchOptions);
let secondBrowser;
const pages=[];
const names=["Wren","Ibis","Finch","Kite"];
const wait={timeout:30_000};
async function menu(p,selector) {
  await p.locator("#demo-picker summary").click();
  await p.locator(selector).click();
}
async function enter(p,mode) { await menu(p,'[data-find="'+mode+'"]'); }
async function showCheckpoint(page,message,next) {
  console.log(message);
  if(headless || !process.stdin.isTTY)return;
  await page.bringToFront();
  const terminal=createInterface({input:process.stdin,output:process.stdout});
  try { await terminal.question("Press Enter in the terminal to "+next+". "); }
  finally { terminal.close(); }
}
async function openRecoveryBrowser() {
  const programFiles=process.env["ProgramFiles(x86)"];
  if(process.platform==="win32" && programFiles && existsSync(join(programFiles,"Microsoft","Edge","Application","msedge.exe"))) {
    try { return await chromium.launch({headless,channel:"msedge"}); }
    catch { /* The installed test browser can also start a separate, empty profile. */ }
  }
  return chromium.launch(launchOptions);
}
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
  let recovery;
  for(const [i,name] of names.entries()){
    const ctx=await browser.newContext({viewport:i%2?{width:820,height:660}:{width:1100,height:750},permissions:["clipboard-read","clipboard-write"]});
    const page=await ctx.newPage();pages.push(page);
    await page.goto(home);await menu(page,"#open-profile");
    await page.locator("#player-input").fill(name);await page.locator("#player-save").click();
    await page.locator("#profile-name").getByText(name,{exact:true}).waitFor();
    if(i===0) {
      await page.locator("#copy-player-key").click();
      const manualKey=page.locator("#manual-player-key");
      await page.getByText("Key copied",{exact:true}).or(manualKey).filter({visible:true}).waitFor();
      recovery=await manualKey.isVisible() ? await manualKey.inputValue() : await page.evaluate(()=>navigator.clipboard.readText());
      assert.ok(/^[a-f0-9]{32}$/.test(recovery),"The game supplied a recovery key");
    }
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
  console.log("Final result: Wren wins. Wren has 1 W / 0 L.");
  await a.reload();
  await a.locator("#global-result").waitFor({state:"visible"});
  assert.match(await a.locator("#global-result").textContent(),/1 W \/ 0 L/);
  if(output)await a.locator("#result").screenshot({path:join(output,"duel-after-refresh.png")});
  await showCheckpoint(a,"Original browser after refresh: Wren still has 1 W / 0 L.","restore Wren in a separate browser");
  secondBrowser=await openRecoveryBrowser();
  const recovered=await secondBrowser.newPage({viewport:{width:940,height:710}});
  await recovered.goto(home);
  await menu(recovered,"#open-standings");
  await recovered.getByText("Public duels · ranked by wins",{exact:true}).waitFor();
  await recovered.getByRole("button",{name:"Close standings"}).click();
  await menu(recovered,"#open-profile");
  await recovered.locator("#player-switch").click();await recovered.locator("#player-input").fill(recovery);
  await recovered.locator("#player-save").click();await recovered.locator("#profile-name").getByText("Wren",{exact:true}).waitFor();
  await recovered.getByRole("button",{name:"Close player profile"}).click();await menu(recovered,"#open-standings");
  await recovered.getByText("Your rank #1 · 1 W / 0 L / 0 D",{exact:true}).waitFor();
  const rows=recovered.locator("#standings-table tbody tr");
  assert.equal(await rows.count(),2);
  assert.deepEqual(await rows.nth(0).locator("td").allTextContents(),["1","Wren","1","0","0"]);
  assert.deepEqual(await rows.nth(1).locator("td").allTextContents(),["2","Ibis","0","1","0"]);
  if(output)await recovered.locator("#standings-dialog").screenshot({path:join(output,"duel-after-recovery.png")});
  await showCheckpoint(recovered,"Fresh browser after key recovery: Wren has 1 W / 0 L. Ibis has 0 W / 1 L.","show the three- and four-player queues");
  await secondBrowser.close();secondBrowser=undefined;
  await leave([a,b]);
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
  await secondBrowser?.close();
  await browser.close();
  closeRoom();
  await new Promise(resolve=>http.close(resolve));
}
