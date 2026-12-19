import { useMemo, useState } from "react";
import { vehiclesApi, type VehicleModule } from "../../api/vehicles";
import { AugmentDropdown } from "../../components/common/AugmentDropdown";
import { augmentLimitForItem, vehiclePsuAugmentOptions } from "../../lib/augmentEligibility";
import { useFormSubmission } from "../../lib/formSubmission";
import { friendlyInlineError } from "../players/playerAdminUtils";

export function VehiclePsuAugmentEditor({ vehicleId, module, onSaved }: {
  vehicleId: string;
  module: VehicleModule & { id: string };
  onSaved?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [augments, setAugments] = useState<string[]>([]);
  const [baseline, setBaseline] = useState<string[]>([]);
  const [grade, setGrade] = useState(1);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const { pending, run } = useFormSubmission();
  const options = useMemo(() => {
    const available = vehiclePsuAugmentOptions(module, grade);
    const ids = new Set(available.map((option) => option.id));
    return [...available, ...(module.augments || []).filter((augment) => !ids.has(augment.id))];
  }, [module, grade]);

  function edit() {
    const saved = module.augments?.map((augment) => augment.id) || [];
    setAugments(saved);
    setBaseline(saved);
    setGrade(1);
    setError("");
    setResult("");
    setOpen(true);
  }

  function save() {
    return run(async () => {
      setError("");
      try {
        const { result } = await vehiclesApi.updatePsuAugments(vehicleId, module.id, augments, baseline, grade);
        setOpen(false);
        setResult(result.restartFailures?.length
          ? `Augments saved. Map restart failed: ${result.restartFailures.join(", ")}`
          : result.changed ? "Vehicle augments saved." : "Vehicle augments are already up to date.");
        onSaved?.();
      } catch (error) {
        setError(friendlyInlineError(error));
      }
    });
  }

  return <div className="vehicles-component-meta" onClick={(event) => event.stopPropagation()}>
    {open ? <>
      <p className="muted">The owner must be offline. Saving creates a backup and restarts the vehicle’s map if it is running, disconnecting everyone on that map.</p>
      <fieldset disabled={pending}>
        <AugmentDropdown options={options} value={augments} onChange={setAugments} maxSelected={augmentLimitForItem(module)} />
        <label>Grade for New Augments
          <select value={grade} onChange={(event) => setGrade(Number(event.target.value))}>
            {[1, 2, 3, 4, 5].map((rank) => <option key={rank} value={rank}>{rank}</option>)}
          </select>
        </label>
        <div className="action-line">
          <button type="button" onClick={() => void save()}>{pending ? "Saving Augments…" : "Save Augments"}</button>
          <button type="button" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </fieldset>
      {error && <p className="danger-note" role="alert">{error}</p>}
    </> : <>
      <button type="button" onClick={edit}>Edit Augments</button>
      {result && <p role="status">{result}</p>}
    </>}
  </div>;
}
