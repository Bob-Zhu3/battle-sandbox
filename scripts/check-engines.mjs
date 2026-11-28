import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import vm from "node:vm";
import { build } from "vite";
import { CROWD_REFERENCES } from "./crowd-references.mjs";
import { FINAL_TICK, runCrowd, snapshot } from "./engine-fixture.mjs";

// Replays bench-crowd's two fights in V8 and in bare engine shells. Every tick's world must
// match V8's; on a mismatch this finds the first tick, field and Math call that differ.
const {values} = parseArgs({options: {jsc: {type: "string"}}});
const here = dirname(fileURLToPath(import.meta.url));
const counts = [80, 200];
const systemJsc = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";
// Engines may round these differently. The rest of Math is exactly specified.
const inexact = ["acos", "acosh", "asin", "asinh", "atan", "atan2", "atanh", "cbrt", "cos", "cosh", "exp", "expm1",
  "hypot", "log", "log10", "log1p", "log2", "pow", "sin", "sinh", "sqrt", "tan", "tanh"];

// Runs inside every engine after the bundle. print() is the only output the shells share.
function drive(fixture, job, inexact) {
  const emit = (count, tag, text) => print(count + " " + tag + " " + text);
  if (job.mode === "trace") for (const count of job.counts) {
    const last = fixture.runCrowd(count, world => emit(count, world.tick, JSON.stringify(world)));
    emit(count, "snapshot", fixture.snapshot(last));
  }
  if (job.mode === "calls") {
    let calls = job.tick === 0 ? [] : undefined;
    for (const name of inexact) {
      const exact = Math[name];
      Math[name] = (...args) => { const result = exact(...args); calls?.push([name, ...args, result]); return result; };
    }
    fixture.runCrowd(job.count, world => {
      if (world.tick === job.tick) { emit(job.count, world.tick, JSON.stringify(calls)); calls = undefined; }
      else if (world.tick === job.tick - 1) calls = [];
    });
  }
}

function onPath(name) {
  for (const folder of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const file = join(folder, name);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return file; } catch { /* Not here. */ }
  }
}
function jscName(path) {
  try {
    const plist = resolve(dirname(path), "../Resources/Info.plist");
    return "JavaScriptCore " + execFileSync("plutil", ["-extract", "CFBundleVersion", "raw", plist], {encoding: "utf8", stdio: "pipe"}).trim();
  } catch { return "JavaScriptCore"; }
}
function spiderMonkey() {
  for (const name of ["js", "sm"]) {
    const path = onPath(name);
    const version = path && spawnSync(path, ["--version"], {encoding: "utf8", timeout: 10_000}).stdout?.match(/JavaScript-C(\S+)/)?.[1];
    if (version) return {name: "SpiderMonkey " + version, path};
  }
}

const digest = text => createHash("sha256").update(text, "utf8").digest("hex");
function parse(line) {
  const a = line.indexOf(" "), b = line.indexOf(" ", a + 1);
  return {count: Number(line.slice(0, a)), tag: line.slice(a + 1, b), text: line.slice(b + 1)};
}
function ulps(a, b) {
  const bits = new BigInt64Array(new Float64Array([a, b]).buffer);
  const order = n => n < 0n ? -(n & 0x7fffffffffffffffn) : n;
  const gap = order(bits[0]) - order(bits[1]);
  return gap < 0n ? -gap : gap;
}
const show = n => typeof n === "number" && Number.isFinite(n) ? String(n) : JSON.stringify(n);
const gap = (a, b) => typeof a === "number" && typeof b === "number" ? " (" + ulps(a, b) + " ulp)" : "";

// The first leaf, in V8's key order, whose value differs.
function firstDifference(a, b, path = []) {
  if (a === b) return;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
    return {path, ours: a, theirs: b};
  const keys = Array.isArray(a) ? Array.from({length: Math.max(a.length, b.length)}, (_, i) => i)
    : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) {
    const found = firstDifference(a[key], b[key], [...path, key]);
    if (found) return found;
  }
}
function fieldName(world, path) {
  return path.map((key, i) => {
    if (typeof key !== "number") return (i ? "." : "") + key;
    const unit = i === 1 && path[0] === "units" ? world.units[key] : undefined;
    return "[" + key + "]" + (unit ? " (id " + unit.id + ", " + unit.team + " " + unit.kind + ")" : "");
  }).join("");
}

let scratch, bundle;
const program = job => bundle + "\n;(" + drive.toString() + ")(EngineFixture, " + JSON.stringify(job) + ", " + JSON.stringify(inexact) + ");\n";
function runV8(code) {
  const lines = [];
  vm.runInNewContext(code, {print: text => lines.push(String(text))});
  return lines;
}
function shell(path) {
  return code => {
    const file = join(scratch, "engine-check.js");
    writeFileSync(file, code);
    const run = spawnSync(path, [file], {encoding: "utf8", maxBuffer: 1 << 30, timeout: 600_000});
    if (run.status !== 0) throw Error(path + " exited with " + (run.status ?? run.signal) + "\n" + (run.stderr + run.stdout).trim().slice(-2000));
    return run.stdout.split("\n").filter(Boolean);
  };
}
// Each fight's serialized world for ticks 0 to 152, plus the hash of the benchmark's fields.
function replay(engine) {
  const fights = Object.fromEntries(counts.map(count => [count, {worlds: []}]));
  for (const {count, tag, text} of engine.run(program({mode: "trace", counts})).map(parse)) {
    const fight = fights[count];
    if (!fight) continue; // Shell chatter, not a fixture line.
    if (tag === "snapshot") fight.hash = digest(text);
    else fight.worlds[Number(tag)] = text;
  }
  for (const count of counts) if (!fights[count].hash || fights[count].worlds.length !== FINAL_TICK + 1)
    throw Error(engine.name + " did not finish the " + count + "-troop fight");
  return fights;
}

function explain(engine, count, ours, theirs) {
  const formatted = [];
  for (let tick = 0; tick <= FINAL_TICK; tick++) {
    if (ours[tick] === theirs[tick]) continue;
    const a = JSON.parse(ours[tick]), found = firstDifference(a, JSON.parse(theirs[tick]));
    if (!found) { formatted.push(tick); continue; }
    console.log("  first diverging tick: " + tick + (tick ? " (identical through tick " + (tick - 1) + ")" : ""));
    console.log("  first differing field: " + fieldName(a, found.path) + ": V8 " + show(found.ours) + ", " + engine.short + " " + show(found.theirs) + gap(found.ours, found.theirs));
    const calls = run => JSON.parse(run(program({mode: "calls", count, tick})).map(parse)[0].text);
    const ourCalls = calls(runV8), theirCalls = calls(engine.run);
    const index = Array.from({length: Math.max(ourCalls.length, theirCalls.length)}, (_, i) => i)
      .find(i => JSON.stringify(ourCalls[i]) !== JSON.stringify(theirCalls[i]));
    if (index === undefined) console.log("  every inexact Math call on that step returned the same value (" + ourCalls.length + " calls)");
    else {
      const [name, ...args] = ourCalls[index] ?? [], result = args.pop(), other = theirCalls[index]?.at(-1);
      const sameCall = JSON.stringify(ourCalls[index]?.slice(0, -1)) === JSON.stringify(theirCalls[index]?.slice(0, -1));
      console.log("  first differing Math call on that step: " + (sameCall
        ? "Math." + name + "(" + args.map(show).join(", ") + ") = V8 " + show(result) + ", " + engine.short + " " + show(other) + gap(result, other)
        : "V8 " + JSON.stringify(ourCalls[index]) + ", " + engine.short + " " + JSON.stringify(theirCalls[index])) +
        ", call " + (index + 1) + " of " + ourCalls.length);
    }
    const last = JSON.parse(ours[FINAL_TICK]), final = JSON.parse(theirs[FINAL_TICK]);
    const changed = last.units.filter((unit, i) => JSON.stringify(unit) !== JSON.stringify(final.units[i])).length;
    const alive = world => world.units.filter(unit => unit.hp > 0).length;
    console.log("  at tick " + FINAL_TICK + ": " + changed + " of " + last.units.length + " units differ; alive V8 " + alive(last) + ", " + engine.short + " " + alive(final));
    return;
  }
  console.log("  the worlds hold the same values; only number formatting differs, first at tick " + formatted[0]);
}

try {
  scratch = mkdtempSync(join(tmpdir(), "engine-check-"));
  const [output] = [await build({root: resolve(here, ".."), configFile: false, logLevel: "error", publicDir: false, build: {
    write: false, minify: false, target: "esnext", lib: {entry: join(here, "engine-fixture.mjs"), formats: ["iife"], name: "EngineFixture"},
  }})].flat();
  bundle = output.output.find(chunk => chunk.type === "chunk").code;

  const engines = [{name: "V8 " + process.versions.v8, short: "V8", run: runV8}];
  const jsc = values.jsc ?? process.env.JSC ?? (existsSync(systemJsc) ? systemJsc : onPath("jsc"));
  if (jsc && !existsSync(jsc)) throw Error("No JavaScriptCore shell at " + jsc);
  if (jsc) engines.push({name: jscName(jsc), short: "JavaScriptCore", run: shell(jsc)});
  const sm = spiderMonkey();
  if (sm) engines.push({name: sm.name, short: "SpiderMonkey", run: shell(sm.path)});

  const fights = engines.map(replay);
  // The bundle must reproduce the source modules before other engines are compared with it.
  for (const count of counts) if (digest(snapshot(runCrowd(count))) !== fights[0][count].hash)
    throw Error("The bundled fixture changes the V8 result for " + count + " troops");

  const rows = [["engine", "troops", "sha-256 of the tick-" + FINAL_TICK + " world", "match"]];
  const mismatches = [];
  for (const count of counts) engines.forEach((engine, i) => {
    const {hash, worlds} = fights[i][count], base = fights[0][count];
    const tick = worlds.findIndex((world, t) => world !== base.worlds[t]);
    if (i && (tick >= 0 || hash !== base.hash)) mismatches.push([engine, count]);
    rows.push([engine.name, String(count), hash, !i ? "baseline" : tick >= 0 ? "NO (from tick " + tick + ")" : hash === base.hash ? "yes" : "NO"]);
  });
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => row[column].length)));
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd());
  console.log("A match means the whole world was identical after every tick from 0 to " + FINAL_TICK + ".");

  const stale = counts.filter(count => CROWD_REFERENCES[count].current !== fights[0][count].hash);
  console.log(stale.length ? "V8 differs from the current reference hash in scripts/crowd-references.mjs for " + stale.join(" and ") + " troops."
    : "V8 matches the current reference hashes in scripts/crowd-references.mjs.");
  if (!sm) console.log("SpiderMonkey was not tested: no js or sm shell on PATH.");
  if (engines.length === 1) console.log("Only V8 was checked: no JavaScriptCore shell found (pass --jsc <path> or set JSC).");
  for (const [engine, count] of mismatches) {
    console.log(engine.name + " differs from V8 for " + count + " troops:");
    explain(engine, count, fights[0][count].worlds, fights[engines.indexOf(engine)][count].worlds);
  }
  process.exitCode = mismatches.length ? 1 : 0;
} finally {
  if (scratch) rmSync(scratch, {recursive: true, force: true});
}
