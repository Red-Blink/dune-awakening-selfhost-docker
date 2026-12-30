import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, Droplet, Zap } from "lucide-react";
import { basesApi, type AutoRefillSettingsPatch, type BaseSupply } from "../../api/bases";
import { Meter, RunButton, Setting } from "../../spatial";

/** Below this a base is listed as needing a refill; same limit as the server's filter. */
export const LOW_SUPPLY_PERCENT = 40;
const toneOf = (value: number) => value < 25 ? "bad" as const : "" as const;

/** Hours while they matter, days once there are many. */
export function reserveText(hours: number) {
  return hours < 72 ? { value: String(hours), unit: hours === 1 ? "hour" : "hours", short: `${hours} h` } : { value: String(Math.floor(hours / 24)), unit: "days", short: `${Math.floor(hours / 24)} d` };
}

export function SupplyGauge({ kind, percent, note, queued }: { kind: "power" | "water"; percent: number | null | undefined; note?: string; queued?: boolean }) {
  const Icon = kind === "power" ? Zap : Droplet, label = kind === "power" ? "Power" : "Water";
  return <div className="sp-bases-supply" title={percent == null ? `${label}: nothing to measure` : undefined}>
    <span><span><Icon size={14} aria-hidden="true" /><b className="sp-num">{percent == null ? "—" : `${Math.round(percent)}%`}</b></span><span className="sp-num">{queued ? "Queued" : note}</span></span>
    <Meter label={label} value={percent ?? 0} tone={queued ? "info" : percent == null ? "" : toneOf(percent)} />
  </div>;
}

export type NeedyBase = BaseSupply & { fuelLow: boolean; waterLow: boolean };

/** The bases that run out first, each with its own refill, and one for all of them. */
export function NeedyBasesCard({ needy, known, queued, busyIds, canRefill, onRefill, onShowAll }: {
  needy: NeedyBase[];
  // False while the fill levels could not be read.
  known: boolean;
  queued: boolean;
  busyIds: Set<number>;
  canRefill: (base: NeedyBase) => boolean;
  onRefill: (bases: NeedyBase[]) => Promise<boolean>;
  onShowAll: () => void;
}) {
  if (!needy.length) return <section className="sp-card sp-bases-calm"><span className={known ? "ok" : ""}>{known ? <Check size={30} aria-hidden="true" /> : <Zap size={26} aria-hidden="true" />}</span>
    <div><h2>{known ? "All Bases Are Supplied" : "Supplies Are Not Known"}</h2><p className="muted">{!known ? "The fill levels of the bases could not be read." : queued ? "The queued refills arrive with the next map restart." : "Nothing needs a refill right now."}</p></div></section>;
  const possible = needy.filter(canRefill);
  return <section className="sp-card">
    <div className="sp-card-head"><h2>{needy.length} {needy.length === 1 ? "Base Needs" : "Bases Need"} a Refill</h2>
      <RunButton className="sp-btn primary sm sp-push" busyLabel="Queuing…" doneLabel="Queued" disabled={!possible.length} run={() => onRefill(possible)}><Zap size={15} aria-hidden="true" />Refill {needy.length > 1 ? `All ${possible.length || needy.length}` : "Base"}</RunButton></div>
    <div>{needy.slice(0, 4).map((base) => {
      const reserve = base.hours === null ? null : reserveText(base.hours);
      const reason = [base.fuelLow && `Power ${Math.round(base.power!)}%`, base.waterLow && `Water ${Math.round(base.water!)}%`].filter(Boolean).join(", ");
      return <div className="sp-bases-urgent" key={base.baseId}>
        <div className="sp-num">{reserve ? <><strong>{reserve.value}</strong><small>{reserve.unit} left</small></> : <><strong>{Math.round(base.water ?? 0)}</strong><small>% water</small></>}</div>
        <div><strong data-no-translate>{base.name || `Base ${base.baseId}`}</strong><small>{[base.ownerName, reason].filter(Boolean).join(". ")}</small></div>
        <button type="button" className="sp-btn sm" disabled={!canRefill(base) || busyIds.has(base.baseId)} onClick={() => void onRefill([base])}>Refill</button>
      </div>;
    })}</div>
    {needy.length > 4 && <button type="button" className="sp-btn ghost sm sp-bases-more" onClick={onShowAll}>Show All {needy.length}</button>}
  </section>;
}

export type AutoRefillKind = { supported: boolean; unknown: boolean; enrolled: number; total: number; percent: number; hours: number; saving: boolean };

/** The rules every base with automatic refill follows, and one switch per supply for all bases. */
export function AutoRefillCard({ fuel, water, onToggleAll, onSaved, onError, onOpenSettings, onRetry }: {
  fuel: AutoRefillKind;
  water: AutoRefillKind;
  onToggleAll: (kind: "fuel" | "water", enabled: boolean) => void;
  onSaved: () => void;
  onError: (text: string) => void;
  onOpenSettings: () => void;
  onRetry: () => void;
}) {
  const current = fuel.supported ? fuel.percent : water.percent, hours = fuel.supported ? fuel.hours : water.hours;
  const [below, setBelow] = useState(current);
  const [saving, setSaving] = useState(false);
  const sent = useRef(current);
  useEffect(() => { setBelow(current); sent.current = current; }, [current]);

  async function save(patch: AutoRefillSettingsPatch) {
    setSaving(true);
    onError("");
    try {
      await basesApi.saveAutoRefillSettings(patch);
      onSaved();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
      setBelow(current);
      sent.current = current;
    } finally {
      setSaving(false);
    }
  }
  // Dragging only previews the value; letting go saves it once.
  function commit() {
    if (below === sent.current) return;
    sent.current = below;
    void save({ ...(fuel.supported ? { thresholdPercent: below } : {}), ...(water.supported ? { waterThresholdPercent: below } : {}) });
  }
  const line = (kind: "fuel" | "water", state: AutoRefillKind, title: string, note: string) => state.supported && <Setting id={`bases-auto-${kind}`} title={title}
    note={state.unknown ? "Its state could not be read." : state.enrolled > 0 && state.enrolled < state.total ? `On for ${state.enrolled} of ${state.total} bases.` : note}
    checked={!state.unknown && state.total > 0 && state.enrolled >= state.total} disabled={state.unknown || state.saving || !state.total} onChange={(enabled) => onToggleAll(kind, enabled)} />;
  const differs = fuel.supported && water.supported && fuel.percent !== water.percent && below === current;
  const intervals = [...new Set([1, 3, 6, 12, 24, hours])].sort((a, b) => a - b);
  return <section className="sp-card sp-bases-auto">
    <h2>Automatic Refill</h2>
    {!fuel.supported && !water.supported ? <p className="muted sp-small">This database does not support automatic refills.</p> : <>
      <p className="muted sp-small">Queues a refill before a base runs dry.</p>
      <div>{line("fuel", fuel, "Generators", "Fuel for every base.")}{line("water", water, "Water", "Fills cisterns and tanks.")}</div>
      {(fuel.unknown || water.unknown) && <button type="button" className="sp-btn sm" onClick={onRetry}>Try Again</button>}
      <div className="sp-flex between sp-small"><label htmlFor="bases-refill-below">Refill Below</label><strong className="sp-num">{differs ? `${fuel.percent}%, water ${water.percent}%` : `${below}%`}</strong></div>
      <input type="range" id="bases-refill-below" min={Math.min(5, current)} max={Math.max(95, current)} step={1} value={below} disabled={saving} style={{ "--p": `${(below - Math.min(5, current)) / (Math.max(95, current) - Math.min(5, current)) * 100}%` } as CSSProperties}
        onChange={(event) => setBelow(Number(event.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <details className="sp-more"><summary>More Options</summary><div className="sp-stack-s">
        <label className="sp-field"><span>Check Every</span><select value={String(hours)} disabled={saving} onChange={(event) => void save({ ...(fuel.supported ? { intervalHours: Number(event.target.value) } : {}), ...(water.supported ? { waterIntervalHours: Number(event.target.value) } : {}) })}>
          {intervals.map((value) => <option key={value} value={value}>{value === 1 ? "1 Hour" : `${value} Hours`}</option>)}</select></label>
        <button type="button" className="sp-btn sm" onClick={onOpenSettings}>Windtraps and Single Values</button>
      </div></details>
    </>}
  </section>;
}

/** Deleting a base keeps its own dialog; this only offers it at the end of the overview. */
export function DangerZone({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return <div className="sp-bases-danger"><div><strong>{title}</strong><small>{note}</small></div>{children}</div>;
}
