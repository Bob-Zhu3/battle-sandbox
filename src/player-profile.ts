import { PLAYER_KEY_FORMAT, type Standings } from "./matchmaking-protocol.ts";

export interface Profile {name:string; key:string}
const storageKey = "battle.player.v1";
let memory: Profile | undefined;

export function currentProfile(): Profile | undefined {
  if (memory) return memory;
  for (const store of ["sessionStorage","localStorage"] as const) {
    try {
      const raw=window[store].getItem(storageKey);
      if (!raw) continue;
      const item = JSON.parse(raw);
      if (typeof item.name === "string" && typeof item.key === "string" && PLAYER_KEY_FORMAT.test(item.key)) {
        memory=item;
        if (store==="localStorage") {
          try { sessionStorage.setItem(storageKey,raw); } catch { /* Local storage already holds the key. */ }
        }
        return item;
      }
    } catch { /* Try the other store when this one is unavailable. */ }
  }
}
export function rememberProfile(profile: Profile) {
  const value=JSON.stringify(profile);
  let saved=false;
  for (const store of ["localStorage","sessionStorage"] as const) {
    try { window[store].setItem(storageKey,value); saved=true; } catch { /* Either store can survive navigation. */ }
  }
  if (!saved) throw Error("Allow browser storage to keep your player key through the match.");
  memory=profile;
}
export class LobbyInputError extends Error {
  taken: boolean;
  constructor(message: string, taken = false) { super(message); this.taken=taken; }
}
export async function lobbyRequest<T>(input: Record<string,unknown>, path = "/api/matchmaking"): Promise<T> {
  const host = document.querySelector<HTMLMetaElement>('meta[name="battle-online"]')?.content;
  const url = new URL(path,new URL(host || "/",location.origin));
  const reply = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),
    cache:"no-store",signal:AbortSignal.timeout(8000)});
  const result = await reply.json();
  if (reply.status===400) throw new LobbyInputError(result.error || "Invalid room request.",result.taken === true);
  if (!reply.ok || result.error) throw Error(result.error || "Matchmaking is unavailable.");
  return result as T;
}
export function readStandings() { return lobbyRequest<Standings>({op:"standings",key:currentProfile()?.key}); }
