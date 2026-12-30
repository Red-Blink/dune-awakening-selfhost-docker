import { useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, Box, Car, CircleDot, CirclePlus, Clock, Crosshair, Eye, Fuel, Gauge, Pickaxe, Plane, Radio, RefreshCw, Shield, Trash2, Wind, Wrench, X, Zap, type LucideIcon } from "lucide-react";
import type { VehicleModule, VehicleRow, VehicleSharedEntry } from "../../api/vehicles";
import { vehiclePicture } from "../../lib/gamePictures";
import { Empty, Expand, Facts, Meter, PulseButton, Segments, openable, useContextMenu, type SegmentItem } from "../../spatial";
import { DELETE_BLOCKED_REASONS, formatCoords, formatMapPartition, mapGridSector, splitComponentName, toNumber, useVehicleInstanceNames, vehicleLifecycleLocation } from "./VehicleTable";
import { VehiclePermissionsTab } from "./VehiclePermissionsTab";
import { VehiclePsuAugmentEditor } from "./VehiclePsuAugmentEditor";
import { VehicleStorageOverlay } from "./VehicleStorageOverlay";

type Confirm = Parameters<typeof VehiclePermissionsTab>[0]["confirmAction"];
type DetailTab = "overview" | "modules" | "storage" | "permissions";
type VehicleGarageProps = {
  rows: VehicleRow[];
  empty: { title: string; text: string };
  confirmAction: Confirm;
  // Deep link from another tab; the nonce increments on every request.
  focusVehicleId?: string;
  focusNonce?: number;
  canEditPermissions: boolean;
  canDeleteVehicle: boolean;
  canDeleteStoredVehicle: boolean;
  storageSupported: boolean;
  queuedDeleteVehicleIds: Set<string>;
  deletingId: string;
  cancelingDeleteId: string;
  // The result of the last delete, repeated inside the open vehicle because
  // the page behind it is covered.
  notice?: ReactNode;
  onError: (text: string) => void;
  onPermissionsSaved: () => void;
  onDeleteVehicle: (vehicle: VehicleRow) => void;
  onCancelQueuedDelete: (vehicle: VehicleRow) => void;
};

// Same limits as the server's low_fuel and worn filters.
export const LOW_FUEL_PERCENT = 40;
export const WORN_PERCENT = 70;

const labelOf = (vehicle: VehicleRow) => String(vehicle.name || `vehicle ${vehicle.id}`);
const isStored = (vehicle: VehicleRow) => vehicle.lifecycle_state === "VehicleRecovery" || vehicle.lifecycle_state === "VehicleBackup";
const modulesOf = (vehicle: VehicleRow): VehicleModule[] => Array.isArray(vehicle.modules) ? vehicle.modules : [];

// Types the picture table does not know by name still say what they are.
const PICTURE_HINTS: [RegExp, string][] = [
  [/medium.*orni|assault|orni.*medium/i, "Assault Ornithopter"], [/transport|carrier/i, "Carrier Ornithopter"], [/orni/i, "Scout Ornithopter"],
  [/crawler/i, "Sandcrawler"], [/sandbike|bike/i, "Sandbike"], [/buggy/i, "Buggy"], [/tank/i, "Battle Tank"], [/tread/i, "BP_TreadWheel"]
];
export function pictureForVehicle(type: unknown) {
  return vehiclePicture(type) || vehiclePicture(PICTURE_HINTS.find(([pattern]) => pattern.test(String(type || "")))?.[1]);
}

const MODULE_ICONS: [RegExp, LucideIcon][] = [[/engine|thruster|booster/i, Gauge], [/generator|psu|power/i, Zap], [/storage|inventory|cargo|hold/i, Box], [/scanner/i, Radio], [/turret|gun|launcher|cannon/i, Crosshair], [/cutter/i, Pickaxe], [/vacuum/i, Wind], [/centrifuge/i, RefreshCw], [/wing/i, Plane], [/tread|track|wheel|locomotion/i, CircleDot]];

function Picture({ vehicle }: { vehicle: VehicleRow }) {
  const src = pictureForVehicle(vehicle.type);
  const [failed, setFailed] = useState("");
  return src && failed !== src ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} /> : <Car className="sp-vehicles-nopic" size={62} strokeWidth={1.2} aria-hidden="true" />;
}

function Gauge2({ label, percent, estimated, observed }: { label: string; percent: number | null; estimated?: boolean; observed?: number | null }) {
  // Without a known maximum the game's raw value is all there is.
  const text = percent !== null ? `${percent}%` : observed !== null && observed !== undefined ? `${Number.isInteger(observed) ? observed.toLocaleString() : observed.toLocaleString(undefined, { maximumFractionDigits: 1 })} current` : "—";
  const title = percent === null ? observed !== null && observed !== undefined ? "Current value is known; maximum capacity is unavailable." : undefined : estimated ? "Estimated from multiple observed vehicles with the same component type." : undefined;
  return <div className="sp-vehicles-gauge" title={title}><span><span>{label}</span><b>{text}</b></span><Meter label={label} value={percent ?? 0} tone={percent !== null && percent < 25 ? "bad" : ""} /></div>;
}

/** Every vehicle as a picture card; the pressed card grows into its details. */
export function VehicleGarage({ rows, empty, confirmAction, focusVehicleId, focusNonce, canEditPermissions, canDeleteVehicle, canDeleteStoredVehicle, storageSupported,
  queuedDeleteVehicleIds, deletingId, cancelingDeleteId, notice, onError, onPermissionsSaved, onDeleteVehicle, onCancelQueuedDelete }: VehicleGarageProps) {
  const [open, setOpen] = useState<{ id: string; origin: HTMLElement | null } | null>(null);
  const [tab, setTab] = useState<DetailTab>("overview");
  const satisfiedFocusNonce = useRef<number | undefined>(undefined);
  const grid = useRef<HTMLDivElement>(null);
  const context = useContextMenu();
  const instanceNames = useVehicleInstanceNames(rows);
  const opened = open && rows.find((row) => String(row.id) === open.id);

  // The open view may not outlive its vehicle being listed: a delete or a
  // changed search drops the row, and with it whatever described it.
  useEffect(() => { if (open && !opened) setOpen(null); }, [open, opened]);

  // The deep link and the rows it needs arrive on different renders, so this
  // waits for the row. The nonce ref stops a later refresh from opening a
  // vehicle the admin already closed.
  useEffect(() => {
    if (focusNonce === undefined || !focusVehicleId || satisfiedFocusNonce.current === focusNonce) return;
    if (!rows.some((row) => String(row.id) === focusVehicleId)) return;
    satisfiedFocusNonce.current = focusNonce;
    show(focusVehicleId, grid.current?.querySelector<HTMLElement>(`[data-vehicle-id="${focusVehicleId}"]`) || null);
  }, [focusNonce, focusVehicleId, rows]);

  if (!rows.length) return <div className="sp-card"><Empty icon={Car} title={empty.title}>{empty.text}</Empty></div>;

  function show(id: string, origin: HTMLElement | null, next: DetailTab = "overview") {
    setTab(next);
    setOpen({ id, origin });
  }

  // One hold per vehicle, on the vehicle itself; a fitted storage module is
  // what says there is anything in it worth opening.
  const hasContents = (vehicle: VehicleRow) => storageSupported && modulesOf(vehicle).some((module) => module.isStorage);

  function state(vehicle: VehicleRow) {
    const lifecycle = vehicleLifecycleLocation(vehicle);
    if (queuedDeleteVehicleIds.has(String(vehicle.id))) return <span className="sp-badge bad" title="Delete queued — applies when this map next restarts or stops"><Clock size={13} aria-hidden="true" />Delete Queued</span>;
    if (isStored(vehicle)) return <span className="sp-badge"><Archive size={13} aria-hidden="true" />{lifecycle}</span>;
    if (vehicle.lifecycle_state === "Travel" || vehicle.lifecycle_state === "AbortedAuthorityTransfer") return <span className="sp-badge info">{lifecycle}</span>;
    if (vehicle.fuel_percent !== null && Number(vehicle.fuel_percent) < LOW_FUEL_PERCENT) return <span className="sp-badge warn"><Fuel size={13} aria-hidden="true" />Low Fuel</span>;
    if (vehicle.condition_percent !== null && Number(vehicle.condition_percent) < WORN_PERCENT) return <span className="sp-badge warn"><Wrench size={13} aria-hidden="true" />Worn</span>;
    return null;
  }

  function live(vehicle: VehicleRow, closed: boolean) {
    return <>
      <div className="sp-vehicles-ride">{closed && <span className="sp-vehicles-state">{state(vehicle)}</span>}<Picture vehicle={vehicle} /></div>
      <div className="sp-vehicles-text">
        <div><h2 data-no-translate>{vehicle.name || "—"}</h2><p className="sp-vehicles-line">{[vehicle.owner || "No Owner", vehicle.type].filter(Boolean).join(", ")}</p></div>
        <div className="sp-vehicles-gauges">
          <Gauge2 label="Condition" percent={toNumber(vehicle.condition_percent)} estimated={vehicle.condition_estimated === true} />
          <Gauge2 label="Fuel" percent={toNumber(vehicle.fuel_percent)} estimated observed={toNumber(vehicle.current_fuel)} />
        </div>
      </div>
    </>;
  }

  function region(vehicle: VehicleRow) {
    const sector = mapGridSector(vehicle);
    return sector ? `Sector ${sector}` : vehicle.region ? String(vehicle.region) : "";
  }

  function overview(vehicle: VehicleRow) {
    const id = String(vehicle.id), place = formatMapPartition(vehicle, instanceNames), lifecycle = vehicleLifecycleLocation(vehicle);
    const shared: VehicleSharedEntry[] = Array.isArray(vehicle.shared_with) ? vehicle.shared_with : [];
    const estimated = vehicle.condition_estimated === true || vehicle.fuel_percent !== null;
    return <>
      <div className="sp-cols sp-vehicles-overview">
        <section className="sp-stack">
          <p className="muted">{queuedDeleteVehicleIds.has(id) ? "This vehicle disappears with the next restart of its map." : isStored(vehicle) ? "This vehicle is put away. Its owner can bring it back in the game." : <>{labelOf(vehicle)} is parked in {place}.</>}</p>
          <div className="sp-flex">
            {hasContents(vehicle) && <button type="button" className="sp-btn primary" onClick={() => setTab("storage")}><Box size={16} aria-hidden="true" />View Contents</button>}
            <button type="button" className={`sp-btn ${hasContents(vehicle) ? "" : "primary"}`} onClick={() => setTab("modules")}><Wrench size={16} aria-hidden="true" />View Modules</button>
          </div>
          {estimated && <p className="sp-small muted">Percentages without a stored maximum are Estimated from other vehicles.</p>}
        </section>
        <Facts items={[["Owner", vehicle.owner], ["Type", vehicle.type], ["Map", <span title={`${vehicle.map || "Unknown map"} · ${lifecycle || `Partition ${vehicle.partition_id}`}`}>{place}</span>], ["Location", formatCoords(vehicle)], ["Region", region(vehicle)], ["Modules", modulesOf(vehicle).length],
          ["Shared With", shared.length ? <>{shared.map((entry) => <span className="sp-vehicles-shared" key={`${entry.name}-${entry.rank}`}>{entry.name} ({entry.label})</span>)}</> : null], ["Vehicle ID", id]]} />
      </div>
      {canDeleteVehicle && remove(vehicle)}
    </>;
  }

  function remove(vehicle: VehicleRow) {
    const id = String(vehicle.id), label = labelOf(vehicle);
    if (queuedDeleteVehicleIds.has(id)) return <div className="sp-vehicles-danger"><div><strong>Delete Queued</strong><small>Applies when this map next restarts or stops.</small></div>
      <PulseButton ask="Keep Vehicle?" title="Cancel Queued Delete" aria-label={`Cancel queued delete for ${label}`} disabled={cancelingDeleteId === id} onConfirm={() => onCancelQueuedDelete(vehicle)}><X size={16} aria-hidden="true" />Keep Vehicle</PulseButton></div>;
    const stored = canDeleteStoredVehicle && vehicle.lifecycle_state === "VehicleRecovery";
    const blocked = stored ? "" : DELETE_BLOCKED_REASONS[String(vehicle.lifecycle_state || "")];
    const name = stored ? "Delete Stored Vehicle" : "Delete Vehicle";
    // aria-disabled keeps a blocked button focusable, so its reason is
    // reachable by keyboard. The dialog names the owner and the backup.
    return <div className="sp-vehicles-danger"><div><strong>{name}</strong><small>{blocked || "Removes the vehicle and everything stored inside."}</small></div>
      <button type="button" className="sp-btn danger" title={blocked || name} aria-label={blocked ? `Cannot delete ${label}: ${blocked}` : `Delete ${stored ? "stored vehicle " : ""}${label}`} aria-disabled={blocked ? true : undefined} disabled={deletingId === id}
        onClick={() => { if (!blocked) onDeleteVehicle(vehicle); }}><Trash2 size={16} aria-hidden="true" />{name}</button></div>;
  }

  function moduleCard(module: VehicleModule, index: number) {
    const { base, position } = splitComponentName(module.name || "");
    const Icon = MODULE_ICONS.find(([pattern]) => pattern.test(`${module.name} ${module.templateId}`))?.[1] || Shield;
    const condition = toNumber(module.condition), max = toNumber(module.maxCondition), percent = module.conditionPercent ?? null;
    return <div className="sp-vehicles-module" key={module.id || `${module.templateId}-${index}`}>
      <span className="sp-vehicles-module-ic"><Icon size={18} aria-hidden="true" /></span>
      <div>
        <div className="sp-flex between"><strong>{base}</strong>{percent !== null && <span className="sp-num sp-small">{Math.round(percent)}%</span>}</div>
        <Meter label={base || "Module"} value={percent ?? 0} tone={percent !== null && percent < 25 ? "bad" : ""} />
        <div className="sp-flex between sp-vehicles-module-foot"><small className="sp-num">{condition === null ? "Durability not reported" : max === null ? `${Math.round(condition).toLocaleString()} durability` : `${Math.round(condition).toLocaleString()} / ${Math.round(max).toLocaleString()}${module.maxInferred ? " Estimated" : ""}`}</small>{position && <small>{position}</small>}</div>
        {Boolean(module.augments?.length) && <small className="sp-vehicles-augments"><CirclePlus size={13} aria-hidden="true" />{module.augments?.map((augment) => augment.name).join(", ")}</small>}
      </div>
    </div>;
  }

  function modules(vehicle: VehicleRow) {
    const list = modulesOf(vehicle), editable = list.filter((module) => module.canEditAugments && module.id);
    if (!list.length) return <Empty icon={Wrench} title="No components fitted." />;
    return <>
      <div className="sp-vehicles-modules">{list.map(moduleCard)}</div>
      {editable.map((module) => <div className="sp-setting sp-vehicles-psu" key={module.id}><div><strong>Power Unit Augment</strong><small>{module.augments?.length ? module.augments.map((augment) => augment.name).join(", ") : "No augment is fitted into the power unit."}</small></div><VehiclePsuAugmentEditor vehicleId={String(vehicle.id)} module={{ ...module, id: module.id! }} onSaved={onPermissionsSaved} /></div>)}
    </>;
  }

  function details(vehicle: VehicleRow) {
    const id = String(vehicle.id);
    const tabs: SegmentItem<DetailTab>[] = ([{ id: "overview", label: "Overview" }, { id: "modules", label: "Modules", count: modulesOf(vehicle).length }, hasContents(vehicle) && { id: "storage", label: "Storage" }, canEditPermissions && { id: "permissions", label: "Permissions" }] as (SegmentItem<DetailTab> | false)[]).filter((item) => item !== false);
    const active = tabs.some((item) => item.id === tab) ? tab : "overview";
    return <>
      {notice}
      <Segments label="Vehicle Details" idPrefix={`vehicles-tab-${id}`} panelId={`vehicles-panel-${id}`} value={active} onChange={setTab} items={tabs} />
      <div className="sp-stack" role="tabpanel" id={`vehicles-panel-${id}`} aria-labelledby={`vehicles-tab-${id}-${active}`}>
        {active === "overview" ? overview(vehicle) : active === "modules" ? modules(vehicle)
          : active === "storage" ? <VehicleStorageOverlay embedded vehicleId={id} vehicleName={labelOf(vehicle)} onClose={() => setTab("overview")} confirmAction={confirmAction} onError={onError} />
          : <VehiclePermissionsTab vehicleId={id} vehicleName={labelOf(vehicle)} onSaved={onPermissionsSaved} confirmAction={confirmAction} deletePending={queuedDeleteVehicleIds.has(id)} />}
      </div>
    </>;
  }

  return <>
    {!opened && notice}
    <div ref={grid} className="sp-grid sp-vehicles-grid">{rows.map((vehicle) => {
      const id = String(vehicle.id), contents = hasContents(vehicle);
      const card = (event: { currentTarget: HTMLElement }) => event.currentTarget.closest<HTMLElement>("[data-vehicle-id]");
      return <article key={id} className={`sp-card flush sp-vehicles-card ${isStored(vehicle) ? "stored" : ""}`} data-vehicle-id={id} {...openable((origin) => show(id, origin), `Open ${labelOf(vehicle)}`)}
        onContextMenu={(event) => { const origin = event.currentTarget; context.open([
          { label: "Open", icon: Car, run: () => show(id, origin) }, { label: "Modules", icon: Wrench, run: () => show(id, origin, "modules") },
          ...(contents ? [{ label: "Storage", icon: Box, run: () => show(id, origin, "storage") }] : []), ...(canEditPermissions ? [{ label: "Permissions", icon: Shield, run: () => show(id, origin, "permissions") }] : [])
        ])(event); }}>
        {live(vehicle, true)}
        <div className="sp-vehicles-foot"><button type="button" className="sp-btn sm block" onClick={(event) => show(id, card(event), contents ? "storage" : "modules")}>{contents ? <Box size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}{contents ? "View Contents" : "View Modules"}</button></div>
      </article>;
    })}</div>
    {context.element}
    {open && opened && <Expand inline origin={open.origin} label={labelOf(opened)} width={900} height={620} className="sp-vehicles-open" onClose={() => setOpen(null)} header={<div className="sp-vehicles-live">{live(opened, false)}</div>}>{details(opened)}</Expand>}
  </>;
}
