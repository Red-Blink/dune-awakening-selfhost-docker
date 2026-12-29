import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Building2, Car, Download, EllipsisVertical, Eye, Fuel, Navigation, Scroll } from "lucide-react";
import { basesApi } from "../../api/bases";
import { api } from "../../api/client";
import { playersApi } from "../../api/players";
import { vehiclesApi, type VehicleRow } from "../../api/vehicles";
import { useFloatingFrame } from "../../skins/frame";
import { MenuButton, Meter, PulseButton, RunButton, toast } from "../../spatial";
import { pictureForVehicle } from "../vehicles/VehicleGarage";
import { friendlyMapName } from "../maps/mapNames";
import { friendlyInlineError } from "./playerAdminUtils";
import { settleTask } from "./playerTargets";

type Row = Record<string, unknown>;
type Loaded<T> = { rows: T[]; error: string } | null;
const DAY = 86_400;
const FUEL_WEEK = 7 * DAY;
const text = (value: unknown) => String(value ?? "").trim();

export function Sub({ title, side, children, className = "" }: { title: string; side?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`sp-pl-sub ${className}`} aria-label={title}><div className="sp-flex between"><h3>{title}</h3>{side}</div>{children}</section>;
}

function runtime(seconds: number) {
  const days = Math.floor(seconds / DAY), hours = Math.floor(seconds % DAY / 3600);
  return days ? `${days} d ${hours} h` : `${hours} h`;
}

function useRows<T>(read: () => Promise<{ rows?: T[]; reason?: string }>, key: string) {
  const [state, setState] = useState<Loaded<T>>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async () => { try { const result = await read(); setState({ rows: result.rows || [], error: result.reason || "" }); } catch (error) { setState({ rows: [], error: friendlyInlineError(error) }); } }, [key]);
  useEffect(() => { void load(); }, [load]);
  return [state, load] as const;
}

async function downloadBlueprint(row: Row) {
  const response = await fetch(`/api/blueprints/${encodeURIComponent(text(row.id))}/export`);
  if (!response.ok) throw new Error(`The blueprint export failed with status ${response.status}.`);
  const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
  link.href = url;
  link.download = `${text(row.name).replace(/[^a-zA-Z0-9_-]/g, "_") || `blueprint_${text(row.id)}`}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** What a character owns, at a glance. `onManage` opens the full tools of a kind. */
export function PlayerAssets({ playerId, playerName, isOnline, confirmAction, onManage, onRefresh, onActionLog, spawn }: {
  playerId: string; playerName: string; isOnline: boolean; spawn: ReactNode;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  onManage: (kind: "Bases" | "Vehicles" | "Blueprints") => void; onRefresh: () => void; onActionLog: (actionType: string, target: string, amount: string, notes: string) => void;
}) {
  const floating = useFloatingFrame();
  const [bases, reloadBases] = useRows<Row>(() => basesApi.forPlayer(playerId, { access: "owner", pageSize: 200 }), playerId);
  const [vehicles] = useRows<VehicleRow>(() => vehiclesApi.forPlayer(playerId, { access: "owner" }), playerId);
  const [blueprints] = useRows<Row>(async () => {
    const response = await api<Row[] | { rows: Row[] }>("/api/blueprints"), rows = Array.isArray(response) ? response : response.rows || [];
    return { rows: rows.filter((row) => text(row.owner_id ?? row.owner_name ?? row.player_id) === playerId) };
  }, playerId);

  async function teleport(base: Row) {
    const name = text(base.name) || "Unnamed Base";
    if (!(await confirmAction(`Teleport ${playerName} to ${name}?`, { title: "Teleport Player", confirmLabel: "Teleport", details: [{ label: "Player", value: playerName, tone: "accent" }, { label: "Destination", value: name, tone: "success" }] }))) return;
    try {
      const response = await playersApi.teleport(playerId, { mode: "base", destinationId: text(base.id) });
      if (response.supported === false) throw new Error(response.reason || "Teleport is not supported by this server schema.");
      if (response.task) await settleTask(response.task);
      toast(`${playerName} Teleported`, { text: `Destination: ${name}` });
      onActionLog("Teleport", playerName, name, "Succeeded");
      onRefresh();
    } catch (error) {
      toast("Teleport Failed", { text: friendlyInlineError(error), tone: "danger" });
      onActionLog("Teleport", playerName, name, `Failed: ${friendlyInlineError(error)}`);
    }
  }
  async function refuel(base: Row) {
    try {
      const response = await basesApi.refillGenerators(text(base.id));
      if (response.supported === false) throw new Error(response.reason || "Generators cannot be refueled on this server.");
      toast(response.result?.queued ? "Refuel Queued" : "Generators Refueled", { text: response.result?.queued ? `${text(base.name)}: applied when its map next restarts or stops.` : text(base.name) });
      void reloadBases();
    } catch (error) { toast("Refuel Failed", { text: friendlyInlineError(error), tone: "danger" }); }
  }
  const list = <T,>(state: Loaded<T>, empty: string, render: (row: T) => ReactNode) => !state ? <p className="muted loading-dots" role="status">Loading</p> : <>{state.error && <p className="sp-note bad" role="alert">{state.error}</p>}{state.rows.length ? state.rows.map(render) : !state.error && <p className="muted">{empty}</p>}</>;
  const pieces = (row: Row) => { const count = Number(row.building_count ?? row.piece_count ?? row.pieces ?? row.building_pieces); return Number.isFinite(count) && count > 0 ? `${count.toLocaleString()} pieces` : ""; };

  return <>
    <Sub title="Bases">{list(bases, "This character owns no base.", (base) => {
      const seconds = Number(base.generatorRuntimeSeconds), hasFuel = Number(base.generatorCount) > 0 || seconds > 0, share = seconds / FUEL_WEEK * 100, name = text(base.name) || "Unnamed Base";
      return <div className="sp-pl-asset" key={text(base.id)}><span className="sp-pl-asset-ic"><Building2 size={18} aria-hidden="true" /></span><div><strong data-no-translate>{name}</strong><small>{[text(base.base_type || base.type), friendlyMapName(base.map), pieces(base)].filter(Boolean).join(" · ")}</small></div>
        <div className="sp-pl-line"><span>Power</span><Meter value={hasFuel ? share : 0} tone={seconds < DAY ? "bad" : "ok"} label={`Fuel of ${name}, as a share of one week`} /><span className="sp-num right">{hasFuel ? runtime(seconds) : "None"}</span></div>
        {floating ? <MenuButton className="ghost sm" icon={EllipsisVertical} label={`Actions for ${name}`} items={[{ label: "Teleport Player Here", icon: Navigation, disabled: !isOnline, note: isOnline ? undefined : "The player must be online", run: () => void teleport(base) }, { label: "Refuel Generators", icon: Fuel, run: () => void refuel(base) }, { label: "Manage Bases", icon: Eye, run: () => onManage("Bases") }]} /> : <div className="sp-flex sp-pl-asset-actions">
          <button type="button" className="sp-btn sm" onClick={() => onManage("Bases")}><Eye size={16} aria-hidden="true" />Manage Bases</button>
          <button type="button" className="sp-btn sm" disabled={!isOnline} title={isOnline ? undefined : "The player must be online"} onClick={() => void teleport(base)}><Navigation size={16} aria-hidden="true" />Teleport Player Here</button>
          <PulseButton className="sp-btn sm" ask="Refuel Generators?" onConfirm={() => void refuel(base)}><Fuel size={16} aria-hidden="true" />Refuel Generators</PulseButton>
        </div>}</div>;
    })}</Sub>
    <Sub title="Vehicles" side={spawn}>{list(vehicles, "This character owns no vehicle.", (vehicle) => {
      const picture = pictureForVehicle(vehicle.type), condition = vehicle.condition_percent, name = vehicle.name || vehicle.type;
      return <div className="sp-pl-asset" key={vehicle.id}>{picture ? <img src={picture} alt="" /> : <span className="sp-pl-asset-ic"><Car size={18} aria-hidden="true" /></span>}<div><strong data-no-translate>{name}</strong><small>{[vehicle.type, friendlyMapName(vehicle.map)].filter(Boolean).join(" · ")}</small></div>
        <div className="sp-pl-line"><span>Condition</span><Meter value={condition ?? 0} tone={condition == null ? "" : condition < 35 ? "bad" : condition < 65 ? "" : "ok"} label={`Condition of ${name}`} /><span className="sp-num right">{condition == null ? "–" : `${Math.round(condition)} %`}</span></div>
        {floating ? <MenuButton className="ghost sm" icon={EllipsisVertical} label={`Actions for ${name}`} items={[{ label: "Manage Vehicles", icon: Eye, note: "Components, cargo and permissions", run: () => onManage("Vehicles") }]} />
          : <button type="button" className="sp-btn sm" title="Components, cargo and permissions" onClick={() => onManage("Vehicles")}><Eye size={16} aria-hidden="true" />Manage Vehicles</button>}</div>;
    })}</Sub>
    <Sub title="Blueprints">{list(blueprints, "This character has saved no blueprint.", (row) => <div className="sp-pl-asset" key={text(row.id)}><span className="sp-pl-asset-ic"><Scroll size={18} aria-hidden="true" /></span><div><strong data-no-translate>{text(row.name) || `Blueprint ${text(row.id)}`}</strong><small>{Number(row.pieces || 0).toLocaleString()} pieces · {Number(row.placeables || 0).toLocaleString()} placeables</small></div><span />
      <RunButton className="sp-btn ghost square sm" aria-label={`Download ${text(row.name) || "Blueprint"}`} title="Download Blueprint" busyLabel="" doneLabel="" run={() => downloadBlueprint(row)} onError={(error) => toast("Download Failed", { text: friendlyInlineError(error), tone: "danger" })}><Download size={17} aria-hidden="true" /></RunButton></div>)}</Sub>
  </>;
}
