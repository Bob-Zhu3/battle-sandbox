import { isMatchId, matchMode } from "./match-link.ts";

const mode = matchMode(location.pathname);
if (mode) {
  const match = new URL(location.href).searchParams.get("match");
  if (match && isMatchId(match)) void import("./room-client.ts");
  else void import("./private-room-ui.ts").then(module => module.openPrivateRoom(mode));
} else {
  void import("./main.ts");
  void import("./matchmaking-ui.ts");
}
