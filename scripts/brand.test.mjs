// The brand has no color: neither in the icons the app serves nor in `docs/brand/logo/` (ADR 0143).
// It goes here, with `node --test`, and not in the app's tests: turbo does not look at `docs/` to decide whether
// to run again, and would take an old run as passed.
//
// It goes red if it cannot look: a file of a kind it does not know, a PNG it cannot read or a
// color written where it does not expect one.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BRAND = join(ROOT, "docs/brand/logo");
const APP = join(ROOT, "apps/web/src/app");

/** The discarded indigo, #3d32e0. */
const INDIGO = [61, 50, 224];
/** How far a color may move from indigo and still be it: drawing rounds. */
const NEAR_INDIGO = 8;
/** How far apart its three channels may be for a color to be black, gray or white. */
const NO_COLOR = 6;
const SVG_COLORS = new Set(["#111214", "#ffffff"]);
/** Effect finishes, with their own colors: they are not required to be colorless, only not to bring indigo. */
const FINISHES = "variantes/";

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const isIndigo = (rgb) => rgb.every((v, i) => Math.abs(v - INDIGO[i]) <= NEAR_INDIGO);

/** The pixels of an 8-bit non-interlaced PNG, as RGBA. Another kind of PNG is an error. */
function pngPixels(bytes) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "not a PNG");
  let header;
  let palette;
  let transparency;
  const payload = [];
  for (let i = 8; i < bytes.length; ) {
    const length = bytes.readUInt32BE(i);
    const kind = bytes.toString("latin1", i + 4, i + 8);
    const body = bytes.subarray(i + 8, i + 8 + length);
    if (kind === "IHDR") header = body;
    if (kind === "PLTE") palette = body;
    if (kind === "tRNS") transparency = body;
    if (kind === "IDAT") payload.push(body);
    i += 12 + length;
  }
  assert.ok(header, "PNG with no header");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [bits, sort, , , interlaced] = header.subarray(8);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[sort];
  assert.ok(bits === 8 && channels && interlaced === 0, `PNG this test cannot read`);
  // A transparency by color (with no channel of its own) would change what is seen and is not interpreted.
  assert.ok(!transparency || sort === 3, "PNG this test cannot read: tRNS with no palette");
  const raw = inflateSync(Buffer.concat(payload));
  const row = width * channels;
  assert.equal(raw.length, (row + 1) * height, "PNG cut off or with extra data");
  const output = Buffer.alloc(width * height * 4);
  let previousLine = Buffer.alloc(row);
  for (let y = 0; y < height; y += 1) {
    const start = y * (row + 1);
    const filter = raw[start];
    assert.ok(filter <= 4, "PNG with an unknown filter");
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + row));
    for (let x = 0; x < row; x += 1) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = previousLine[x];
      const c = x >= channels ? previousLine[x - channels] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      line[x] = (line[x] + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
    for (let x = 0; x < width; x += 1) {
      const v = line.subarray(x * channels, (x + 1) * channels);
      let rgba;
      if (sort === 0) rgba = [v[0], v[0], v[0], 255];
      if (sort === 2) rgba = [v[0], v[1], v[2], 255];
      if (sort === 4) rgba = [v[0], v[0], v[0], v[1]];
      if (sort === 6) rgba = [v[0], v[1], v[2], v[3]];
      if (sort === 3) {
        assert.ok(palette && v[0] * 3 + 2 < palette.length, "PNG with an incomplete palette");
        const color = palette.subarray(v[0] * 3, v[0] * 3 + 3);
        rgba = [...color, transparency?.[v[0]] ?? 255];
      }
      output.set(rgba, (y * width + x) * 4);
    }
    previousLine = line;
  }
  return { width, height, rgba: output };
}

/** How many visible pixels carry indigo and how many have color. */
function countColors(bytes) {
  const { rgba } = pngPixels(bytes);
  const tally = { visible: 0, indigo: 0, colored: 0 };
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    const rgb = [rgba[i], rgba[i + 1], rgba[i + 2]];
    tally.visible += 1;
    if (isIndigo(rgb)) tally.indigo += 1;
    // Weighted by opacity, which is what is seen: on an almost transparent edge rounding
    // pulls the channels of a black far apart.
    const separation = ((Math.max(...rgb) - Math.min(...rgb)) * rgba[i + 3]) / 255;
    if (separation > NO_COLOR) tally.colored += 1;
  }
  return tally;
}

/** The arguments of a call opening at `from`, split by the commas of its level. */
function args(text, from) {
  const output = [""];
  let openOnes = 0;
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (c === "(" || c === "{") openOnes += 1;
    if (c === ")" || c === "}") {
      if (openOnes === 0) break;
      openOnes -= 1;
    }
    if (c === "," && openOnes === 0) output.push("");
    else output[output.length - 1] += c;
  }
  return output;
}

/**
 * Where a text writes indigo, in hexadecimal or with `rgb()`. In an `rgb()` built with
 * arithmetic, such as `rgb(${Math.round(61-40*k)},…)`, it looks at the first number of each channel: that is how
 * the 3D block wrote indigo, and searching for the hexadecimal did not see it.
 */
function writtenIndigo(text) {
  const found = [...text.matchAll(/#3d32e0([0-9a-f]{2})?(?![0-9a-f])/gi)].map((m) => m[0]);
  for (const call of text.matchAll(/\brgba?\(/gi)) {
    let parts = args(text, call.index + call[0].length);
    if (parts.length === 1) parts = parts[0].trim().split(/\s+/);
    const channels = parts.slice(0, 3).map((p) => Number(/\d+(\.\d+)?/.exec(p)?.[0] ?? Number.NaN));
    if (channels.length === 3 && isIndigo(channels)) {
      found.push(`${call[0]}${parts.join(",")})`);
    }
  }
  return found;
}

/** The colors of an SVG that are not the brand's black or white. */
function foreignColors(svg) {
  const clean = svg.replace(/<metadata>[\s\S]*<\/metadata>/g, "");
  const written = [
    ...clean.matchAll(
      /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/gi,
    ),
    ...clean.matchAll(/\b(?:fill|stroke|stop-color|flood-color|color)\s*=\s*"([^"]*)"/g),
    ...clean.matchAll(/(?<![-\w])(?:fill|stroke|stop-color|flood-color|color)\s*:\s*([^;}"]+)/g),
  ].map((m) => (m[1] ?? m[0]).trim().toLowerCase());
  return written.filter((color) => color !== "none" && !SVG_COLORS.has(color));
}

const ofBrand = files(BRAND).map((filePath) => ({
  filePath,
  name: relative(BRAND, filePath).replaceAll("\\", "/"),
}));

test("docs/brand/logo: only files this test knows how to look at, and none is named indigo", () => {
  assert.ok(ofBrand.length >= 15, `only ${ofBrand.length} files are seen`);
  const unknownOnes = ofBrand.filter(({ name }) => !/\.(png|svg|html)$/.test(name));
  assert.deepEqual(unknownOnes, []);
  assert.deepEqual(
    ofBrand.filter(({ name }) => /[ií]ndigo/i.test(name)).map((f) => f.name),
    [],
  );
});

test("docs/brand/logo: no SVG or HTML writes indigo, in hexadecimal or with rgb()", () => {
  const faults = ofBrand
    .filter(({ name }) => !name.endsWith(".png"))
    .flatMap(({ filePath, name }) =>
      writtenIndigo(readFileSync(filePath, "utf8")).map((color) => `${name}: ${color}`),
    );
  assert.deepEqual(faults, []);
});

test("docs/brand/logo: no PNG paints indigo, and outside the finishes there is no color", () => {
  const faults = [];
  for (const { filePath, name } of ofBrand.filter((f) => f.name.endsWith(".png"))) {
    const tally = countColors(readFileSync(filePath));
    assert.ok(tally.visible > 0, `${name} paints nothing`);
    if (tally.indigo > 0) faults.push(`${name}: ${tally.indigo} indigo pixels`);
    if (!name.startsWith(FINISHES) && tally.colored > 0) {
      faults.push(`${name}: ${tally.colored} colored pixels`);
    }
  }
  assert.deepEqual(faults, []);
});

test("the brand SVGs and the tab one use only black and white", () => {
  const svg = [...ofBrand.filter((f) => f.name.endsWith(".svg")).map((f) => f.filePath)];
  svg.push(join(APP, "icon.svg"));
  const faults = svg.flatMap((filePath) =>
    foreignColors(readFileSync(filePath, "utf8")).map((c) => `${relative(ROOT, filePath)}: ${c}`),
  );
  assert.deepEqual(faults, []);
});

/** An icon, for the app's frame: it is one by its name, in any folder of `app/`. */
const ICON_NAME = /(^|\/)(favicon\.ico|(icon|apple-icon)\d*\.[a-z]+)$/;

test("the app serves only these icons, and none has color", () => {
  const icons = files(APP)
    .map((filePath) => relative(APP, filePath).replaceAll("\\", "/"))
    .filter((name) => ICON_NAME.test(name))
    .sort();
  // A new icon (or one built with code) does not pass without adding here how it is reviewed.
  assert.deepEqual(icons, ["apple-icon.png", "icon.svg", "icon1.png", "icon2.png", "icon3.png"]);
  for (const name of icons.filter((n) => n.endsWith(".png"))) {
    const tally = countColors(readFileSync(join(APP, name)));
    assert.ok(tally.visible > 0, `${name} paints nothing`);
    assert.deepEqual([name, tally.indigo, tally.colored], [name, 0, 0]);
  }
});

test("the app's PNGs are the same as those of docs/brand/logo/png", () => {
  for (const [copy, original] of [
    ["icon1.png", "favicon-16.png"],
    ["icon2.png", "favicon-32.png"],
    ["icon3.png", "favicon-48.png"],
    ["apple-icon.png", "apple-touch-icon-180.png"],
  ]) {
    assert.ok(
      readFileSync(join(APP, copy)).equals(readFileSync(join(BRAND, "png", original))),
      `${copy} is not equal to ${original}`,
    );
  }
});

test("the tab icon carries the brand symbol, black in light and white in dark", () => {
  const stroke = (svg) => /<path[^>]* d="([^"]+)"/.exec(svg)?.[1];
  const icon = readFileSync(join(APP, "icon.svg"), "utf8");
  const symbol = readFileSync(join(BRAND, "svg/mixto-symbol-black.svg"), "utf8");
  assert.ok(stroke(icon));
  assert.equal(stroke(icon), stroke(symbol));
  assert.match(
    icon,
    /<style>path\{fill:#111214\}@media \(prefers-color-scheme:dark\)\{path\{fill:#ffffff\}\}<\/style>/,
  );
});

/** A one-pixel PNG, RGBA, to test the reading without depending on any file. */
function onePixelPng(rgba) {
  const chunk = (kind, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    // The checksum is not verified on reading.
    return Buffer.concat([length, Buffer.from(kind, "latin1"), body, Buffer.alloc(4)]);
  };
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, ...rgba]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("the rules recognize what they have to recognize", () => {
  assert.deepEqual(countColors(onePixelPng([63, 52, 222, 255])), {
    visible: 1,
    indigo: 1,
    colored: 1,
  });
  assert.deepEqual(countColors(onePixelPng([17, 18, 20, 128])), {
    visible: 1,
    indigo: 0,
    colored: 0,
  });
  assert.throws(() => pngPixels(Buffer.from("this is not a png")), /not a PNG/);
  for (const badOne of [
    'fill="#3d32e0"',
    "color:#3D32E0FF",
    "rgb(61,50,224)",
    "rgba(61, 50, 224, .5)",
    "rgb(61 50 224 / 50%)",
    // As the 3D block wrote it, with each channel built with arithmetic.
    ["rgb(", "{Math.round(61-40*k)},", "{Math.round(50-34*k)},", "{Math.round(224-120*k)})"].join(
      "$",
    ),
  ]) {
    assert.notDeepEqual(writtenIndigo(badOne), [], badOne);
  }
  assert.deepEqual(writtenIndigo("#111214 rgb(0,0,0) rgba(255,255,255,.45) #3d32e1a"), []);
  for (const badOne of [
    '<path fill="#2563eb"/>',
    '<path fill="blue"/>',
    "<style>path{fill:rebeccapurple}</style>",
    '<stop stop-color="hsl(244 74% 54%)"/>',
  ]) {
    assert.notDeepEqual(foreignColors(badOne), [], badOne);
  }
  assert.deepEqual(foreignColors('<path fill="#ffffff"/><rect fill="#111214" stroke="none"/>'), []);
});
