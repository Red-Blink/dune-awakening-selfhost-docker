import { friendlyServiceName } from "../../lib/serviceDisplay";
import { friendlyMapName, hasFriendlyMapName } from "../maps/mapNames";

export type LogSietchRow = { partitionId: string; dimension: string; displayName: string };
export type LogService = { service: string; name: string; container: string; group: "Maps" | "Services" };

// Same names as dockerContainerForLogService in the API.
const CONTAINERS: Record<string, string> = { "survival-1": "dune-server-survival-1", survival: "dune-server-survival-1", overmap: "dune-server-overmap", gateway: "dune-server-gateway", coriolis: "dune-coriolis-coordinator", console: "redblink-dune-docker-console" };
export function logContainer(service: string) {
  return CONTAINERS[service] || (service.startsWith("dune-") ? service : `dune-${service}`);
}

const FIRST_MAPS = ["Hagga Basin", "Deep Desert", "Overland", "Arrakeen", "Harko Village"];
const isMap = (container: string) => /^dune-server-/i.test(container) && !/^dune-server-gateway$/i.test(container);

export function logService(service: string, sietches: LogSietchRow[] = []): LogService {
  const container = logContainer(service);
  if (!isMap(container)) return { service, container, group: "Services", name: container === "dune-server-gateway" ? "Gateway" : friendlyServiceName(service) };
  const id = container.replace(/^dune-server-/i, "").replaceAll("-", "_");
  const survival = id.match(/^survival_1(?:_(\d+))?$/i);
  if (survival) {
    const partition = survival[1] || "1";
    const sietch = sietches.find((row) => row.partitionId === partition) || (partition === "1" ? sietches.find((row) => String(row.dimension) === "0") : undefined);
    const title = sietch?.displayName?.trim();
    // One sietch is simply the map; several need their own name.
    return { service, container, group: "Maps", name: survival[1] || sietches.length > 1 ? `Hagga Basin (${title || partition})` : "Hagga Basin" };
  }
  if (hasFriendlyMapName(id)) return { service, container, group: "Maps", name: friendlyMapName(id) };
  // Further instances of a map end in their partition number.
  const instance = id.match(/^(.+)_(\d+)$/);
  if (instance && hasFriendlyMapName(instance[1])) return { service, container, group: "Maps", name: `${friendlyMapName(instance[1])} (${instance[2]})` };
  return { service, container, group: "Maps", name: friendlyServiceName(container) };
}

export function sortLogServices(services: LogService[]) {
  const rank = ({ name }: LogService) => { const at = FIRST_MAPS.findIndex((first) => name === first || name.startsWith(`${first} (`)); return at < 0 ? FIRST_MAPS.length : at; };
  return [...services].sort((a, b) => a.group === b.group ? rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }) : a.group === "Maps" ? -1 : 1);
}

/** Containers Docker reports as up, from the text of "dune services". */
export function runningContainers(text: string) {
  return new Set(text.split(/\r?\n/).filter((line) => /\b(?:up|running)\b/i.test(line)).map((line) => line.trim().split(/\s+/)[0]));
}
