// On/off switch for a single setting. The name comes from a <label htmlFor>
// (inputId) or from any visible element (labelledBy).
export function SettingSwitch({ inputId, labelledBy, checked, onLabel = "On", offLabel = "Off", disabled, onChange }: { inputId?: string; labelledBy?: string; checked: boolean; onLabel?: string; offLabel?: string; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return <button type="button" id={inputId} role="switch" aria-checked={checked} aria-labelledby={labelledBy} disabled={disabled}
    className={`setting-switch ${checked ? "on" : "off"}`} onClick={() => onChange(!checked)}>
    <span className="setting-switch-track" aria-hidden="true"><span className="setting-switch-thumb" /></span>
    <span className="setting-switch-text">{checked ? onLabel : offLabel}</span>
  </button>;
}
