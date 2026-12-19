const patterns = [
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g,
  /runtime\/secrets\/funcom-token\.txt/g
];

function isSensitiveName(name) {
  const lower = name.toLowerCase();
  return lower.endsWith("token")
    || lower.endsWith("secret")
    || lower.endsWith("passwd")
    || lower.endsWith("password")
    || lower.endsWith("apikey")
    || lower.endsWith("appkey")
    || lower.endsWith("api_key")
    || lower.endsWith("api-key");
}

function isAsciiLetter(char) {
  const code = char?.charCodeAt(0) ?? -1;
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(char) {
  const code = char?.charCodeAt(0) ?? -1;
  return code >= 48 && code <= 57;
}

function isAssignedNameCharacter(char) {
  return isAsciiLetter(char) || isAsciiDigit(char) || char === "_" || char === "-";
}

function isWhitespace(char) {
  return Boolean(char) && char.trim() === "";
}

function isAssignedValueCharacter(char) {
  return Boolean(char) && char !== "," && char !== "\"" && char !== "'" && !isWhitespace(char);
}

function isSchemeCharacter(char) {
  return isAsciiLetter(char) || isAsciiDigit(char) || char === "+" || char === "." || char === "-";
}

function redactAssignedSecrets(value) {
  const pieces = [];
  let copyFrom = 0;
  let cursor = 0;

  while (cursor < value.length) {
    if (!isAssignedNameCharacter(value[cursor])) {
      cursor += 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < value.length && isAssignedNameCharacter(value[cursor])) cursor += 1;
    const separatorStart = cursor;
    const name = value.slice(nameStart, separatorStart);
    if (!isSensitiveName(name)) continue;

    // Nested JSON escapes the quotes around the field name and value.
    const escapedKey = value[cursor] === "\\";
    if (escapedKey) {
      while (value[cursor] === "\\") cursor += 1;
      if (value[cursor] !== '"' && value[cursor] !== "'") continue;
    }
    if (value[cursor] === '"' || value[cursor] === "'") cursor += 1;
    while (value[cursor] === " " || value[cursor] === "\t") cursor += 1;
    const password = /(?:password|passwd)$/i.test(name);
    const assigned = value[cursor] === "=" || value[cursor] === ":";
    if (escapedKey && !assigned) continue;
    if (!password) {
      while (cursor < value.length && /[:= \t]/.test(value[cursor])) cursor += 1;
    } else if (assigned) {
      cursor += 1;
      while (value[cursor] === " " || value[cursor] === "\t") cursor += 1;
    }
    if (cursor === separatorStart) continue;

    const valueStart = cursor;
    const quote = value[cursor];
    if (!escapedKey && (quote === '"' || quote === "'")) {
      cursor += 1;
      const start = cursor;
      while (cursor < value.length && value[cursor] !== quote && !/[\r\n]/.test(value[cursor])) {
        if (value[cursor] === "\\" && cursor + 1 < value.length && !/[\r\n]/.test(value[cursor + 1])) cursor += 1;
        cursor += 1;
      }
      pieces.push(value.slice(copyFrom, start), "<redacted>");
      copyFrom = cursor;
      continue;
    }
    // Spaces and commas are valid in a join password. Without a reliable
    // closing quote the next record is the first safe place to resume.
    const joinField = /server_?login_?password$/i.test(name);
    if (escapedKey || joinField || (password && (assigned || value.slice(separatorStart, cursor).includes("\t")))) {
      while (cursor < value.length && !/[\r\n]/.test(value[cursor])) cursor += 1;
    } else {
      while (cursor < value.length && isAssignedValueCharacter(value[cursor])) cursor += 1;
    }
    if (cursor === valueStart) continue;

    pieces.push(value.slice(copyFrom, valueStart), "<redacted>");
    copyFrom = cursor;
  }

  if (copyFrom === 0) return value;
  pieces.push(value.slice(copyFrom));
  return pieces.join("");
}

function redactUriCredentials(value) {
  const pieces = [];
  let copyFrom = 0;
  let searchFrom = 0;

  while (searchFrom < value.length) {
    const marker = value.indexOf("://", searchFrom);
    if (marker < 0) break;

    let schemeStart = marker;
    while (schemeStart > 0 && isSchemeCharacter(value[schemeStart - 1])) schemeStart -= 1;
    if (!isAsciiLetter(value[schemeStart])) {
      searchFrom = marker + 3;
      continue;
    }

    const authorityStart = marker + 3;
    let separator = -1;
    let authorityEnd = authorityStart;
    for (; authorityEnd < value.length; authorityEnd += 1) {
      const char = value[authorityEnd];
      if (char === "@") break;
      if (char === "/" || isWhitespace(char)) break;
      if (char === ":" && separator < 0) separator = authorityEnd;
    }

    if (value[authorityEnd] === "@" && separator > authorityStart) {
      pieces.push(value.slice(copyFrom, authorityStart), "<redacted>");
      copyFrom = authorityEnd;
      searchFrom = authorityEnd + 1;
    } else {
      searchFrom = marker + 3;
    }
  }

  if (copyFrom === 0) return value;
  pieces.push(value.slice(copyFrom));
  return pieces.join("");
}

export function redact(value) {
  let output = redactUriCredentials(String(value ?? ""));
  output = redactAssignedSecrets(output);
  for (const pattern of patterns) {
    output = output.replace(pattern, (match, prefix) => {
      if (typeof prefix === "string") return `${prefix}<redacted>`;
      return "<redacted>";
    });
  }
  return output;
}

export function redactLines(lines) {
  return lines.map((line) => redact(line));
}

export function redactValue(value) {
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      /password|passphrase|token|secret|credential|appkey/i.test(key) ? "<redacted>" : redactValue(item)
    ]));
  }
  if (typeof value === "string") return redact(value);
  return value;
}

// Passwords can also be stored in tab-separated profile records or raw INI.
export function maskSettingsSecrets(text) {
  return String(text ?? "").split(/([\r\n\v\f\x1c-\x1e\x85\u2028\u2029])/).map(line => {
    const key = /(?:server_login_password|bgd\.serverloginpassword|serverloginpassword)(?:[ \t]*=[ \t]*|\t)/i.exec(line);
    if (!key) return line;
    const start = key.index + key[0].length;
    return line.length === start ? line : line.slice(0, start) + "<redacted>";
  }).join("");
}

// A pipe can split a credential or UTF-8 character anywhere. Buffer one
// complete line per channel. Never resume partway through an oversized line.
export function readOutputLines(stream, emit, filter = redact) {
  let partial = "";
  let skipping = false;
  stream.setEncoding?.("utf8");
  stream.on("data", chunk => {
    chunk = String(chunk);
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf("\n", start);
      if (!skipping) partial += chunk.slice(start, end < 0 ? chunk.length : end + 1);
      if (partial.length > 4 * 1024 * 1024) {
        partial = "";
        skipping = true;
      }
      if (end < 0) break;
      if (!skipping) emit(filter(partial));
      partial = "";
      skipping = false;
      start = end + 1;
    }
  });
  stream.once("end", () => { if (partial && !skipping) emit(filter(partial)); });
}
