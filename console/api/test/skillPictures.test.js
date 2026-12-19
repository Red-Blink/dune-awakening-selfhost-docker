// Checks the game skill and school pictures the Console ships under console/web/public/images/skills against
// provenance.json: every listed file exists and still has the recorded file hash, pixel hash and size, and no
// picture file is unlisted. Pixel hash = sha256(width as 4 bytes big-endian, height as 4 bytes big-endian, raw 8-bit RGBA).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";

const PUBLIC = resolve(import.meta.dirname, "../../web/public");
const DIR = join(PUBLIC, "images", "skills");
const provenance = JSON.parse(readFileSync(join(DIR, "provenance.json"), "utf8"));
const entries = [
  ...Object.entries(provenance.skill_textures).map(([texture, row]) => ({ texture, row, kind: "skill", dir: "images/skills" })),
  ...Object.entries(provenance.school_textures).map(([texture, row]) => ({ texture, row, kind: "school", dir: "images/skills/schools" }))
];

// Reads the non-interlaced 8-bit RGBA PNGs the game icons are; anything else is rejected so a re-encoded file cannot slip through.
function decodeRgba(data) {
  assert.ok(data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "not a PNG file");
  let pos = 8;
  let header = null;
  const idat = [];
  while (pos + 8 <= data.length) {
    const length = data.readUInt32BE(pos);
    const kind = data.toString("latin1", pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + length);
    if (kind === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], ctype: body[9], interlace: body[12] };
    else if (kind === "IDAT") idat.push(body);
    else if (kind === "IEND") break;
    pos += 12 + length;
  }
  assert.ok(header, "no IHDR chunk");
  assert.deepEqual([header.depth, header.ctype, header.interlace], [8, 6, 0], "only non-interlaced 8-bit RGBA PNG files are read");
  const { width, height } = header;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  assert.equal(raw.length, (stride + 1) * height, "image data has the wrong length");
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? pixels[y * stride + i - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= 4 ? pixels[(y - 1) * stride + i - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else assert.equal(filter, 0, `unknown filter ${filter}`);
      pixels[y * stride + i] = (raw[y * (stride + 1) + 1 + i] + predictor) & 255;
    }
  }
  return { width, height, pixels };
}

function pixelSha256({ width, height, pixels }) {
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return createHash("sha256").update(size).update(pixels).digest("hex");
}

test("provenance lists skill and school pictures with complete records", () => {
  assert.equal(provenance.version, 1);
  assert.ok(entries.filter((e) => e.kind === "skill").length > 0);
  assert.equal(entries.filter((e) => e.kind === "school").length, 5);
  for (const { texture, row, dir } of entries) {
    assert.equal(row.file, `${dir}/${texture}.png`, `${texture}: file path`);
    assert.match(row.pak_path, /\.uasset$/, `${texture}: pak path`);
    assert.match(row.pixel_sha256, /^[0-9a-f]{64}$/, `${texture}: pixel hash`);
    assert.match(row.file_sha256, /^[0-9a-f]{64}$/, `${texture}: file hash`);
  }
});

test("every shipped picture still has the size, pixel hash and file hash provenance.json recorded", () => {
  for (const { texture, row } of entries) {
    const path = join(PUBLIC, row.file);
    assert.ok(existsSync(path), `${texture}: ${row.file} is missing`);
    const data = readFileSync(path);
    assert.equal(createHash("sha256").update(data).digest("hex"), row.file_sha256, `${texture}: file hash changed`);
    const image = decodeRgba(data);
    assert.deepEqual([image.width, image.height], [row.width, row.height], `${texture}: size changed`);
    assert.equal(pixelSha256(image), row.pixel_sha256, `${texture}: pixel hash changed`);
  }
});

test("no picture file in the skills folders is missing from provenance.json", () => {
  const listed = new Set(entries.map((e) => e.row.file));
  for (const [sub, rel] of [[DIR, "images/skills"], [join(DIR, "schools"), "images/skills/schools"]]) {
    for (const name of readdirSync(sub).filter((n) => /\.(png|jpe?g|webp|gif|svg)$/i.test(n))) {
      assert.ok(listed.has(`${rel}/${name}`), `${rel}/${name} is not listed in provenance.json`);
    }
  }
});
