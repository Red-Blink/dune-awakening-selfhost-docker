// One answer shared by everybody who asks within a short time, including while
// it is still being read. clear() after a change: a read that began before it
// is no longer handed out.
export function createShortCache({ ttlMs, now = () => Date.now() }) {
  let entry = null;
  return {
    get(load, key = "") {
      if (!entry || entry.key !== key || now() - entry.at >= ttlMs) {
        const next = { key, at: now(), value: Promise.resolve().then(load) };
        entry = next;
        next.value.catch(() => { if (entry === next) entry = null; });
      }
      return entry.value;
    },
    clear() { entry = null; }
  };
}
