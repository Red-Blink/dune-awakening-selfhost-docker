import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve } from "node:path";

export function updateEnvFileValue(repoRoot, key, value) {
  const envPath = resolve(repoRoot, ".env");
  const current = existsSync(envPath) ? readFileSync(envPath, "utf8").split(/\r?\n/) : [];
  const normalizedKey = String(key || "").trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(normalizedKey)) throw new Error("Invalid setting name.");
  const line = `${normalizedKey}=${quoteEnv(String(value))}`;
  let found = false;
  const next = current.map((existing) => {
    if (envLineKey(existing) === normalizedKey) {
      found = true;
      return line;
    }
    return existing;
  });
  if (!found) next.push(line);
  writeFileSync(envPath, `${next.filter((entry, index) => entry !== "" || index < next.length - 1).join("\n")}\n`, { mode: 0o644 });
  try { chmodSync(envPath, 0o644); } catch {}
}

export function quoteEnv(value) {
  if (/^[A-Za-z0-9_.:-]+$/.test(value)) return value;
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("Settings must fit on one line.");
  return JSON.stringify(value).replaceAll("$", "\\$");
}

export function unquoteEnv(value) {
  if (value.length < 2) return value;
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(["\\$])/g, "$1");
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

function envLineKey(line) {
  const text = String(line || "").trimStart();
  if (!text || text.startsWith("#")) return "";
  const index = text.indexOf("=");
  return index > 0 ? text.slice(0, index).trim() : "";
}
