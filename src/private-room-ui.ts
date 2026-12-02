import { MATCHES, type MatchMode } from "./battlefield.ts";
import { randomKey } from "./matchmaking-protocol.ts";
import { ROOM_CODE } from "./match-link.ts";
import { lobbyRequest, LobbyInputError } from "./player-profile.ts";
import { rememberHostSeat } from "./room-connection.ts";

function newCode() {
  // The 32 characters omit lookalikes in codes generated for a host.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), byte => alphabet[byte % 32]).join("");
}

export function openPrivateRoom(mode: MatchMode) {
  const dialog = document.querySelector<HTMLDialogElement>("#private-room")!;
  const form = dialog.querySelector("form")!, input = form.querySelector("input")!;
  const buttons = form.querySelectorAll<HTMLButtonElement>("button");
  const error = document.getElementById("room-error")!;
  dialog.querySelector("h2")!.textContent = MATCHES[mode].name;
  document.title = MATCHES[mode].name + " · Battle Sandbox";
  const home = document.querySelector<HTMLAnchorElement>("#room-leave")!.href;
  dialog.querySelector(".dialog-close")!.addEventListener("click", () => location.replace(home));
  dialog.addEventListener("cancel", event => { event.preventDefault(); location.replace(home); });
  input.addEventListener("input", () => { error.textContent = ""; input.removeAttribute("aria-invalid"); });
  const request = randomKey(); // A retry after a lost create reply reclaims the same host seat.
  let generated = newCode(), busy = false;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    const create = (event.submitter as HTMLButtonElement | null)?.value === "create";
    const typed = input.value.trim();
    if ((!create || typed) && !ROOM_CODE.test(typed)) {
      error.textContent = "Enter four letters or numbers.";
      input.setAttribute("aria-invalid","true"); input.focus(); return;
    }
    busy = true;
    form.setAttribute("aria-busy","true");
    input.readOnly = true;
    for (const button of buttons) button.disabled = true;
    error.textContent = create ? "Creating room…" : "Joining room…";
    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        try {
          const reply = await lobbyRequest<{match:string; hostSeat?:string}>(
            {op:create ? "create" : "join", mode, code:typed.toUpperCase() || generated, ...(create ? {request} : {})}, "/api/private-rooms");
          if (reply.hostSeat) rememberHostSeat(mode,reply.match,reply.hostSeat);
          const url = new URL(location.href);
          url.searchParams.delete("new"); url.searchParams.set("match",reply.match);
          history.replaceState(null,"",url);
          dialog.close();
          await import("./room-client.ts");
          return;
        } catch (cause) {
          if (!create || typed || !(cause instanceof LobbyInputError && cause.taken)) throw cause;
          generated = newCode();
        }
      }
      throw new LobbyInputError("Please choose a code and try again.");
    } catch (cause) {
      error.textContent = cause instanceof LobbyInputError ? cause.message : "Couldn't reach the room. Try again.";
      input.focus();
    } finally {
      busy = false; input.readOnly = false;
      form.removeAttribute("aria-busy");
      for (const button of buttons) button.disabled = false;
    }
  });
  dialog.showModal();
}
