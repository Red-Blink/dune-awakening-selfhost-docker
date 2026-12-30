import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Layers, RotateCcw, Save, X } from "lucide-react";
import { liveMapApi, type LiveMapConfig } from "../../api/liveMap";
import { dismissModal, modalFocus } from "../../components/common/accessibility";
import { friendlyMarkerType, IndeterminateCheckbox, LEGEND_LAYOUT, spaceWords, subtypeGroups, WRECK_MAPS } from "./liveMapLayers";
import {
  builtInPreset, GLOBAL_SCOPE, layerCatalog, savePresets, toggleLayers, toggleTypes, visibleSubtypes,
  type LayerCatalog, type LayerFlags, type LayerPreset, type LayerPresets, type PresetEdits
} from "./liveMapLayerDefaults";

type Props = {
  activeKey: string;
  maps: Record<string, LiveMapConfig>;
  catalogs: Record<string, LayerCatalog>;
  view: LayerPreset;
  presets: LayerPresets;
  onSave: (next: LayerPresets, edits: PresetEdits) => void;
  onClose: () => void;
};

const scopes = [
  { key: GLOBAL_SCOPE, label: "All Maps" },
  { key: "HaggaBasin", label: "Hagga Basin" },
  { key: "DeepDesert", label: "Deep Desert" },
  { key: "PolarCap", label: "Polar Sink" }
];

function sharedCatalog(catalogs: Record<string, LayerCatalog>, preset: LayerPreset): LayerCatalog {
  const names: LayerCatalog["names"] = {};
  const labels: LayerCatalog["labels"] = {};
  for (const [key, values] of Object.entries(preset.subtypes)) names[key] = Object.keys(values);
  for (const catalog of Object.values(catalogs)) {
    for (const [key, types] of Object.entries(catalog.names)) names[key] = [...new Set([...(names[key] || []), ...types])].sort();
    for (const [key, values] of Object.entries(catalog.labels)) labels[key] = { ...labels[key], ...values };
  }
  return { names, labels, capabilities: {} };
}

export function LayerPresetDialog({ activeKey, maps, catalogs, view, presets, onSave, onClose }: Props) {
  const [scope, setScope] = useState(activeKey);
  const [edits, setEdits] = useState<PresetEdits>({});
  const [failed, setFailed] = useState(false);
  const [extra, setExtra] = useState<Record<string, LayerCatalog>>({});
  const [unavailable, setUnavailable] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const global = edits[GLOBAL_SCOPE] ?? presets[GLOBAL_SCOPE];
  const shared = scope === GLOBAL_SCOPE;
  const custom = scope in edits ? edits[scope] : presets[scope];
  const draft = custom ?? global;
  const catalog = shared ? sharedCatalog({ ...extra, ...catalogs }, draft) : catalogs[scope] ?? extra[scope];
  const choices = visibleSubtypes(draft, catalog?.names || {});
  const dirty = Object.keys(edits).length > 0;
  const map = maps[scope];
  const fetchTypes = !shared && !catalog && scope !== activeKey && Boolean(map);
  const partition = String(map?.defaultPartitionId || "");

  // Only fetch an unvisited map on demand. Do not change the live partition,
  // auto-refresh timers, or the displayed map to edit another preset.
  useEffect(() => {
    if (!fetchTypes) return;
    let cancelled = false;
    setUnavailable("");
    liveMapApi.markers(scope, partition, true).then(result => {
      if (cancelled) return;
      const discovered = layerCatalog(result);
      setExtra(previous => ({ ...previous, [scope]: discovered }));
    }).catch(() => { if (!cancelled) setUnavailable(scope); });
    return () => { cancelled = true; };
  }, [fetchTypes, scope, partition]);

  function edit(value: LayerPreset | null) {
    setEdits(current => ({ ...current, [scope]: value }));
  }
  function save(changes: PresetEdits) {
    const next = savePresets(changes);
    if (next) onSave(next, changes);
    else setFailed(true);
  }

  return createPortal(<div className="modal-overlay layer-presets" role="dialog" aria-modal="true" aria-label="Layer Presets"
    ref={modalFocus} onKeyDown={event => dismissModal(event, onClose)} onClick={onClose}>
    <div className="confirm-modal layer-presets-panel" onClick={event => event.stopPropagation()}>
      <div className="confirm-modal-title">
        <h3><Layers size={20} aria-hidden="true" />Layer Presets</h3>
        <button type="button" className="exchange-config-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="layer-presets-scopes" role="group" aria-label="Preset scope">
        {scopes.map(({ key, label }) => <button type="button" key={key} aria-pressed={scope === key}
          className={scope === key ? "active" : ""} onClick={() => {
            setScope(key);
            if (body.current) body.current.scrollTop = 0;
          }}>{label}{key in edits && <span className="layer-preset-edited" aria-label="Unsaved changes" />}</button>)}
      </div>
      <div className="layer-presets-body" ref={body} role="region" aria-label="Layers" tabIndex={0}>
        <div className="layer-presets-summary">
          {(shared || !custom) && <span>{shared ? "Applies to maps without a custom preset." : "Using global defaults"}</span>}
          {!shared && custom && <button type="button" onClick={() => edit(null)}>Use Global Defaults</button>}
          {scope === activeKey && <button type="button" disabled={dirty} onClick={() => save({ [scope]: view })}>
            <Save size={16} aria-hidden="true" />Save Current View as Default
          </button>}
        </div>
        {!shared && !catalog && <p role="status">{unavailable === scope || !map
          ? "Map details unavailable. You can still set layer categories." : <span className="loading-dots">Loading Layer Details</span>}</p>}
        <div className="layer-presets-list" key={scope}>
          {LEGEND_LAYOUT.map(item => {
            if ("header" in item) return <h4 key={item.header}>{item.header}</h4>;
            const key = item.key;
            if (!shared && ((key === "shipwreck_active" && !WRECK_MAPS.has(scope)) || catalog?.capabilities[key] === false)) return null;
            const values = key === "player" ? { online: draft.filters.player_online, offline: draft.filters.player_offline } : choices[key] || {};
            return <PresetLayer key={key} category={key} active={draft.filters[key]} values={values} labels={catalog?.labels[key]}
              onToggle={selected => edit(toggleLayers(draft, [key], selected))}
              onTypes={(types, selected) => edit(toggleTypes(draft, key, values, types, selected))} />;
          })}
        </div>
      </div>
      <div className="layer-presets-footer">
        {failed && <p role="alert">Couldn’t save presets. Allow browser storage and try again.</p>}
        <button type="button" onClick={() => edit(builtInPreset())}><RotateCcw size={16} aria-hidden="true" />Reset to Defaults</button>
        <button type="button" className="active" disabled={!dirty} onClick={() => save(edits)}>Save Changes</button>
      </div>
    </div>
  </div>, document.body);
}

function PresetLayer({ category, active, values, labels, onToggle, onTypes }: {
  category: string;
  active: boolean;
  values: LayerFlags;
  labels?: Record<string, string>;
  onToggle: (selected: boolean) => void;
  onTypes: (types: string[], selected: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const name = friendlyMarkerType(category);
  const types = Object.keys(values);
  const count = types.filter(type => values[type]).length;
  const checked = types.length ? count === types.length : active;
  const { groupNames, ungrouped, subtypesByGroup } = subtypeGroups(category, types);
  function option({ subtype, label }: { subtype: string; label: string }) {
    const text = category === "player" ? (subtype === "online" ? "Online" : "Offline") : spaceWords(labels?.[subtype] || label);
    return <label key={subtype}>{text}
      <input type="checkbox" checked={values[subtype]} onChange={() => onTypes([subtype], !values[subtype])} />
    </label>;
  }
  if (!types.length) return <label className="layer-preset-row">{name}
    <input type="checkbox" checked={active} onChange={() => onToggle(!active)} />
  </label>;
  return <div>
    <div className="layer-preset-row">
      <button type="button" aria-expanded={expanded} aria-label={name} onClick={() => setExpanded(!expanded)}>
        {name}<small>{count} / {types.length}</small><ChevronDown size={16} aria-hidden="true" />
      </button>
      <label><IndeterminateCheckbox label={name} checked={checked} indeterminate={!checked && count > 0} onChange={() => onToggle(!checked)} /></label>
    </div>
    {expanded && <div className="layer-preset-options">
      {ungrouped.map(option)}
      {groupNames.map(group => {
        const items = subtypesByGroup.get(group)!;
        const members = items.map(item => item.subtype);
        const selected = members.filter(type => values[type]).length;
        const all = selected === members.length;
        return <div key={group}>
          <label className="layer-preset-group">{group}
            <IndeterminateCheckbox checked={all} indeterminate={!all && selected > 0} onChange={() => onTypes(members, !all)} />
          </label>
          {items.map(option)}
        </div>;
      })}
    </div>}
  </div>;
}
