import { post } from "./client";

// POST /api/give: the one route to give, fill and add items to a container or a player and to delete items from one (see
// docs/console/give-route.md). The pages' calls keep their own functions and arguments; each builds the body for this route.
export const GIVE_ROUTE = "/api/give";

export function giveRoute<T>(body: Record<string, unknown>) {
  return post<T>(GIVE_ROUTE, body);
}

export const vehicleTarget = (vehicleId: string) => ({ type: "vehicle", vehicleId });
export const playerTarget = (playerId: string) => ({ type: "player", playerId });
export const baseContainerTarget = (baseId: string, containerId: string) => ({ type: "baseContainer", baseId, containerId });
