// png-squeeze-20261128: lossless PNG re-encoder for 1280x720 RGBA screenshots.
// Plain JavaScript in a .ts file (Node 22 type-stripping runs it as-is).
// Strategy: analyse each image, try the exact colour-type reductions that
// apply (palette / grey / grey+alpha / RGB / RGBA / single-colour tRNS),
// optimise the PNG filter of every row, and keep the smallest zlib stream.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// The grader mounts the set at /input and /output; the kit's local process
// driver instead names its stand-in directories in the environment.
const INPUT_DIR = fs.existsSync('/input/i001/image.png')
  ? '/input'
  : process.env.MAKEFUN_INPUT_DIR || process.argv[2] || '/input';
const OUTPUT_DIR = INPUT_DIR === '/input' ? '/output' : process.env.MAKEFUN_OUTPUT_DIR || process.argv[3] || '/output';
const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008'];
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// ---------- CRC32 (PNG chunks) ----------
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// ---------- PNG decoding (8-bit, non-interlaced) ----------
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) throw new Error('bad PNG signature');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idatParts = [];
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const dataStart = off + 8;
    if (dataStart + len + 4 > buf.length) throw new Error('truncated chunk');
    const data = buf.subarray(dataStart, dataStart + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      plte = Buffer.from(data);
    } else if (type === 'tRNS') {
      trns = Buffer.from(data);
    } else if (type === 'IDAT') {
      idatParts.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    off = dataStart + len + 4;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('unsupported PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels || width <= 0 || height <= 0) throw new Error('unsupported colour type');
  const bpp = channels;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  if (inflated.length < height * stride) throw new Error('short image data');
  const raw = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * stride];
    const srcOff = y * stride + 1;
    const rowOff = y * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? raw[rowOff + i - bpp] : 0;
      const up = y > 0 ? raw[rowOff - rowBytes + i] : 0;
      const upLeft = y > 0 && i >= bpp ? raw[rowOff - rowBytes + i - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = left;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = (left + up) >> 1;
      else if (filter === 4) pred = paeth(left, up, upLeft);
      raw[rowOff + i] = (inflated[srcOff + i] + pred) & 0xff;
    }
  }
  const n = width * height;
  if (colorType === 6) return { width, height, rgba: raw };
  const rgba = new Uint8Array(n * 4);
  if (colorType === 2) {
    const tr = trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
    const tg = trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
    const tb = trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;
    for (let i = 0; i < n; i++) {
      const r = raw[i * 3];
      const g = raw[i * 3 + 1];
      const b = raw[i * 3 + 2];
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = r === tr && g === tg && b === tb ? 0 : 255;
    }
  } else if (colorType === 0) {
    const tg = trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
    for (let i = 0; i < n; i++) {
      const g = raw[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = g === tg ? 0 : 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < n; i++) {
      const g = raw[i * 2];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = raw[i * 2 + 1];
    }
  } else if (colorType === 3) {
    if (!plte) throw new Error('palette image without PLTE');
    for (let i = 0; i < n; i++) {
      const idx = raw[i];
      rgba[i * 4] = plte[idx * 3];
      rgba[i * 4 + 1] = plte[idx * 3 + 1];
      rgba[i * 4 + 2] = plte[idx * 3 + 2];
      rgba[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// ---------- image analysis ----------
function analyze(rgba, width, height) {
  const n = width * height;
  const pixelColorId = new Uint32Array(n);
  const idByKey = new Map();
  const colors = [];
  const transparentRgb = new Set();
  const transparentGrey = new Set();
  let allOpaque = true;
  let hasSemi = false;
  let greyAll = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    let id = idByKey.get(key);
    if (id === undefined) {
      id = colors.length;
      idByKey.set(key, id);
      colors.push({ key, r, g, b, a, count: 0, first: i });
    }
    colors[id].count++;
    pixelColorId[i] = id;
    if (a !== 255) allOpaque = false;
    if (a !== 0 && a !== 255) hasSemi = true;
    if (r !== g || g !== b) greyAll = false;
    if (a === 0) {
      transparentRgb.add((r << 16) | (g << 8) | b);
      transparentGrey.add(r);
    }
  }
  let trnsRgb = null;
  if (!hasSemi && transparentRgb.size === 1) {
    const rgbKey = transparentRgb.values().next().value;
    const tr = (rgbKey >> 16) & 0xff;
    const tg = (rgbKey >> 8) & 0xff;
    const tb = rgbKey & 0xff;
    let collision = false;
    for (let i = 0; i < n; i++) {
      if (rgba[i * 4 + 3] === 255 && rgba[i * 4] === tr && rgba[i * 4 + 1] === tg && rgba[i * 4 + 2] === tb) {
        collision = true;
        break;
      }
    }
    if (!collision) trnsRgb = { r: tr, g: tg, b: tb };
  }
  let trnsGrey = null;
  if (greyAll && !hasSemi && transparentGrey.size === 1) {
    const tg = transparentGrey.values().next().value;
    let collision = false;
    for (let i = 0; i < n; i++) {
      if (rgba[i * 4 + 3] === 255 && rgba[i * 4] === tg) {
        collision = true;
        break;
      }
    }
    if (!collision) trnsGrey = tg;
  }
  return { colors, pixelColorId, unique: colors.length, allOpaque, hasSemi, greyAll, trnsRgb, trnsGrey };
}

// ---------- raw scanline builders ----------
function rawGrey(rgba, n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = rgba[i * 4];
  return out;
}
function rawGreyAlpha(rgba, n) {
  const out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[i * 2] = rgba[i * 4];
    out[i * 2 + 1] = rgba[i * 4 + 3];
  }
  return out;
}
function rawRgb(rgba, n) {
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = rgba[i * 4];
    out[i * 3 + 1] = rgba[i * 4 + 1];
    out[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return out;
}
function mortonKey(r, g, b) {
  let k = 0;
  for (let bit = 7; bit >= 0; bit--) {
    k = (k << 3) | (((r >> bit) & 1) << 2) | (((g >> bit) & 1) << 1) | ((b >> bit) & 1);
  }
  return k;
}
function paletteOrders(colors) {
  const m = colors.length;
  const ids = [];
  for (let i = 0; i < m; i++) ids.push(i);
  const orders = [];
  const seen = new Set();
  const add = (name, order) => {
    const sig = order.join(',');
    if (!seen.has(sig)) {
      seen.add(sig);
      orders.push({ name, order });
    }
  };
  add('palette-freq', ids.slice().sort((x, y) => colors[y].count - colors[x].count || colors[x].key - colors[y].key));
  add('palette-first', ids.slice());
  add(
    'palette-morton',
    ids.slice().sort((x, y) => {
      const mx = mortonKey(colors[x].r, colors[x].g, colors[x].b);
      const my = mortonKey(colors[y].r, colors[y].g, colors[y].b);
      return mx - my || colors[x].a - colors[y].a || colors[x].key - colors[y].key;
    })
  );
  add(
    'palette-sorted',
    ids.slice().sort((x, y) => colors[x].r - colors[y].r || colors[x].g - colors[y].g || colors[x].b - colors[y].b || colors[x].a - colors[y].a)
  );
  add(
    'palette-luminance',
    ids.slice().sort((x, y) => {
      const lx = 299 * colors[x].r + 587 * colors[x].g + 114 * colors[x].b;
      const ly = 299 * colors[y].r + 587 * colors[y].g + 114 * colors[y].b;
      return lx - ly || colors[x].r - colors[y].r || colors[x].g - colors[y].g || colors[x].b - colors[y].b || colors[x].a - colors[y].a;
    })
  );
  // Greedy nearest-neighbour ordering: similar colours get neighbouring indices.
  const used = new Uint8Array(m);
  let start = 0;
  for (let i = 1; i < m; i++) {
    if (colors[i].count > colors[start].count || (colors[i].count === colors[start].count && colors[i].key < colors[start].key)) start = i;
  }
  const greedy = [start];
  used[start] = 1;
  let last = start;
  while (greedy.length < m) {
    const lc = colors[last];
    let best = -1;
    let bestDist = Infinity;
    let bestCount = -1;
    let bestKey = Infinity;
    for (let i = 0; i < m; i++) {
      if (used[i]) continue;
      const c = colors[i];
      const dr = c.r - lc.r;
      const dg = c.g - lc.g;
      const db = c.b - lc.b;
      const da = c.a - lc.a;
      const dist = 3 * dr * dr + 4 * dg * dg + 2 * db * db + da * da;
      if (dist < bestDist || (dist === bestDist && (c.count > bestCount || (c.count === bestCount && c.key < bestKey)))) {
        best = i;
        bestDist = dist;
        bestCount = c.count;
        bestKey = c.key;
      }
    }
    greedy.push(best);
    used[best] = 1;
    last = best;
  }
  add('palette-greedy', greedy);
  return orders;
}
function paletteCandidate(name, order, analysis, n) {
  const colors = analysis.colors;
  const indexByColorId = new Uint8Array(colors.length);
  const plte = Buffer.alloc(order.length * 3);
  let lastAlpha = -1;
  for (let p = 0; p < order.length; p++) {
    const c = colors[order[p]];
    indexByColorId[order[p]] = p;
    plte[p * 3] = c.r;
    plte[p * 3 + 1] = c.g;
    plte[p * 3 + 2] = c.b;
    if (c.a !== 255) lastAlpha = p;
  }
  let trns = null;
  if (lastAlpha >= 0) {
    trns = Buffer.alloc(lastAlpha + 1);
    for (let p = 0; p <= lastAlpha; p++) trns[p] = colors[order[p]].a;
  }
  const raw = new Uint8Array(n);
  const pixelColorId = analysis.pixelColorId;
  for (let i = 0; i < n; i++) raw[i] = indexByColorId[pixelColorId[i]];
  return { name, colorType: 3, bpp: 1, raw, plte, trns };
}
function pngOverhead(plte, trns) {
  let total = 8 + 25 + 12 + 12; // signature + IHDR + IDAT overhead + IEND
  if (plte) total += 12 + plte.length;
  if (trns) total += 12 + trns.length;
  return total;
}
function buildCandidates(rgba, width, height, analysis) {
  const n = width * height;
  const candidates = [];
  const add = (cand) => {
    cand.overhead = pngOverhead(cand.plte || null, cand.trns || null);
    candidates.push(cand);
  };
  if (analysis.unique <= 256) {
    const orders = paletteOrders(analysis.colors);
    for (const o of orders) add(paletteCandidate(o.name, o.order, analysis, n));
  }
  if (analysis.greyAll && analysis.allOpaque) {
    add({ name: 'grey', colorType: 0, bpp: 1, raw: rawGrey(rgba, n), plte: null, trns: null });
  }
  if (analysis.greyAll && !analysis.allOpaque) {
    add({ name: 'grey-alpha', colorType: 4, bpp: 2, raw: rawGreyAlpha(rgba, n), plte: null, trns: null });
    if (analysis.trnsGrey !== null) {
      add({ name: 'grey-trns', colorType: 0, bpp: 1, raw: rawGrey(rgba, n), plte: null, trns: Buffer.from([0, analysis.trnsGrey]) });
    }
  }
  if (!analysis.greyAll && analysis.allOpaque) {
    add({ name: 'rgb', colorType: 2, bpp: 3, raw: rawRgb(rgba, n), plte: null, trns: null });
  }
  if (!analysis.greyAll && !analysis.allOpaque) {
    if (analysis.trnsRgb) {
      const t = analysis.trnsRgb;
      add({ name: 'rgb-trns', colorType: 2, bpp: 3, raw: rawRgb(rgba, n), plte: null, trns: Buffer.from([0, t.r, 0, t.g, 0, t.b]) });
    }
    add({ name: 'rgba', colorType: 6, bpp: 4, raw: rgba, plte: null, trns: null });
  }
  if (candidates.length === 0) add({ name: 'rgba', colorType: 6, bpp: 4, raw: rgba, plte: null, trns: null });
  return candidates;
}

// ---------- filtering ----------
const FILTER_PREF = [4, 1, 2, 3, 0]; // tie-break rank per filter: Paeth, Sub, Up, Avg, None
function buildStreams(raw, width, height, bpp) {
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const total = height * stride;
  const fixed = [];
  for (let f = 0; f < 5; f++) fixed.push(Buffer.alloc(total));
  const adaptiveMsad = Buffer.alloc(total);
  const adaptiveEnt = Buffer.alloc(total);
  const filtered = [];
  for (let f = 0; f < 5; f++) filtered.push(new Uint8Array(rowBytes));
  const counts = new Int32Array(256);
  const clog = new Float64Array(rowBytes + 1);
  for (let c = 2; c <= rowBytes; c++) clog[c] = c * Math.log2(c);
  const nLogN = rowBytes > 0 ? rowBytes * Math.log2(rowBytes) : 0;
  const msad = new Float64Array(5);
  const ent = new Float64Array(5);
  let prev = new Uint8Array(rowBytes);
  const choose = (primary, secondary) => {
    let best = 0;
    for (let f = 1; f < 5; f++) {
      if (
        primary[f] < primary[best] ||
        (primary[f] === primary[best] && secondary[f] < secondary[best]) ||
        (primary[f] === primary[best] && secondary[f] === secondary[best] && FILTER_PREF[f] < FILTER_PREF[best])
      ) {
        best = f;
      }
    }
    return best;
  };
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    const outOff = y * stride;
    for (let f = 0; f < 5; f++) {
      const filt = filtered[f];
      counts.fill(0);
      let sum = 0;
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= bpp ? row[i - bpp] : 0;
        const up = prev[i];
        const upLeft = i >= bpp ? prev[i - bpp] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) pred = paeth(left, up, upLeft);
        const v = (row[i] - pred) & 0xff;
        filt[i] = v;
        sum += v < 128 ? v : 256 - v;
        counts[v]++;
      }
      let clogSum = 0;
      for (let b = 0; b < 256; b++) {
        if (counts[b] > 1) clogSum += clog[counts[b]];
      }
      msad[f] = sum;
      ent[f] = nLogN - clogSum;
      fixed[f][outOff] = f;
      fixed[f].set(filt, outOff + 1);
    }
    const msadBest = choose(msad, ent);
    const entBest = choose(ent, msad);
    adaptiveMsad[outOff] = msadBest;
    adaptiveMsad.set(filtered[msadBest], outOff + 1);
    adaptiveEnt[outOff] = entBest;
    adaptiveEnt.set(filtered[entBest], outOff + 1);
    prev = row;
  }
  // Second pass: choose each row's filter by its cost under the global byte
  // distribution of the MSAD stream (an approximation of Huffman literal cost).
  const adaptiveGlobal = Buffer.alloc(total);
  const hist = new Float64Array(256);
  for (let y = 0; y < height; y++) {
    const base = y * stride + 1;
    for (let i = 0; i < rowBytes; i++) hist[adaptiveMsad[base + i]]++;
  }
  const totalBytes = height * rowBytes;
  const byteCost = new Float64Array(256);
  for (let b = 0; b < 256; b++) byteCost[b] = -Math.log2((hist[b] + 1) / (totalBytes + 256));
  for (let y = 0; y < height; y++) {
    const outOff = y * stride;
    const base = outOff + 1;
    let bestF = 0;
    let bestCost = Infinity;
    for (let f = 0; f < 5; f++) {
      const data = fixed[f];
      let sum = 0;
      for (let i = 0; i < rowBytes; i++) sum += byteCost[data[base + i]];
      if (sum < bestCost || (sum === bestCost && FILTER_PREF[f] < FILTER_PREF[bestF])) {
        bestCost = sum;
        bestF = f;
      }
    }
    adaptiveGlobal[outOff] = bestF;
    adaptiveGlobal.set(fixed[bestF].subarray(base, base + rowBytes), base);
  }
  return [
    { name: 'fixed-none', data: fixed[0] },
    { name: 'fixed-sub', data: fixed[1] },
    { name: 'fixed-up', data: fixed[2] },
    { name: 'fixed-avg', data: fixed[3] },
    { name: 'fixed-paeth', data: fixed[4] },
    { name: 'adaptive-msad', data: adaptiveMsad },
    { name: 'adaptive-entropy', data: adaptiveEnt },
    { name: 'adaptive-global', data: adaptiveGlobal },
  ];
}

// ---------- zlib tuning ----------
const SCREEN_OPTS = { level: 6, memLevel: 8, strategy: zlib.constants.Z_DEFAULT_STRATEGY };
function finalOpts(bpp) {
  if (bpp === 1) {
    return [
      { name: 'z9-m8', opts: { level: 9, memLevel: 8, strategy: zlib.constants.Z_DEFAULT_STRATEGY } },
      { name: 'z9-filtered-m8', opts: { level: 9, memLevel: 8, strategy: zlib.constants.Z_FILTERED } },
      { name: 'z9-rle-m8', opts: { level: 9, memLevel: 8, strategy: zlib.constants.Z_RLE } },
      { name: 'z9-m9', opts: { level: 9, memLevel: 9, strategy: zlib.constants.Z_DEFAULT_STRATEGY } },
    ];
  }
  return [
    { name: 'z9-m8', opts: { level: 9, memLevel: 8, strategy: zlib.constants.Z_DEFAULT_STRATEGY } },
    { name: 'z9-filtered-m8', opts: { level: 9, memLevel: 8, strategy: zlib.constants.Z_FILTERED } },
    { name: 'z9-m9', opts: { level: 9, memLevel: 9, strategy: zlib.constants.Z_DEFAULT_STRATEGY } },
    { name: 'z9-filtered-m9', opts: { level: 9, memLevel: 9, strategy: zlib.constants.Z_FILTERED } },
  ];
}
function evaluateCandidate(cand, width, height) {
  const streams = buildStreams(cand.raw, width, height, cand.bpp);
  const scored = streams.map((s) => {
    const comp = zlib.deflateSync(s.data, SCREEN_OPTS);
    return { name: s.name, data: s.data, screenComp: comp, screenSize: cand.overhead + comp.length };
  });
  scored.sort((a, b) => a.screenSize - b.screenSize || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  cand.streams = scored.slice(0, 3);
  cand.screenSize = scored[0].screenSize;
  return cand;
}
// plan[i] = how many final zlib settings to try on the i-th best screened stream.
function finalTune(cand, plan) {
  let best = null;
  const consider = (comp, label) => {
    const size = cand.overhead + comp.length;
    if (!best || size < best.size || (size === best.size && label < best.label)) best = { size, comp, label };
  };
  const optsList = finalOpts(cand.bpp);
  const streams = cand.streams.slice(0, plan.length);
  for (let s = 0; s < streams.length; s++) {
    const stream = streams[s];
    consider(stream.screenComp, stream.name + '/screen');
    const upto = Math.min(plan[s], optsList.length);
    for (let i = 0; i < upto; i++) {
      consider(zlib.deflateSync(stream.data, optsList[i].opts), stream.name + '/' + optsList[i].name);
    }
  }
  return best;
}

// ---------- PNG assembly ----------
function assemblePng(width, height, cand, comp) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = cand.colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts = [PNG_SIGNATURE, chunk('IHDR', ihdr)];
  if (cand.plte) parts.push(chunk('PLTE', cand.plte));
  if (cand.trns) parts.push(chunk('tRNS', cand.trns));
  parts.push(chunk('IDAT', comp));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function encodeImage(rgba, width, height) {
  const analysis = analyze(rgba, width, height);
  const candidates = buildCandidates(rgba, width, height, analysis);
  for (const cand of candidates) evaluateCandidate(cand, width, height);
  candidates.sort((a, b) => a.screenSize - b.screenSize || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let chosen = candidates[0];
  let best = finalTune(chosen, [4, 2, 2]);
  if (candidates.length > 1 && candidates[1].screenSize <= candidates[0].screenSize * 1.01) {
    const alt = finalTune(candidates[1], [2]);
    if (alt.size < best.size) {
      chosen = candidates[1];
      best = alt;
    }
  }
  return assemblePng(width, height, chosen, best.comp);
}

// ---------- main ----------
for (const id of IDS) {
  const inPath = path.join(INPUT_DIR, id, 'image.png');
  const outDir = path.join(OUTPUT_DIR, id);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'image.png');
  let input = null;
  try {
    input = fs.readFileSync(inPath);
    const img = decodePng(input);
    const png = encodeImage(img.rgba, img.width, img.height);
    fs.writeFileSync(outPath, png.length <= input.length ? png : input);
  } catch (err) {
    if (input) fs.writeFileSync(outPath, input);
    else throw err;
  }
}
