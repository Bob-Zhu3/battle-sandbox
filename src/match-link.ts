import type { MatchMode } from "./battlefield.ts";
import { isQueueMatch } from "./matchmaking-protocol.ts";

export const ROOM_CODE = /^[a-z0-9]{4}$/i;
const codedMatch = /^r([A-Z0-9]{4})[a-f0-9]{20}$/;
export const roomCode = (id: string | null) => id ? codedMatch.exec(id)?.[1] : undefined;
export const isMatchId = (value: string) => /^[a-f0-9]{20}$/.test(value) || isQueueMatch(value) || !!roomCode(value);

export function newMatchId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), b => b.toString(16).padStart(2,"0")).join("");
}

export function matchMode(pathname: string): MatchMode | undefined {
  const route = pathname.replace(/\/(?:index\.html)?$/, "").split("/").pop();
  if (route === "room") return "duel";
  if (route === "ffa") return "ffa";
}
