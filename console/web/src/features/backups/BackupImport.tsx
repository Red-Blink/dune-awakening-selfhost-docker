import { FileUp } from "lucide-react";
import { RunButton } from "../../spatial";

export type ImportFiles = { backup: File | null; metadata: File | null; system: File | null };
export const NO_FILES: ImportFiles = { backup: null, metadata: null, system: null };

/** Sorts the chosen files by what they are: a database backup is a pair, a system backup a single archive. */
export function sortImportFiles(files: Iterable<File>, current: ImportFiles = NO_FILES): ImportFiles {
  const next = { ...current };
  for (const file of files) {
    if (/\.ya?ml$/i.test(file.name)) Object.assign(next, { metadata: file, system: null });
    else if (/\.backup$/i.test(file.name)) Object.assign(next, { backup: file, system: null });
    // Anything else goes to the system import, where the server checks what it is.
    else Object.assign(next, { system: file, backup: null, metadata: null });
  }
  return next;
}
export const importReady = (files: ImportFiles) => Boolean(files.system || (files.backup && files.metadata));

export function ImportDrop({ files, disabled, progress, onFiles }: { files: ImportFiles; disabled: boolean; progress: number; onFiles: (files: ImportFiles) => void }) {
  const chosen = [files.system, files.backup, files.metadata].filter((file) => file !== null);
  return <>
    <p className="muted">Add files from this computer to the list. They are stored, not applied. Nothing is restored yet.</p>
    <label className="sp-backups-drop"><FileUp size={28} aria-hidden="true" /><strong data-no-translate={chosen.length ? "" : undefined}>{chosen.length ? chosen.map((file) => file.name).join(", ") : "Choose Files or Drop Them Here"}</strong>
      <small>.backup with its .yaml, or .tar and .tar.gz.enc</small>
      <input type="file" multiple aria-label="Backup Files" accept=".backup,.yaml,.yml,.tar,.enc,application/x-tar,application/octet-stream" disabled={disabled} onChange={(event) => { onFiles(sortImportFiles(event.target.files || [], files)); event.target.value = ""; }} /></label>
    {files.backup && !files.metadata && <p className="sp-note">Also choose the matching .backup.yaml file.</p>}
    {files.metadata && !files.backup && <p className="sp-note">Also choose the .backup file that belongs to it.</p>}
    {progress >= 0 && <div className="sp-meter" role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><i style={{ width: `${progress}%` }} /></div>}
  </>;
}

export function ImportButton({ files, disabled, onImport }: { files: ImportFiles; disabled: boolean; onImport: () => Promise<boolean> }) {
  return <RunButton className="sp-btn primary" busyLabel="Importing…" doneLabel="Imported" disabled={disabled || !importReady(files)} run={onImport}>Import</RunButton>;
}
