import type { SpellType } from "./spells.ts";
import type { ArenaPoint, PlacementCommand } from "./deployment.ts";
import type { Battle, Outcome, Team } from "./simulation.ts";
import { MATCHES, STARTING_GOLD, type MatchMode } from "./battlefield.ts";
import { currentUnitKind, RECRUIT_KINDS, UNIT_DEFINITIONS } from "./units.ts";

export const ROOM_SOCKET = MATCHES.duel.socket;
export const TEAM_LIMIT = Math.floor(STARTING_GOLD / Math.min(...RECRUIT_KINDS.map(kind => UNIT_DEFINITIONS[kind].cost)));
export const SNAPSHOT_EVERY = 3;
export type World = Pick<Battle, "tick" | "units" | "arrows" | "bases" | "spells" | "effects" | "marks">;
// An older match can also name the original troop inside a pig, zombie or Cyclops meal.
export function restoreUnitKinds(world: World) {
  for (const u of world.units) {
    u.kind = currentUnitKind(u.kind);
    if (u.hex) u.hex.kind = currentUnitKind(u.hex.kind);
    if (u.zombified) u.zombified.kind = currentUnitKind(u.zombified.kind);
    if (u.lastSwallow) u.lastSwallow.kind = currentUnitKind(u.lastSwallow.kind);
  }
}
export type ControlAction = { type: "ready" | "undo" | "clear" | "new-round" };
export type PurchaseCommand = PlacementCommand | {type: SpellType; positions: readonly ArenaPoint[]};
export type RoomAction = PurchaseCommand | ControlAction;
export type RoomPhase = "deploy" | "countdown" | "running" | "finished";
export function formationsHidden(phase: RoomPhase): boolean {
  return phase === "deploy" || phase === "countdown";
}
export interface Seat { connected: boolean; reserved: boolean; ready: boolean }
export interface Snapshot {
  type: "snapshot";
  round: number;
  revision: number;
  phase: RoomPhase;
  mode: MatchMode;
  countdown: number;
  seats: Partial<Record<Team, Seat>>;
  gold: Partial<Record<Team, number>>;
  world: World;
  outcome: Outcome | null;
  // The leaderboard: battles each seated player has won in this match. Match services older than it omit it.
  wins?: Partial<Record<Team, number>>;
  names?: Partial<Record<Team, string>>;
}
export interface PlacementMessage { round: number; commandId: number; action: PurchaseCommand }
// Ready, Undo and Clear share the purchases' per-round command IDs, so a resent one returns its receipt.
export interface ControlMessage { round: number; commandId: number; action: ControlAction }
export type ReceiptedCommand = PlacementMessage | ControlMessage;
export interface PlacementAck { type: "placement-ack"; round: number; commandId: number; unitIds: number[]; spellId?: number }
export interface CommandAck { type: "command-ack"; round: number; commandId: number }
// controlReceipts tells a newer client that this server also keeps receipts for room controls.
export interface Joined { type: "joined"; team: Team; resumeToken: string; controlReceipts?: true }
export type ClientMessage = { type: "join"; resumeToken?: string; remembered?: string[]; playerKey?: string } | ReceiptedCommand | { round: number; seq: number; action: ControlAction };
export type ServerMessage = Snapshot | Joined | PlacementAck | CommandAck | { type: "error"; message: string; round?: number; commandId?: number };
export interface OnlineExchange { events: ServerMessage[]; close?: number; retry?: boolean }

export const CLOSE = { leave: 4000, full: 4001, expired: 4002, replaced: 4003 } as const;
