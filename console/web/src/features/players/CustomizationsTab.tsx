import { PermissionGate } from "../../lib/consoleAccess";
import { useEffect, useMemo, useState } from "react";
import { playersApi } from "../../api/players";
import { DataTable, useSortableRows } from "../../components/common/DataTable";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { CatalogItemThumb } from "../../components/common/ItemCatalog";
import { friendlyInlineError } from "./playerAdminUtils";

type CustomizationRow = {
  itemId: string;
  name: string;
  groupId: string;
  group: string;
  status: "Available" | "Pending" | "Delivered" | "Processing" | "Unlocked" | "Not Unlocked" | "Unknown";
  readOnly?: boolean;
  collection?: string;
  directUnlock?: boolean;
  image?: string;
  requiredDlc?: string;
  entitlementControlled?: boolean;
};

type CustomizationGroup = { id: string; name: string; count: number; readOnly?: boolean };

// A set request addresses the entire set on the server. Wait for a reload
// after live delivery so a still-processing token cannot be sent twice.
function canGrantSet(rows: CustomizationRow[]) {
  return rows.some(row => row.status === "Available" && !row.readOnly)
    && !rows.some(row => row.status === "Delivered" || row.status === "Processing");
}

type ConfirmAction = (message: string, options?: {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[];
}) => Promise<boolean>;

export function CustomizationsTab({ dbPlayerId, playerName, confirmAction, onActionLog }: {
  dbPlayerId: string;
  playerName: string;
  confirmAction: ConfirmAction;
  onActionLog?: (actionType: string, target: string, amount: string, notes: string) => void;
}) {
  const [rows, setRows] = useState<CustomizationRow[]>([]);
  const [groups, setGroups] = useState<CustomizationGroup[]>([]);
  const [selectedGroup, setSelectedGroup] = useState("");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  // null until the answer says; false means the character has no customization library, so nothing can be shown as Unlocked
  const [libraryAvailable, setLibraryAvailable] = useState<boolean | null>(null);
  const [libraryCount, setLibraryCount] = useState(0);
  // true after a grant changed something: the rows were updated in place, the library count is still the one from the last load
  const [libraryStale, setLibraryStale] = useState(false);

  function resetLibrary() {
    setLibraryAvailable(null);
    setLibraryCount(0);
    setLibraryStale(false);
  }

  async function load() {
    resetLibrary();  // a previous character's library note must not show beside a loading table or an error
    if (!dbPlayerId) {
      setRows([]);
      setGroups([]);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await playersApi.customizations(dbPlayerId);
      setGroups(response.groups || []);
      setLibraryAvailable(typeof response.libraryAvailable === "boolean" ? response.libraryAvailable : null);
      setLibraryCount(Number(response.libraryCount) || 0);
      setRows((response.rows || []).map((row) => ({
        itemId: String(row.itemId || row.id || ""),
        name: String(row.name || row.itemId || row.id || "Customization"),
        groupId: String(row.groupId || ""),
        group: String(row.group || "Customizations"),
        readOnly: Boolean(row.readOnly),
        collection: String(row.collection || ""),
        status: String(row.status || "Available") as CustomizationRow["status"],
        image: String(row.image || ""),
        requiredDlc: String(row.requiredDlc || ""),
        entitlementControlled: Boolean(row.entitlementControlled),
        directUnlock: Boolean(row.directUnlock)
      })).filter((row) => row.itemId && row.groupId));
    } catch (loadError) {
      setRows([]);
      setGroups([]);
      resetLibrary();
      setError(friendlyInlineError(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [dbPlayerId]);

  const grantableRows = rows.filter((row) => !row.readOnly);
  async function grant(selection: { itemId?: string; groupId?: string; label: string }) {
    const selectedRows = grantableRows.filter((row) => selection.itemId ? row.itemId === selection.itemId : selection.groupId === "all" || row.groupId === selection.groupId);
    if (!canGrantSet(selectedRows)) return;
    const pending = selectedRows.filter((row) => row.status === "Pending").length;
    const owned = selectedRows.filter((row) => row.status === "Unlocked").length;
    const direct = selectedRows.filter((row) => row.directUnlock && row.status !== "Unlocked").length;
    const deliverable = Math.max(0, selectedRows.length - pending - owned - direct);
    const requiredDlcs = [...new Set(selectedRows.map((row) => row.requiredDlc).filter(Boolean))];
    const entitlementControlled = selectedRows.some((row) => row.entitlementControlled);
    const dlcWarning = requiredDlcs.length
      ? ` The player must own ${requiredDlcs.join(" and ")}; delivering its token does not grant DLC ownership.`
      : entitlementControlled
        ? " These cosmetics are entitlement-controlled. Delivering their tokens does not grant or verify the required account entitlement."
        : "";
    const summary = [
      `${deliverable} token${deliverable === 1 ? "" : "s"} will be delivered.`,
      direct ? `${direct} event cosmetic${direct === 1 ? "" : "s"} will be unlocked directly. The player must be fully offline.` : "",
      pending ? `${pending} already pending ${pending === 1 ? "token will" : "tokens will"} be skipped.` : "",
      owned ? `${owned} already unlocked will be skipped.` : "",
      dlcWarning.trim()
    ].filter(Boolean).join(" ");
    if (!(await confirmAction(`Grant ${selection.label} to ${playerName}?\n\n${summary}`, {
      title: selection.itemId ? "Grant Customization" : "Grant Customization Set",
      confirmLabel: "Grant",
      details: [
        { label: "Player", value: playerName, tone: "accent" },
        { label: selection.itemId ? "Customization" : "Set", value: selection.label },
        ...(selection.itemId ? [{ label: "Item ID", value: selection.itemId }] : []),
        { label: "Tokens", value: String(deliverable) },
        ...(direct ? [{ label: "Direct Unlocks", value: String(direct) }] : []),
        ...(requiredDlcs.length
          ? [{ label: "Requires", value: requiredDlcs.join(", ") }]
          : entitlementControlled
            ? [{ label: "Requires", value: "Account Entitlement" }]
            : [])
      ]
    }))) return;

    const key = selection.itemId ? `item:${selection.itemId}` : `group:${selection.groupId}`;
    setBusyKey(key);
    setResult({ key: "customizations", tone: "neutral", text: `Granting ${selection.label}`, pending: true });
    try {
      const response = await playersApi.grantCustomizations(dbPlayerId, {
        itemId: selection.itemId,
        groupId: selection.groupId,
        confirmation: "GRANT CUSTOMIZATIONS"
      });
      const statuses = new Map((response.results || []).map((entry) => [String(entry.itemId || ""), String(entry.status || "Available") as CustomizationRow["status"]]));
      setRows((current) => current.map((row) => statuses.has(row.itemId) && row.status !== "Unlocked" ? { ...row, status: statuses.get(row.itemId)! } : row));
      const delivered = response.delivered ?? response.granted;
      if (delivered || response.unlocked || response.requested) setLibraryStale(true);
      const parts: string[] = [];
      if (delivered) parts.push(`${delivered} delivered`);
      if (response.unlocked) parts.push(`${response.unlocked} unlocked`);
      if (response.requested) parts.push(`${response.requested} delivery requested`);
      if (response.skipped) parts.push(`${response.skipped} already pending or unlocked`);
      if (response.failed) parts.push(`${response.failed} failed`);
      if (!parts.length) parts.push("No changes");
      const firstFailure = response.results?.find((entry) => entry.ok === false && entry.error);
      const detail = response.failed
        ? String(firstFailure?.error || "Some requests could not be delivered.")
        : response.unlocked
          ? "Event cosmetics were unlocked for the character. They will be available at the next login."
        : response.requested
          ? "Dune accepted the delivery request, but persistent ownership cannot be verified. The player may need to relog."
          : delivered
            ? entitlementControlled
              ? "Token delivery was verified, but persistent ownership requires the player's account entitlement and cannot be verified by the Console."
              : "Token delivery was verified. Dune will process it for the character."
            : "All selected cosmetics are already pending or unlocked. No duplicates were added.";
      setResult({ key: "customizations", tone: response.failed ? "danger" : "success", text: `${parts.join(" · ")}. ${detail}` });
      onActionLog?.("Grant Customizations", selection.label, String(delivered + (response.requested || 0) + (response.unlocked || 0)), response.failed ? `${response.failed} Failed` : response.unlocked ? `${response.unlocked} Unlocked` : response.requested ? `${response.requested} Delivery Requested` : response.skipped ? `${response.skipped} Already Pending Or Unlocked` : `${delivered} Delivered`);
    } catch (grantError) {
      const message = friendlyInlineError(grantError);
      setResult({ key: "customizations", tone: "danger", text: message });
      onActionLog?.("Grant Customizations", selection.label, "0", `Failed: ${message}`);
    } finally {
      setBusyKey("");
    }
  }

  const filteredRows = useMemo(() => {
    const terms = filter.toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
    return rows.filter((row) => (!selectedGroup || row.groupId === selectedGroup) && terms.every((term) => `${row.name} ${row.itemId} ${row.group} ${row.collection} ${row.status}`.toLowerCase().includes(term)));
  }, [filter, rows, selectedGroup]);
  const sorted = useSortableRows(filteredRows.map((row) => ({
    ...row,
    customizationName: row.name,
    requirement: row.readOnly ? "Unverified" : row.requiredDlc || (row.entitlementControlled ? "Account Entitlement" : "None")
  })));

  return <div className="playerAdmin_content">
    <section className="playerAdmin_box playerAdmin_customizations">
      <div className="playerAdmin_boxHeaderLine playerAdmin_customizationHeader">
        <div>
          <h4>Customizations</h4>
          <p>Grant eligible sets or individual cosmetics. Grant All Sets skips view-only entries.</p>
        </div>
        <PermissionGate action="players:grant"><button disabled={!dbPlayerId || loading || Boolean(busyKey) || !canGrantSet(grantableRows)} onClick={() => void grant({ groupId: "all", label: "all customization sets" })}>Grant All Sets</button></PermissionGate>
      </div>
      <p className="playerAdmin_note">
        <span>Halloween 2026 cosmetics unlock directly while the player is offline. Other grants use tokens. Delivery cannot grant or verify DLC or account entitlements.</span>{" "}
        {libraryAvailable === false && <>{" "}<span>This character has no customization library on record, so no cosmetic can be shown as Unlocked here.</span></>}
        {libraryAvailable && <>{" "}{libraryCount === 1
          ? <span>The character's library holds 1 unlocked customization id.</span>
          : <span>{`The character's library holds ${libraryCount} unlocked customization ids.`}</span>}</>}
        {libraryAvailable && libraryStale && <>{" "}<span>This count is from the last load; use Reload to refresh it.</span></>}
      </p>
      <details className="playerAdmin_customizationHelp">
        <summary>How it works</summary>
        <span>Available: no token is pending and the character's customization library does not hold every unlock the cosmetic gives.</span>
        <span>Pending: a token is already waiting for the character's next login (shown as Pending Login), so it is not delivered again.</span>
        <span>Delivered: a token was sent to a character who is online; the game is still processing it.</span>
        <span>Unlocked: this character's library already holds it; that does not show that the account owns the DLC or entitlement.</span>
      </details>
      <div className="playerAdmin_customizationCards">
        {groups.map((group) => {
          const groupRows = rows.filter((row) => row.groupId === group.id);
          const available = groupRows.filter(row => row.status === "Available").length;
          const pending = groupRows.filter((row) => row.status === "Pending").length;
          const unlocked = groupRows.filter((row) => row.status === "Unlocked").length;
          const requiredDlcs = [...new Set(groupRows.map((row) => row.requiredDlc).filter(Boolean))];
          const requirement = group.readOnly ? "" : requiredDlcs.length ? `Requires ${requiredDlcs.join(", ")}` : groupRows.some((row) => row.entitlementControlled) ? "Entitlement Controlled" : "";
          return <article className={`playerAdmin_customizationCard${selectedGroup === group.id ? " active" : ""}`} key={group.id}>
            <button className="playerAdmin_customizationCardSelect" type="button" aria-pressed={selectedGroup === group.id} onClick={() => setSelectedGroup((current) => current === group.id ? "" : group.id)}>
              <strong>{group.name}</strong>
              <span className="playerAdmin_customizationCounts">
                <span>{group.count} Cosmetics</span>
                {available > 0 && available < group.count && <span>{available} Available</span>}
                {pending > 0 && <span>{pending} Pending</span>}
                {unlocked > 0 && <span>{unlocked} Unlocked</span>}
              </span>
              {requirement && <span>{requirement}</span>}
            </button>
            {group.readOnly ? <span className="playerAdmin_note">View Only</span> :
              <PermissionGate action="players:grant"><button disabled={!dbPlayerId || Boolean(busyKey) || !canGrantSet(groupRows)} onClick={() => void grant({ groupId: group.id, label: group.name })}>{busyKey === `group:${group.id}` ? "Granting..." : "Grant Set"}</button></PermissionGate>}
          </article>;
        })}
      </div>
      <div className="playerAdmin_filterRow playerAdmin_filterActionLine">
        <div className="playerAdmin_filterToolsRow">
          <input className="playerAdmin_filterTextInput" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter by name, item ID, set, or status" aria-label="Filter Customizations" />
          {filter && <button type="button" onClick={() => setFilter("")}>Clear</button>}
          <span className="playerAdmin_note">{filteredRows.length} of {rows.length} Cosmetics</span>
        </div>
        <div className="playerAdmin_filterActionsRight">
          <select value={selectedGroup} onChange={(event) => setSelectedGroup(event.target.value)} aria-label="Customization Set">
            <option value="">All Sets</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
          <button disabled={!dbPlayerId || loading || Boolean(busyKey)} onClick={() => void load()}>{loading ? "Loading..." : "Reload"}</button>
        </div>
      </div>
      <InlineActionResult result={result} resultKey="customizations" />
      {error ? <p className="playerAdmin_note danger">{error}</p> : <DataTable
        rows={sorted.sortedRows}
        columns={["image", "customizationName", "itemId", "group", "requirement", "status"]}
        columnLabels={{ image: "Preview", customizationName: "Customization", itemId: "Item ID", group: "Set", requirement: "Requires" }}
        emptyMessage={loading ? "Loading customizations..." : "No customizations match this filter."}
        sortColumn={sorted.sortColumn}
        sortDirection={sorted.sortDirection}
        onSort={sorted.onSort}
        resizableColumns
        tableClassName="playerAdmin_schematicTable playerAdmin_previewTable playerAdmin_customizationTable"
        rowKey={(item) => String(item.itemId)}
        renderCell={(item, column) => column === "image"
          ? <CatalogItemThumb item={{ id: String(item.itemId), name: String(item.name), image: String(item.image || "") }} small />
          : column === "group" && item.collection ? String(item.collection)
          : column === "itemId" ? <code title={String(item.itemId)}>{String(item.itemId)}</code> : column === "status" ? <span className={item.status === "Unlocked" || item.readOnly ? "badge" : `badge ${item.status === "Available" ? "ok" : "warn"}`}>{item.status === "Pending" ? "Pending Login" : item.status === "Processing" ? "Delivered" : String(item.status)}</span> : String(item[column] || "")}
        actionClassName="playerAdmin_schematicActionCell"
        action={(item) => {
          const row = item as unknown as CustomizationRow;
          if (row.readOnly) return <span className="playerAdmin_note">View Only</span>;
          const disabled = !dbPlayerId || loading || row.status !== "Available" || Boolean(busyKey);
          const label = busyKey === `item:${row.itemId}` ? "Granting..." : row.status === "Available" ? "Grant" : row.status === "Pending" ? "Pending" : row.status === "Unlocked" ? "Unlocked" : "Delivered";
          return <PermissionGate action="players:grant"><button className="playerAdmin_stateActionButton" disabled={disabled} onClick={() => void grant({ itemId: row.itemId, label: row.name })}>{label}</button></PermissionGate>;
        }}
      />}
    </section>
  </div>;
}
