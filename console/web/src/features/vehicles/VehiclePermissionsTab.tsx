import { errorText } from "../../lib/display";
import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  vehiclesApi,
  type VehiclePermissionCandidate,
  type VehiclePermissionRank
} from "../../api/vehicles";
import { ASSOCIATE_RANK, OWNER_RANK, RosterEditor, type DraftEntry, type SystemCustodian, demoteOtherOwners, sameRoster, toDraft } from "../permissions/rosterEditor";

const VEHICLE_DELETE_PENDING_MESSAGE = "This vehicle has a pending delete queued and cannot be modified. Cancel the delete first.";

type VehiclePermissionsTabProps = {
  vehicleId: string;
  vehicleName: string;
  onSaved: () => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  // Defaults off: v1 scoped to the global Vehicles panel, so a mount point
  // that never passes it (PlayerVehiclesTab) behaves exactly as before.
  deletePending?: boolean;
};

export function VehiclePermissionsTab({ vehicleId, vehicleName, onSaved, confirmAction, deletePending = false }: VehiclePermissionsTabProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saved, setSaved] = useState<DraftEntry[]>([]);
  const [draft, setDraft] = useState<DraftEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<"" | "ok" | "fail">("");
  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidates, setCandidates] = useState<VehiclePermissionCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [systemCustodian, setSystemCustodian] = useState<SystemCustodian>({ available: false });
  // The server's explanation when the vehicle has no permission_actor row,
  // empty otherwise. A string rather than a boolean so the banner and every
  // disabled control's tooltip read back the same sentence the API chose.
  const [unclaimed, setUnclaimed] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const result = await vehiclesApi.permissions(vehicleId);
      const entries = toDraft(result.entries || []);
      setSaved(entries);
      setDraft(entries);
      // Only an explicit false locks the tab down. An API that predates the
      // flag omits it, and reading that as unclaimed would disable editing on
      // every vehicle it serves.
      setUnclaimed(result.claimed === false
        ? result.unclaimedReason || "This vehicle is not claimed, so its permissions cannot be edited."
        : "");
      setSystemCustodian(result.systemCustodian || { available: false, reason: "System custodian detection is unavailable." });
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  }, [vehicleId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!status || statusKind !== "ok") return undefined;
    // Keep this aligned with .inline-task-result.result-ok's 10.4s animation.
    // CSS opacity does not release layout space, so retire successful results
    // from React state when their visual lifetime ends. The animation handler
    // below normally wins; this timer also covers reduced-motion/missed events.
    const retire = window.setTimeout(() => {
      setStatus("");
      setStatusKind("");
    }, 10_400);
    return () => window.clearTimeout(retire);
  }, [status, statusKind]);

  const dirty = !sameRoster(saved, draft);
  const owner = draft.find((entry) => entry.rank === OWNER_RANK);

  // Promoting to Owner demotes whoever currently holds it, in the same local
  // edit. The server enforces the one-owner rule too, but doing it here means
  // the invariant can never be broken on screen -- there is no intermediate
  // state showing two Owners for the user to try to save. If the incumbent is
  // the system custodian, it is removed rather than demoted -- see
  // demoteOtherOwners.
  function changeRank(playerId: string, nextRank: VehiclePermissionRank) {
    setDraft((current) => {
      const promoted = current.map((entry) => entry.playerId === playerId ? { ...entry, rank: nextRank } : entry);
      return nextRank === OWNER_RANK
        ? demoteOtherOwners(promoted, playerId, systemCustodian.available ? systemCustodian.playerId : undefined)
        : promoted;
    });
  }

  function removeEntry(playerId: string) {
    setDraft((current) => current.filter((entry) => entry.playerId !== playerId));
  }

  function addCandidate(candidate: VehiclePermissionCandidate) {
    setDraft((current) => {
      if (current.some((entry) => entry.playerId === candidate.playerId)) return current;
      const next = [...current, { playerId: candidate.playerId, name: candidate.name, rank: ASSOCIATE_RANK, canonical: true, label: "" }];
      return next;
    });
    // Adding completes the search interaction. Reset it instead of leaving a
    // stale query and result list sitting beneath the newly-added roster row.
    setCandidateQuery("");
    setCandidates([]);
    setSearched(false);
  }

  // Explicit submit rather than search-as-you-type: this queries the server, and
  // a debounced field would fire a request per keystroke.
  async function submitCandidateSearch() {
    setSearching(true);
    try {
      const result = await vehiclesApi.permissionCandidates(candidateQuery);
      setCandidates(result.rows || []);
      setSearched(true);
    } catch (error) {
      setStatus(errorText(error));
      setStatusKind("fail");
    } finally {
      setSearching(false);
    }
  }

  async function save() {
    if (!owner) return;
    setSaving(true);
    setStatus("");
    setStatusKind("");
    try {
      const response = await vehiclesApi.setPermissions(vehicleId, draft.map((entry) => ({ playerId: entry.playerId, rank: entry.rank })));
      setSaved(draft);
      setStatus(response.result?.message || "Permissions were updated.");
      setStatusKind("ok");
      onSaved();
    } catch (error) {
      setStatus(errorText(error));
      setStatusKind("fail");
    } finally {
      setSaving(false);
    }
  }

  async function transferToSystemCustodian() {
    if ((!systemCustodian.available && !systemCustodian.canCreate) || !systemCustodian.playerId) return;
    const custodianName = systemCustodian.name || "System";
    const confirmed = await confirmAction(
      `Transfer this vehicle to the reserved ${custodianName} identity? Existing access entries will be preserved and the current Owner will become a Co-Owner.`,
      {
        title: `Transfer to ${custodianName} Custodian`,
        confirmLabel: "Transfer Ownership",
        warning: "This is an administrative parking owner. Verify the vehicle can still be entered and driven in-game after the transfer before using it broadly.",
        details: [
          { label: "Vehicle", value: vehicleName },
          { label: "New Owner", value: `${custodianName} (System Custodian)`, tone: "accent" }
        ]
      }
    );
    if (!confirmed) return;
    setSaving(true);
    setStatus("");
    setStatusKind("");
    try {
      const response = await vehiclesApi.transferToSystemCustodian(vehicleId);
      setStatus(response.result?.message || `Ownership was transferred to the ${custodianName} system custodian.`);
      setStatusKind("ok");
      await load();
      onSaved();
    } catch (error) {
      setStatus(errorText(error));
      setStatusKind("fail");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <p className="muted loading-dots" role="status">Loading Permissions</p>;
  }
  if (loadError) {
    return <p className="sp-note bad" role="alert">
      {loadError} <button className="sp-btn sm" onClick={() => void load()}>Retry</button>
    </p>;
  }

  // Unclaimed and delete-pending are two distinct reasons the roster can be
  // locked, merged into the one message every disabled control explains.
  const locked = unclaimed || (deletePending ? VEHICLE_DELETE_PENDING_MESSAGE : "");

  return <RosterEditor
    subject="vehicle"
    draft={draft}
    dirty={dirty}
    saving={saving}
    locked={locked}
    saveTitle={`Save permissions for ${vehicleName}`}
    status={status && <p
      className={`inline-task-result${statusKind ? ` result-${statusKind}` : ""}`}
      role={statusKind === "fail" ? "alert" : "status"}
      onAnimationEnd={() => {
        if (statusKind !== "ok") return;
        setStatus("");
        setStatusKind("");
      }}
    ><strong>{status}</strong></p>}
    systemCustodian={systemCustodian}
    query={candidateQuery}
    searching={searching}
    searched={searched}
    candidates={candidates}
    onQuery={(value) => { setCandidateQuery(value); if (!value) { setCandidates([]); setSearched(false); } }}
    onSearch={() => void submitCandidateSearch()}
    onAdd={addCandidate}
    onRank={changeRank}
    onRemove={removeEntry}
    onRevert={() => setDraft(saved)}
    onSave={() => void save()}
    onTransfer={() => void transferToSystemCustodian()}
  />;
}
