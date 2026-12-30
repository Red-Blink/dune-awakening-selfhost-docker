// A day of host CPU and memory readings, kept in memory only. It measures the
// same sources as /api/server/performance, starts empty with every API start
// and never writes anything, so a gap means "not measured", not "idle".
export function createPerformanceHistory({ sample, now = Date.now, intervalMs = 5 * 60 * 1000, limit = 288 }) {
  const samples = [];

  function tick() {
    try {
      const reading = sample();
      // CPU needs two readings for a difference: the first tick only primes it.
      if (reading?.cpuPercent == null) return;
      samples.push({ at: new Date(now()).toISOString(), cpuPercent: reading.cpuPercent, memoryUsedBytes: reading.memoryUsedBytes });
      if (samples.length > limit) samples.splice(0, samples.length - limit);
    } catch {
      // A host without /proc has no history; the live endpoint reports that itself.
    }
  }

  return {
    tick,
    start() { tick(); setInterval(tick, intervalMs).unref?.(); },
    snapshot: () => ({
      intervalMinutes: intervalMs / 60000,
      // Schedules are saved in the server's local time; browsers may be elsewhere.
      utcOffsetMinutes: -new Date(now()).getTimezoneOffset(),
      samples: samples.map((entry) => ({ ...entry }))
    })
  };
}
