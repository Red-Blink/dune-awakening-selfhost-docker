import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const options = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// Only for comparing literal passwords in memory. The random key and tags
// never leave this process. Stored scrypt credentials keep their own verifier.
const comparisonKey = randomBytes(32);

function comparisonTag(value) {
  return createHmac("sha256", comparisonKey).update(value, "utf8").digest();
}

export function verifyLiteralPassword(password, stored) {
  const input = String(password || "");
  const expected = String(stored || "");
  const matches = timingSafeEqual(comparisonTag(input), comparisonTag(expected));
  return matches && input.length > 0;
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
