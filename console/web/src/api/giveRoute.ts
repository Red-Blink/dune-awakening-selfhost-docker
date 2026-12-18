import { post } from "./client";

// POST /api/give: the one route to give, fill and add items to a container or a player and to delete items from one (see
// docs/console/give-route.md). The pages' calls keep their own functions and arguments; each builds the body for this route.
export const GIVE_ROUTE = "/api/give";

// The route needs its own actions next to the one a page action always needed, so a custom role or API key written before the route
// existed is refused with the generic "does not have permission" answer. The page cannot tell which action is missing; it names the
// ones the route adds, so the operator knows what to grant.
const MISSING_ACTIONS_HINT =
  " The Console's give, fill, add and delete actions now go through one route, which also needs the bases:unified-give action (and bases:unified-delete to delete) in a custom role or API key.";

export async function giveRoute<T>(body: Record<string, unknown>): Promise<T> {
  try {
    return await post<T>(GIVE_ROUTE, body);
  } catch (error) {
    if (error instanceof Error && (error as { status?: number }).status === 403 && !error.message.includes("bases:unified-give")) {
      error.message += MISSING_ACTIONS_HINT;
    }
    throw error;
  }
}

export const vehicleTarget = (vehicleId: string) => ({ type: "vehicle", vehicleId });
export const playerTarget = (playerId: string) => ({ type: "player", playerId });
export const baseContainerTarget = (baseId: string, containerId: string) => ({ type: "baseContainer", baseId, containerId });
