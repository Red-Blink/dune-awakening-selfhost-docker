export type LogLevel = "info" | "warning" | "error" | "debug";
export type LogLine = { id: number; raw: string; /** UTC milliseconds; null when the line states no time. */ at: number | null; level: LogLevel | ""; source: string; message: string };

const LEVELS: [RegExp, LogLevel][] = [
  [/^(?:err|error|fatal|critical|panic|severe)$/i, "error"],
  [/^warn(?:ing)?$/i, "warning"],
  [/^(?:debug\d?|trace|verbose|veryverbose)$/i, "debug"],
  [/^(?:info|information|notice|log|display|statement|detail|hint)$/i, "info"]
];
const levelOf = (word: string): LogLevel | "" => LEVELS.find(([pattern]) => pattern.test(word))?.[1] || "";

const UNREAL_TIME = /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]\s*(?:\[\s*\d+\]\s*)*/;
const COMMON_TIME = /^\[?(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[.,:](\d{1,9}))?\s*(?:Z|UTC|GMT|\+00:?00)?\]?\s*/;
const ANSI = /\u001b\[[0-9;]*m/g;

function readTime(match: RegExpMatchArray) {
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const at = Date.UTC(year, month - 1, day, hour, minute, second, Number((match[7] || "0").slice(0, 3).padEnd(3, "0")));
  return Number.isFinite(at) ? at : null;
}

/**
 * Splits one line into the columns of the viewer. Game servers write
 * "[time][frame]LogNet: Warning: …", RabbitMQ "time [error] <pid> …", Postgres
 * "time [pid] ERROR:  …", the Console JSON. Anything else stays whole.
 */
export function parseLogLine(raw: string, id: number): LogLine {
  const text = raw.replace(ANSI, "");
  if (text.startsWith("{")) {
    try {
      const { level, severity, time, timestamp, ts, event, msg, message, ...rest } = JSON.parse(text) as Record<string, unknown>;
      const at = Date.parse(String(time ?? timestamp ?? ts ?? ""));
      const main = [message, msg].find((value) => typeof value === "string" && value) as string | undefined;
      const more = Object.entries(rest).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`).join(" ");
      return { id, raw, at: Number.isFinite(at) ? at : null, level: levelOf(String(level ?? severity ?? "")) || (rest.error ? "error" : "info"), source: typeof event === "string" ? event : "", message: [main, more].filter(Boolean).join(" ") };
    } catch { /* not JSON after all */ }
  }
  const stamp = text.match(UNREAL_TIME) || text.match(COMMON_TIME);
  const at = stamp ? readTime(stamp) : null;
  let rest = stamp ? text.slice(stamp[0].length) : text;

  const unreal = rest.match(/^(Log[A-Za-z0-9_]+|[A-Z][A-Za-z0-9_]{2,40}): (?:(Fatal|Error|Warning|Display|Log|Verbose|VeryVerbose): ?)?/);
  if (unreal && (unreal[1].startsWith("Log") || unreal[2])) return { id, raw, at, level: levelOf(unreal[2] || "log"), source: unreal[1], message: rest.slice(unreal[0].length) };
  // Postgres puts the process id first.
  rest = rest.replace(/^\[\d+\]\s*/, "");
  const word = rest.match(/^(?:\[([A-Za-z]+\d?)\]|([A-Z]{3,11}\d?):?(?=\s))\s*/);
  const level = word ? levelOf(word[1] || word[2]) : "";
  if (word && level) {
    const message = rest.slice(word[0].length);
    const named = message.match(/^(?:\[([^\]\s]{2,40})\]|(<[\d.]+>))\s*/);
    return { id, raw, at, level, source: named?.[1] || named?.[2] || "", message: named ? message.slice(named[0].length) : message };
  }
  return { id, raw, at, level: at === null ? "" : "info", source: "", message: rest };
}

export type LogBuffer = { text: string; lines: LogLine[]; nextId: number };
export const emptyLogBuffer: LogBuffer = { text: "", lines: [], nextId: 1 };

/** Reads the new text. Lines that were already there keep their id, also when old ones were dropped at the top. */
export function readLogBuffer(before: LogBuffer, text: string): LogBuffer {
  if (text === before.text) return before;
  let kept: LogLine[] = [], added = text;
  // Find where the new text begins in the old one. Identical lines repeat, so every candidate is checked in full.
  const firstLine = text.slice(0, text.indexOf("\n") + 1);
  let start = !before.text || !text ? -1 : text.startsWith(before.text) ? 0 : firstLine ? before.text.indexOf(firstLine) : -1;
  while (start > 0 && !(before.text[start - 1] === "\n" && text.startsWith(before.text.slice(start)))) start = before.text.indexOf(firstLine, start + 1);
  if (start > 0 || (start === 0 && text.startsWith(before.text))) {
    const dropped = start ? before.text.slice(0, start).split("\n").filter((line) => line.trim()).length : 0;
    // The last line may have been incomplete, so it is read again.
    const cut = before.text.lastIndexOf("\n") + 1 - start;
    if (cut > 0) {
      kept = before.lines.slice(dropped);
      if (!before.text.endsWith("\n") && before.text.slice(start + cut).trim()) kept = kept.slice(0, -1);
      added = text.slice(cut);
    }
  }
  let nextId = before.nextId;
  const lines = added.split(/\r?\n/).filter((line) => line.trim()).map((line) => parseLogLine(line, nextId++));
  return { text, lines: [...kept, ...lines], nextId };
}
