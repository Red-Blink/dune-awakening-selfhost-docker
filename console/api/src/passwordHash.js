import { scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const options = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function verifyLiteralPassword(password, stored) {
  const input = Buffer.from(String(password || ""), "utf8");
  const expected = Buffer.from(String(stored || ""), "utf8");
  // Always compare the full expected byte count. Check the original lengths
  // afterward so neither zero padding nor a matching prefix can authenticate.
  const candidate = Buffer.alloc(expected.length);
  input.copy(candidate);
  const matches = timingSafeEqual(candidate, expected);
  return input.length > 0 && input.length === expected.length && matches;
}

export async function verifyPassword(password, stored) {
  if (String(stored).startsWith("scrypt$")) {
    const match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(stored);
    if (!match) return false;
    const key = await derive(String(password || ""), match[1], 64, options);
    return timingSafeEqual(key, Buffer.from(match[2], "hex"));
  }

  return verifyLiteralPassword(password, stored);
}
