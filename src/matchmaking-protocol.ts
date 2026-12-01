import type { MatchMode, Team } from "./battlefield.ts";

export const FOURTH_PLAYER_MS = 10_000;
export const QUEUE_LEASE_MS = 25_000;
export const ARRIVAL_MS = 60_000;
export const PLAYER_KEY_FORMAT = /^[a-f0-9]{32}$/;
export const TICKET_FORMAT = /^[a-f0-9]{32}$/;
export const isQueueMatch = (id: string | null): id is string => !!id && /^q[a-f0-9]{20}$/.test(id);
export interface PlayerStanding { name: string; wins: number; losses: number; draws: number; rank: number }
export interface Standings { leaders: PlayerStanding[]; you?: PlayerStanding }
export type QueueState =
  | {state: "idle"}
  | {state: "waiting"; mode: MatchMode; ticket: string; count: number; remainingMs: number | null}
  | {state: "matched"; mode: MatchMode; ticket: string; match: string; team: Team};
export function randomKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
}
