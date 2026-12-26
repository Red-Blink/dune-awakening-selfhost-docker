import { useEffect, useState } from "react";
import { liveMapApi, type LiveMapMarker } from "../../api/liveMap";

type Snapshot = Awaited<ReturnType<typeof liveMapApi.shipwrecks>> & { partitionId: string };
const empty: LiveMapMarker[] = [];

// The wreck reader has its own cadence. It must never hold up the ordinary
// marker refresh, or let an old sietch overwrite the current selection.
export function useActiveShipwrecks(partitionId: string, autoRefresh: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!partitionId) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await liveMapApi.shipwrecks(partitionId);
        if (!cancelled) setSnapshot({ ...result, partitionId });
      } catch {
        if (!cancelled) setSnapshot({ partitionId, status: "unavailable", rows: [] });
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = autoRefresh ? window.setInterval(refresh, 20000) : undefined;
    if (autoRefresh) document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [partitionId, autoRefresh]);

  const current = partitionId && snapshot?.partitionId === partitionId ? snapshot : null;
  return {
    rows: current?.status === "ready" ? current.rows : empty,
    status: current?.status ?? "loading"
  };
}
