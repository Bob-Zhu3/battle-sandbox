import { crowdFormation } from "../src/crowd-formation.ts";
import { Playground } from "../src/playground.ts";
import { UNIT_DEFINITIONS } from "../src/units.ts";

// bench-crowd's runCrowd without a browser: the same Playground calls, stopped at tick 152.
// Keep this file free of host APIs; check-engines bundles it for bare engine shells.
export const FINAL_TICK = 152;

// The benchmark hashes exactly these fields of the tick-152 world.
export function snapshot({tick, units, arrows, spells, effects}) {
  return JSON.stringify({tick, units, arrows, spells, effects});
}

// visit(world) sees the placed armies at tick 0 and the world after every tick.
export function runCrowd(count, visit = () => {}) {
  const play = new Playground();
  play.clear();
  for (const {team, kind, x, y} of crowdFormation(count))
    play.place(team, {type: UNIT_DEFINITIONS[kind].command, positions: [{x, y}]});
  visit(play.world);
  while (play.world.tick < FINAL_TICK) {
    const tick = play.world.tick;
    play.advance();
    if (play.world.tick !== tick + 1) throw Error("The playground stopped at tick " + tick);
    visit(play.world);
  }
  return play.world;
}
