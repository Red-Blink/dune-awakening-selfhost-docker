// Database, system and command error text can name tables, columns, paths and
// hosts. Sessions below admin get one generic sentence in its place; the real
// text goes to the console log.
import { redact } from "./redact.js";

export const GENERIC_ERROR_MESSAGE = "The request could not be completed. Ask the server owner or an admin to check the console log.";
// Marks on an error body: built from a database, system or command error
// (BACKEND_ERROR), or a sentence written for any reader (PUBLIC_ERROR).
export const BACKEND_ERROR = Symbol("backendError");
export const PUBLIC_ERROR = Symbol("publicError");

const LIMITED_TIERS = new Set(["moderator", "player"]);
const COMMAND_RESULT_DEPTH = 3;

export function isBackendError(error) {
  return Boolean(error) && [error.severity, error.errno, error.syscall, error.stderr, error.cmd].some((field) => field !== undefined);
}

// The body `session` may be sent. Every 5xx counts as a backend failure; a 4xx
// does only when it is marked, so validation messages still reach the caller.
export function bodyForViewer(session, status, body, log = console.warn) {
  if (!LIMITED_TIERS.has(session?.tier) || !body || typeof body !== "object" || Array.isArray(body)) return body;
  if (status < 400) return withoutCommandErrors(body, session, log, 0);
  const hidden = status >= 500 ? !body[PUBLIC_ERROR] : Boolean(body[BACKEND_ERROR]);
  const fields = ["error", "reason", "stdout", "stderr"].filter((field) => body[field] !== undefined);
  if (!hidden || !fields.length) return body;
  log(`Error details withheld from a ${session.tier} session (${status}): ${redact(String(body.error || body.reason || body.stderr || ""))}`);
  const shown = { ...body };
  for (const field of fields) shown[field] = field === "stdout" ? "" : GENERIC_ERROR_MESSAGE;
  return shown;
}

// A failed command can be reported inside a successful response, as
// { exitCode, stdout, stderr }. Its error text is withheld the same way.
function withoutCommandErrors(value, session, log, depth) {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > COMMAND_RESULT_DEPTH) return value;
  let shown = value;
  const replace = (key, next) => {
    if (shown === value) shown = { ...value };
    shown[key] = next;
  };
  if (value.exitCode !== undefined && value.exitCode !== 0 && value.stderr) {
    log(`Command error withheld from a ${session.tier} session: ${redact(String(value.stderr))}`);
    replace("stderr", GENERIC_ERROR_MESSAGE);
  }
  for (const [key, child] of Object.entries(value)) {
    const next = withoutCommandErrors(child, session, log, depth + 1);
    if (next !== child) replace(key, next);
  }
  return shown;
}
