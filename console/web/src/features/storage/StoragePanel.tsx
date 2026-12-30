import { RefreshCw } from "lucide-react";
import { Actions, PageHead } from "../../spatial";
import { useEffect, useRef, useState } from "react";
import { worldDataApi } from "../../api/worldData";
import { DataTable } from "../../components/common/DataTable";
import { NamedInput } from "../../components/common/accessibility";
type StoragePanelProps = {
  onError: (text: string) => void;
  confirmAction: (message: string) => Promise<boolean>;
  formatMutationResult: (result: unknown) => string;
};

export function StoragePanel({ onError, confirmAction, formatMutationResult }: StoragePanelProps) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [itemName, setItemName] = useState("");
  // Issue #435 review: what the form holds and which container is open right now, so a request that finishes late does not overwrite newer input.
  const itemNameRef = useRef("");
  const openIdRef = useRef("");
  const [canGiveItem, setCanGiveItem] = useState(false);
  const [storageResult, setStorageResult] = useState("Give Item to Storage runs only when the backend verifies the storage schema.");

  async function load() {
    onError("");
    try {
      const result = await worldDataApi.storage();
      setRows(result.rows || []);
      setCanGiveItem(Boolean(result.capabilities?.storageGiveItem));
      if (!result.capabilities?.storageGiveItem) setStorageResult("Storage give-item is unsupported until this database exposes compatible dune.inventories and dune.items insert columns.");
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function open(row: Record<string, unknown>) {
    const id = String(row.id);
    openIdRef.current = id;
    setSelected(row);
    changeItemName("");
    const loaded = (await worldDataApi.storageItems(id)).rows || [];
    if (openIdRef.current === id) setItems(loaded);
  }

  function changeItemName(value: string) {
    itemNameRef.current = value;
    setItemName(value);
  }

  async function giveStorageItem() {
    if (!selected) return;
    onError("");
    const containerId = String(selected.id);
    const sentName = itemName;
    try {
      if (!(await confirmAction(`Give 1 x ${sentName} to storage ${containerId}?`))) return;
      const response = await worldDataApi.storageGiveItem(containerId, { itemName: sentName, quantity: 1, confirmation: "GIVE ITEM TO STORAGE" });
      setStorageResult(formatMutationResult(response));
      // Issue #435: after a give the form starts over; a refused give (nothing written) keeps the name so it can be retried.
      const outcome = response.result as { skippedNotAccepted?: unknown[]; given?: unknown } | undefined;
      if (response.supported !== false && !outcome?.skippedNotAccepted?.length && outcome?.given !== 0 && openIdRef.current === containerId && itemNameRef.current === sentName) changeItemName("");
      const refreshed = (await worldDataApi.storageItems(containerId)).rows || [];
      if (openIdRef.current === containerId) setItems(refreshed);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setStorageResult(text);
      onError(text);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return <><PageHead title="Storage"><Actions primary={<button type="button" className="sp-btn" onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> Refresh Storage</button>} /></PageHead><section className="sp-card"><p className="danger-note">{storageResult}</p><DataTable tableClassName="storage-table" rows={rows} onRowClick={open} />{selected && <section className="drawer"><h3>Storage {String(selected.id)}</h3><div className="action-row"><a className="button-link" href={worldDataApi.storageExportUrl(String(selected.id))}>Export JSON</a><NamedInput value={itemName} onChange={(event) => changeItemName(event.target.value)} placeholder="Item name" /><button disabled={!canGiveItem} onClick={() => void giveStorageItem()}>Give Item to Storage</button></div><DataTable tableClassName="storage-table" rows={items} /></section>}</section></>;
}
