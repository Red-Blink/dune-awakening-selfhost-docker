import { Undo2 } from "lucide-react";
import { FloatingBar, MenuButton } from "../../spatial";

export type PendingChange = { label: string; revert: () => void };

/** Floats above the page, and above an opened row, while something is unsaved. */
export function SaveBar({ changes, note, status, saving = false, blocked = false, saveLabel = "Save Changes", onDiscard, onSave }: {
  changes: PendingChange[]; note?: React.ReactNode; status?: React.ReactNode; saving?: boolean; blocked?: boolean; saveLabel?: string; onDiscard: () => void; onSave: () => void;
}) {
  const dirty = changes.length > 0;
  if (!dirty && !saving && !status) return null;
  return <FloatingBar><div className="sp-set-bar" role="region" aria-label="Unsaved Changes">
    {dirty && <><span className="sp-dot attention" aria-hidden="true" />
      <MenuButton className="ghost" label="Unsaved Changes" icon={undefined} text={changes.length === 1 ? "1 Unsaved Change" : `${changes.length} Unsaved Changes`} disabled={saving}
        items={[{ heading: "Click a Change to Undo It" }, ...changes.map(({ label, revert }) => ({ label, icon: Undo2, run: revert }))]} /></>}
    <span className="sp-set-bar-note">{status || note || (changes.length === 1 ? changes[0].label : "")}</span>
    {dirty && <button type="button" className="sp-btn ghost" disabled={saving} onClick={onDiscard}>Discard</button>}
    {(dirty || saving) && <button type="button" className="sp-btn primary" disabled={saving || blocked} onClick={onSave}>{saving && <span className="sp-spinner" aria-hidden="true" />}{saving ? "Saving..." : saveLabel}</button>}
  </div></FloatingBar>;
}
