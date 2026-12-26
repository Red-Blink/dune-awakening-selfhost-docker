export type AutoGameSettings = {
  enabled: boolean;
  interval: string;
  apply: boolean;
  notify: boolean;
  times: number[];
  waitEmpty: boolean;
  maxWait: string;
  updateConsole: boolean;
};

export const MAX_WARNING_TIMES = 12;
export const AUTO_GAME_DEFAULTS: AutoGameSettings = { enabled: false, interval: "60", apply: true, notify: true, times: [15, 10, 5, 1], waitEmpty: false, maxWait: "360", updateConsole: false };

export const isOn = (value: string) => /^(1|true|yes|enabled)$/i.test(value);

export function parseWholeNumber(value: string, min: number, max: number) {
  const clean = String(value).trim();
  const parsed = Number(clean);
  return /^\d+$/.test(clean) && parsed >= min && parsed <= max ? parsed : null;
}

// Largest first and unique, the order the updater requires.
export function normalizeWarningTimes(times: number[]) {
  return [...new Set(times)].filter((minutes) => Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440).sort((a, b) => b - a).slice(0, MAX_WARNING_TIMES);
}

export function readAutoGameSettings(values: Record<string, string>): AutoGameSettings {
  const flag = (key: string, fallback: boolean) => values[key] ? isOn(values[key]) : fallback;
  const times = normalizeWarningTimes(String(values.notify_minutes || "").split(/[\s,]+/).filter(Boolean).map(Number));
  return {
    enabled: isOn(values.auto_updates_enabled || values.enabled || ""),
    interval: values.check_interval_minutes || AUTO_GAME_DEFAULTS.interval,
    apply: flag("apply_updates", AUTO_GAME_DEFAULTS.apply),
    notify: flag("notify_players", AUTO_GAME_DEFAULTS.notify),
    times: times.length ? times : AUTO_GAME_DEFAULTS.times,
    waitEmpty: flag("wait_until_empty", AUTO_GAME_DEFAULTS.waitEmpty),
    maxWait: values.max_wait_minutes || AUTO_GAME_DEFAULTS.maxWait,
    updateConsole: flag("update_console", AUTO_GAME_DEFAULTS.updateConsole)
  };
}

export type AutoGameField = Exclude<keyof AutoGameSettings, "enabled">;

// Mirrors update.sh: turning auto updates off keeps the stored settings and
// ignores new ones, and nothing after the check runs while apply is off.
export function editableAutoGameFields(settings: AutoGameSettings): Record<AutoGameField, boolean> {
  const { enabled, apply, notify, waitEmpty } = settings;
  return {
    interval: enabled, apply: enabled,
    notify: enabled && apply, waitEmpty: enabled && apply, updateConsole: enabled && apply,
    times: enabled && apply && notify, maxWait: enabled && apply && waitEmpty
  };
}

// What a save would send: edits in locked fields fall back to the stored values.
export function effectiveAutoGameSettings(draft: AutoGameSettings, saved: AutoGameSettings): AutoGameSettings {
  const editable = editableAutoGameFields(draft);
  const pick = <K extends AutoGameField>(key: K) => (editable[key] ? draft : saved)[key];
  return {
    enabled: draft.enabled, interval: pick("interval"), apply: pick("apply"), notify: pick("notify"), times: pick("times"),
    waitEmpty: pick("waitEmpty"), maxWait: pick("maxWait"), updateConsole: pick("updateConsole")
  };
}

export function countAutoGameChanges(next: AutoGameSettings, saved: AutoGameSettings) {
  return (Object.keys(next) as (keyof AutoGameSettings)[]).filter((key) => String(next[key]) !== String(saved[key])).length;
}

// update.sh reports an unhealthy timer as WARN lines next to its state.
export function readAutoGameTimer(values: Record<string, string>, stdout = "") {
  const warnings = [...stdout.matchAll(/^\s*WARN\s+(.+)$/gm)].map((match) => match[1].trim());
  return {
    ready: /^(active|enabled)$/i.test(values.systemd_timer || ""),
    stalled: warnings.some((warning) => /no future check scheduled/i.test(warning)),
    warnings
  };
}
