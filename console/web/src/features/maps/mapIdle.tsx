import { useCallback, useEffect, useState } from "react";
import { mapsApi, type MapIdleObservation, type MapIdleState } from "../../api/maps";
import { formatSecondsDuration } from "./settingDuration";

const POLL_MS = 5_000;

export function useMapIdleState(enabled: boolean) {
  const [state, setState] = useState<(MapIdleState & { clockOffset: number }) | null>(null);
  const [refresh, setRefresh] = useState(0);
  const applySavedDelay = useCallback((map: string, delay: number | null) => {
    setState((current) => current ? { ...current, overrides: { ...current.overrides, [map]: delay ?? undefined } } : current);
    setRefresh((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timeout: number;
    async function poll() {
      try {
        const sample = await mapsApi.idle();
        if (active && Array.isArray(sample.countdowns)) {
          setState({ ...sample, clockOffset: sample.now * 1000 - Date.now() });
        }
      } catch {
        // A failed refresh cannot establish that an instance is still idle.
        if (active) setState((current) => current?.countdowns.length ? { ...current, countdowns: [] } : current);
      }
      if (active) timeout = window.setTimeout(poll, POLL_MS);
    }
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [enabled, refresh]);

  return { state, applySavedDelay };
}

export function MapIdleCountdown({ observation, clockOffset, showPartition }: {
  observation: MapIdleObservation;
  clockOffset: number;
  showPartition: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const remaining = Math.ceil(observation.deadline - (now + clockOffset) / 1000);
  if (remaining <= 0) return null;
  return <span className="map-player-count empty map-idle-countdown">
    {showPartition && <span>Partition {observation.partitionId} · </span>}
    <span>0 Players</span><span aria-hidden="true">·</span>
    <span>Unloads in</span> {formatSecondsDuration(String(remaining)) || `${remaining} s`}
  </span>;
}
