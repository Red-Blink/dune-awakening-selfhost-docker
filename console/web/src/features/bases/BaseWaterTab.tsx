import { errorText } from "../../lib/display";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { basesApi, type WaterCargoEntry, type WaterCargoOperation, type WaterContainerEntry } from "../../api/bases";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";
import { Meter, Setting } from "../../spatial";

// Auto-refill state/handlers live in BasesPanel (mirrors generator
// Auto-Refill), which passes down whatever this tab needs to render its own
// toggle without owning any of that state itself.
export type BaseWaterAutoRefillProps = {
  supported: boolean;
  unavailable: boolean;
  enabled: boolean;
  saving: boolean;
  stalledAt: string;
  consecutiveQueues: number;
  canToggle: boolean;
  tooltip: string;
  onToggle: (enabled: boolean) => void;
  onRetry: () => void;
};

type BaseWaterTabProps = {
  baseId: string;
  autoRefill: BaseWaterAutoRefillProps;
  // Bumped by BasesPanel after an immediate (non-queued) refill -- water isn't
  // part of the row/list data this tab could otherwise pick up on its own, so
  // this is the only signal telling an already-open tab to refetch.
  refreshToken?: number;
  onCargoChange?: () => void;
  // The Bases page's column beside the generators, with its refill button.
  page?: boolean;
  refill?: ReactNode;
};

const waterVolumeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

function waterVolume(stored: number, capacity: number) {
  return `${waterVolumeFormat.format(stored / 1000)} / ${waterVolumeFormat.format(capacity / 1000)} L`;
}

export function BaseWaterTab({ baseId, autoRefill, refreshToken, onCargoChange, page = false, refill }: BaseWaterTabProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [containers, setContainers] = useState<WaterContainerEntry[]>([]);
  const [unsupportedReason, setUnsupportedReason] = useState("");
  const [waterCargo, setWaterCargo] = useState<WaterCargoEntry[]>([]);
  const [cargoLoadError, setCargoLoadError] = useState("");
  const [cargoResult, setCargoResult] = useState<{ error: boolean; text: string } | null>(null);
  const [savingCargo, setSavingCargo] = useState(false);
  const cargoMutation = useRef(false);

  // Only the newest request may write state. Two get to overlap here:
  // StrictMode double-invokes the effect, and refreshToken re-runs it on a
  // mounted instance after an immediate refill -- so whichever settles last
  // would otherwise win, and a first attempt failing after a second succeeded
  // would replace fresh levels with an error banner. Same requestIdRef pattern
  // BasesPanel and BaseInventoryTab use.
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setLoadError("");
    setUnsupportedReason("");
    try {
      const result = await basesApi.water(baseId);
      if (requestIdRef.current !== requestId) return;
      setUnsupportedReason(result.supported === false
        ? result.reason || "Water storage is unsupported by the detected schema."
        : "");
      setContainers(result.containers || []);
      setWaterCargo(result.waterCargo || []);
      setCargoLoadError(result.waterCargoError || "");
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setLoadError(errorText(error));
    } finally {
      // Left to the newest request too, so an early finisher cannot clear the
      // spinner while the request that will actually fill the tab is open.
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [baseId]);

  useEffect(() => { void load(); }, [load, refreshToken]);

  async function updateCargo(vehicleId: number, operation: WaterCargoOperation) {
    if (cargoMutation.current) return;
    cargoMutation.current = true;
    setSavingCargo(true);
    setCargoResult(null);
    try {
      const { result } = await basesApi.updateWaterCargo(baseId, vehicleId, operation);
      onCargoChange?.();
      await load();
      if (operation.operation === "refill") {
        const text = result.queued ? "Water cargo refill queued until the map stops." : "Water cargo refilled.";
        setCargoResult({ error: false, text });
      }
    } catch (error) {
      setCargoResult({ error: true, text: errorText(error) });
    } finally {
      cargoMutation.current = false;
      setSavingCargo(false);
    }
  }

  if (page) {
    const line = (key: string, name: string, count: number, text: string, percent: number | null) => <div className="sp-bases-gen" key={key}><span>{name}{count > 1 && <small> × {count.toLocaleString()}</small>}</span><span className="muted sp-small sp-num">{text}</span><Meter label={name} value={percent ?? 0} tone={percent !== null && percent < 25 ? "bad" : ""} /></div>;
    return <section>
      <div className="sp-flex between"><h3>Water</h3>{refill}</div>
      {loadError ? <p className="sp-note bad" role="alert">{loadError} <button type="button" className="sp-btn sm" onClick={() => void load()}>Retry</button></p>
        : unsupportedReason ? <p className="muted" role="status">{unsupportedReason}</p>
        : loading && !containers.length ? <p className="muted loading-dots" role="status">Loading Water Storage</p> : <>
        {containers.length ? <div className="sp-bases-gens">{containers.flatMap((container) => [
          container.capacityKnown === false ? line(container.type, container.name, container.count, `${waterVolumeFormat.format(container.stored / 1000)} L (capacity unknown)`, null)
            : line(container.type, container.name, container.count, waterVolume(container.stored, container.capacity), container.percent),
          ...(container.bloodCapacity !== undefined ? [line(`${container.type}-blood`, `${container.name}, Blood`, 1, `${(container.bloodStored ?? 0).toLocaleString()} / ${container.bloodCapacity.toLocaleString()}`, container.bloodPercent ?? 0)] : [])
        ])}</div> : <p className="muted">No water storage at this base.</p>}
        {autoRefill.supported && (autoRefill.unavailable ? <p className="sp-small muted" role="status">Auto-refill state could not be read. <button type="button" className="sp-btn sm" onClick={autoRefill.onRetry}>Retry</button></p>
          : <Setting id={`bases-water-${baseId}`} title="Automatic Refill" note={autoRefill.tooltip} checked={autoRefill.enabled} disabled={autoRefill.saving || !autoRefill.canToggle} onChange={autoRefill.onToggle} />)}
        {autoRefill.stalledAt && <p className="sp-note bad" role="alert">Paused after {autoRefill.consecutiveQueues} refills that did not raise the water. Refill manually to check why, or turn auto-refill off and on to resume.</p>}
        {cargoLoadError && <p className="sp-note bad" role="alert">{cargoLoadError} <button type="button" className="sp-btn sm" onClick={() => void load()}>Retry</button></p>}
        {waterCargo.length > 0 && <section className="sp-bases-cargo" aria-label="Vehicle Water Cargo"><h3>Vehicle Water Cargo</h3>
          {cargoResult && <p className={cargoResult.error ? "sp-note bad" : "muted"} role={cargoResult.error ? "alert" : "status"}>{cargoResult.text}</p>}
          {waterCargo.map((cargo) => <div key={cargo.vehicleId}>{line(String(cargo.vehicleId), cargo.name, 1, waterVolume(cargo.stored, cargo.capacity), cargo.percent)}
            {cargo.canManage && <><Setting id={`bases-cargo-${cargo.vehicleId}`} title="Automatic Refill" note={cargo.stalled ? "Paused. Turn it off and on to resume." : undefined} checked={cargo.autoRefillEnabled} disabled={savingCargo} onChange={(enabled) => void updateCargo(cargo.vehicleId, { operation: "auto-refill", enabled })} />
              {cargo.queued ? <button type="button" className="sp-btn sm" disabled={savingCargo} onClick={() => void updateCargo(cargo.vehicleId, { operation: "cancel" })}>Cancel Queued Refill</button> : <button type="button" className="sp-btn sm" disabled={savingCargo || cargo.stored >= cargo.capacity} onClick={() => void updateCargo(cargo.vehicleId, { operation: "refill" })}>Fill Cargo</button>}</>}
            {cargo.queued && <p className="muted sp-small">Refill queued until the map stops.</p>}</div>)}
        </section>}
      </>}
    </section>;
  }

  if (loading) {
    return <p className="muted loading-dots" role="status">Loading Water Storage</p>;
  }
  if (loadError) {
    return <p className="bases-permissions-error" role="alert">
      {loadError} <button onClick={() => void load()}>Retry</button>
    </p>;
  }
  // A settled answer, not a failure: this database cannot back the tab, so it
  // gets a plain statement and no Retry -- the request would fail identically
  // every time. Genuine failures still land in the branch above, where Retry
  // means something. The auto-refill toggle is suppressed with it, since it
  // acts on the same devices this schema cannot describe.
  if (unsupportedReason) {
    return <p className="muted" role="status">{unsupportedReason}</p>;
  }

  return (
    <div className="bases-water" onClick={(event) => event.stopPropagation()}>
      <div className="bases-tab-body">
        {autoRefill.supported && <div className="bases-auto-refill">
          {autoRefill.unavailable
            ? <p className="bases-auto-refill-unknown" role="status">
                Auto-refill state could not be read. <button onClick={autoRefill.onRetry}>Retry</button>
              </p>
            : <div className="memory-feature-toggle">
                <InfoTooltip id={`auto-refill-water-help-${baseId}`} label="About Auto-Refill" portal>{autoRefill.tooltip}</InfoTooltip>
                <label className={`switch-checkbox bases-auto-refill-toggle ${autoRefill.enabled ? "enabled" : "disabled"}`}>
                  <input
                    type="checkbox"
                    checked={autoRefill.enabled}
                    disabled={autoRefill.saving || !autoRefill.canToggle}
                    onChange={(event) => autoRefill.onToggle(event.target.checked)}
                  />
                  <span className="switch-label">Auto-Refill</span>
                  <strong className="switch-state">{autoRefill.saving ? "Saving" : autoRefill.enabled ? "ON" : "OFF"}</strong>
                </label>
              </div>}
          {autoRefill.stalledAt && <p className="bases-auto-refill-stalled" role="alert">
            Paused after {autoRefill.consecutiveQueues} refills that did not raise the water. Refill manually to check why, or turn auto-refill off and on to resume.
          </p>}
        </div>}

        {!containers.length && <p className="muted">No water storage at this base.</p>}

        <div className="bases-card-grid bases-water-cards">
          {containers.map((container) => (
            <div className="bases-card" key={container.type}>
              <div className="bases-card-title">{container.name}</div>
              <dl className="bases-card-stats">
                <dt>Containers</dt>
                <dd>{container.count.toLocaleString()}</dd>
                <dt>Water Volume</dt>
                {container.capacityKnown === false
                  ? <dd>{`${waterVolumeFormat.format(container.stored / 1000)} L`} (capacity unknown)</dd>
                  : <>
                    <dd>{waterVolume(container.stored, container.capacity)}</dd>
                    <dt>Water Fill</dt>
                    <dd>
                      <div className="progress-row">
                        <div className="progress-track"><div className="progress-fill progress-fill-water" style={{ width: `${container.percent}%` }} /></div>
                        <span>{container.percent}%</span>
                      </div>
                    </dd>
                  </>}
                {container.bloodCapacity !== undefined && <>
                  <dt>Blood Volume</dt>
                  <dd>{(container.bloodStored ?? 0).toLocaleString()} / {container.bloodCapacity.toLocaleString()}</dd>
                  <dt>Blood Fill</dt>
                  <dd>
                    <div className="progress-row">
                      <div className="progress-track"><div className="progress-fill progress-fill-blood" style={{ width: `${container.bloodPercent ?? 0}%` }} /></div>
                      <span>{container.bloodPercent ?? 0}%</span>
                    </div>
                  </dd>
                </>}
              </dl>
            </div>
          ))}
        </div>
        {cargoLoadError && <p className="bases-permissions-error" role="alert">
          {cargoLoadError} <button onClick={() => void load()}>Retry</button>
        </p>}
        {waterCargo.length > 0 && <section aria-label="Vehicle Water Cargo">
          <h4>Vehicle Water Cargo</h4>
          {cargoResult && <p className={cargoResult.error ? "bases-permissions-error" : "muted"} role={cargoResult.error ? "alert" : "status"}>{cargoResult.text}</p>}
          <div className="bases-card-grid bases-water-cards">
            {waterCargo.map((cargo) => (
              <div className="bases-card" key={cargo.vehicleId}>
                <div className="bases-card-title">{cargo.name}</div>
                <dl className="bases-card-stats">
                  <dt>Water Volume</dt>
                  <dd>{waterVolume(cargo.stored, cargo.capacity)}</dd>
                  <dt>Water Fill</dt>
                  <dd>
                    <div className="progress-row">
                      <div className="progress-track"><div className="progress-fill progress-fill-water" style={{ width: `${cargo.percent}%` }} /></div>
                      <span>{cargo.percent}%</span>
                    </div>
                  </dd>
                </dl>
                {cargo.canManage && <div className="bases-auto-refill">
                  <label className={`switch-checkbox bases-auto-refill-toggle ${cargo.autoRefillEnabled ? "enabled" : "disabled"}`}>
                    <input
                      type="checkbox"
                      checked={cargo.autoRefillEnabled}
                      disabled={savingCargo}
                      onChange={(event) => void updateCargo(cargo.vehicleId, { operation: "auto-refill", enabled: event.target.checked })}
                    />
                    <span className="switch-label">Auto-Refill Cargo</span>
                  </label>
                  {cargo.queued
                    ? <button disabled={savingCargo} onClick={() => void updateCargo(cargo.vehicleId, { operation: "cancel" })}>Cancel Queued Refill</button>
                    : <button disabled={savingCargo || cargo.stored >= cargo.capacity} onClick={() => void updateCargo(cargo.vehicleId, { operation: "refill" })}>Fill Cargo</button>}
                </div>}
                {cargo.queued && <p className="muted">Refill queued until the map stops.</p>}
                {cargo.stalled && <p className="bases-auto-refill-stalled" role="alert">Auto-refill paused. Turn it off and on to resume.</p>}
              </div>
            ))}
          </div>
        </section>}
      </div>
    </div>
  );
}
