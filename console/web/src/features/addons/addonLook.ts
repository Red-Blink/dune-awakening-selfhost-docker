import { Award, Building2, Car, CloudLightning, Crosshair, Gift, Landmark, Map as MapIcon, MessageCircle, Puzzle, Store, Users, type LucideIcon } from "lucide-react";

import leadership from "./covers/leadership.webp";
import airdrop from "./covers/airdrop.webp";
import ascension from "./covers/ascension.webp";
import status from "./covers/status.webp";
import exchange from "./covers/exchange.webp";
import chat from "./covers/chat.webp";

// Original packages predate cover support. Keep their art local and deterministic.
const artwork = new Map([
  ["leadership-board-demo", leadership], ["dune-airdrop-addon", airdrop],
  ["fluffy-fox-status", status], ["fluffyfox-ascension", ascension], ["eda-exchange-bot", exchange],
  ["leadership-board", leadership], ["chat-monitor", chat], ["community-rewards", ascension]
]);
const ICONS: [RegExp, LucideIcon][] = [
  [/leader|rank|score|achieve/i, Award], [/chat|message|discord|announce/i, MessageCircle], [/reward|gift|airdrop|package|event/i, Gift],
  [/storm|weather|coriolis/i, CloudLightning], [/exchange|market|shop|trade|econom/i, Store], [/base|build/i, Building2], [/vehicle|garage/i, Car],
  [/landsraad|house/i, Landmark], [/kill|combat|pvp/i, Crosshair], [/map|spice/i, MapIcon], [/player|guild|roster/i, Users]
];

export function addonLook({ id, name, provenance }: { id: string; name: string; provenance?: { coverSha256?: string } }) {
  const digest = provenance?.coverSha256;
  const src = digest && /^[a-f0-9]{64}$/.test(digest)
    ? `/api/addons/cover?id=${encodeURIComponent(id)}&sha256=${digest}` : artwork.get(id);
  return { src, Icon: ICONS.find(([pattern]) => pattern.test(`${id} ${name}`))?.[1] || Puzzle };
}
