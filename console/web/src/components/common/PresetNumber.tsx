import { useState } from "react";

/**
 * A whole number chosen from the usual values. Custom keeps every other value the host accepts.
 * onChange reports each edit; onCommit only a finished one (a list choice, or leaving the custom field).
 */
export function PresetNumber({ label, value, presets, min, max, unit, disabled, errorId, format, onChange, onCommit }: {
  label: string; value: string; presets: number[]; min: number; max: number; unit: string; disabled?: boolean; errorId?: string;
  format: (value: number) => string; onChange: (value: string) => void; onCommit?: (value: string) => void;
}) {
  const [custom, setCustom] = useState(false);
  const shown = custom || value.trim() === "" || !presets.includes(Number(value));
  return <div className="sp-preset">
    <select aria-label={shown ? `${label}, Preset` : label} value={shown ? "custom" : String(Number(value))} disabled={disabled} onChange={(event) => {
      const next = event.target.value;
      setCustom(next === "custom");
      if (next !== "custom") { onChange(next); onCommit?.(next); }
    }}>
      {presets.map((preset) => <option key={preset} value={preset}>{format(preset)}</option>)}<option value="custom">Custom</option>
    </select>
    {shown && <span className="sp-preset-custom"><input type="number" aria-label={label} min={min} max={max} step="1" disabled={disabled} value={value} aria-invalid={Boolean(errorId)} aria-describedby={errorId}
      onChange={(event) => { setCustom(true); onChange(event.target.value); }} onBlur={() => onCommit?.(value)} onKeyDown={(event) => { if (event.key === "Enter" && onCommit) { event.preventDefault(); onCommit(value); } }} /><em>{unit}</em></span>}
  </div>;
}
