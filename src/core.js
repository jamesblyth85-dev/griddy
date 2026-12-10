/* Griddy core: surface readers, rainfall, the 2D rain-on-grid solver and the pit and pipe network.
 * One self-contained function, so the same code runs on the page, in a Web Worker (the simulation) and in Node (tests).
 * Grids are cell centred: x0, y0 is the centre of the south-west cell, rows run south to north. Levels in metres. */
function GriddyCoreFactory() {
  'use strict';
  const G = 9.81;

  /* ================================================================ grids */
  function gridStats(g) { let lo = Infinity, hi = -Infinity, n = 0; const Z = g.Z; for (let i = 0; i < Z.length; i++) { const v = Z[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; n++; } } g.zmin = lo; g.zmax = hi; g.n = n; return g; }
  function gridAt(g, x, y) {   // level at a point: bilinear between the four cell centres round it (those without a level are left out)
    const fx = (x - g.x0) / g.cx, fy = (y - g.y0) / g.cy; if (!(fx >= -0.5 && fy >= -0.5 && fx <= g.W - 0.5 && fy <= g.H - 0.5)) return NaN;
    let i = Math.floor(fx), j = Math.floor(fy); if (i < 0) i = 0; if (j < 0) j = 0; if (i > g.W - 2) i = Math.max(0, g.W - 2); if (j > g.H - 2) j = Math.max(0, g.H - 2);
    const tx = Math.min(1, Math.max(0, fx - i)), ty = Math.min(1, Math.max(0, fy - j)), W = g.W, Z = g.Z, i1 = Math.min(W - 1, i + 1), j1 = Math.min(g.H - 1, j + 1);
    const a = Z[j * W + i], b = Z[j * W + i1], c = Z[j1 * W + i], d = Z[j1 * W + i1], wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;
    if (a === a && b === b && c === c && d === d) return a * wa + b * wb + c * wc + d * wd;
    let s = 0, w = 0; if (a === a) { s += a * wa; w += wa; } if (b === b) { s += b * wb; w += wb; } if (c === c) { s += c * wc; w += wc; } if (d === d) { s += d * wd; w += wd; }
    return w > 0.2 ? s / w : NaN;
  }

  // ---- ESRI ASCII grid (.asc): a header, then rows from north to south
  function surfAsciiGrid(txt) {
    const lines = txt.split(/\r?\n/), H0 = {}; let k = 0;
    for (; k < lines.length && k < 12; k++) { const m = /^\s*([a-zA-Z_]+)\s+([-+0-9.eE]+)\s*$/.exec(lines[k]); if (!m) break; H0[m[1].toLowerCase()] = +m[2]; }
    const W = H0.ncols | 0, H = H0.nrows | 0, cs = H0.cellsize || H0.dx, cy0 = H0.cellsize || H0.dy || cs; if (!(W > 1 && H > 1 && cs > 0)) throw new Error('not an ASCII grid (no ncols / nrows / cellsize)');
    const x0 = H0.xllcenter != null ? H0.xllcenter : H0.xllcorner + cs / 2, y0 = H0.yllcenter != null ? H0.yllcenter : H0.yllcorner + cy0 / 2, nd = H0.nodata_value;
    const Z = new Float32Array(W * H).fill(NaN); let r = 0, col = 0;
    for (; k < lines.length && r < H; k++) { const t = lines[k].trim(); if (!t) continue; for (const v of t.split(/\s+/)) { const z = +v, row = H - 1 - r; Z[row * W + col] = (nd != null && Math.abs(z - nd) < 1e-6) || !isFinite(z) ? NaN : z; if (++col >= W) { col = 0; r++; if (r >= H) break; } } }
    return gridStats({ x0, y0, cx: cs, cy: cy0, W, H, Z, epsg: null });
  }
  // ---- points x y z on a regular grid (space, comma or tab separated)
  function surfXYZ(txt) {
    const P = []; for (const line of txt.split(/\r?\n/)) { const v = line.trim().split(/[\s,;]+/); if (v.length < 3) continue; const x = +v[0], y = +v[1], z = +v[2]; if (isFinite(x) && isFinite(y) && isFinite(z) && v[0] !== '') P.push(x, y, z); }
    const n = P.length / 3; if (n < 9) throw new Error('no x y z points found');
    const step = (o) => { const vals = new Float64Array(n); for (let i = 0; i < n; i++) vals[i] = P[3 * i + o]; vals.sort(); const cnt = new Map(); for (let i = 1; i < n; i++) { const d = Math.round((vals[i] - vals[i - 1]) * 1000) / 1000; if (d > 0) cnt.set(d, (cnt.get(d) || 0) + 1); } let best = 0, bd = 0; for (const [d, c] of cnt) if (c > best) { best = c; bd = d; } return { lo: vals[0], hi: vals[n - 1], d: bd }; };
    const sx = step(0), sy = step(1), c = Math.max(sx.d, sy.d) || 1, W = Math.round((sx.hi - sx.lo) / c) + 1, H = Math.round((sy.hi - sy.lo) / c) + 1;
    if (W * H > 30e6) throw new Error('the points are too far apart or too many for a grid');
    const Z = new Float32Array(W * H).fill(NaN); for (let i = 0; i < n; i++) { const gx = Math.round((P[3 * i] - sx.lo) / c), gy = Math.round((P[3 * i + 1] - sy.lo) / c); Z[gy * W + gx] = P[3 * i + 2]; }
    return gridStats({ x0: sx.lo, y0: sy.lo, cx: c, cy: c, W, H, Z, epsg: null });
  }
  // ---- GeoTIFF DEM: uncompressed, LZW or Deflate; strips or tiles; float or integer levels; georeferenced by tie point and pixel size
  async function surfGeoTiff(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), le = u8[0] === 0x49;
    const g16 = o => dv.getUint16(o, le), g32 = o => dv.getUint32(o, le);
    if (g16(2) === 43) throw new Error('BigTIFF files are not supported: save it as a standard GeoTIFF or an ASCII grid');
    if (g16(2) !== 42) throw new Error('not a TIFF file');
    const SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }, T = {}, ifd = g32(4), nt = g16(ifd);
    for (let i = 0; i < nt; i++) {
      const e = ifd + 2 + i * 12, tag = g16(e), type = g16(e + 2), cnt = g32(e + 4), sz = (SZ[type] || 1) * cnt, off = sz <= 4 ? e + 8 : g32(e + 8), v = [];
      if (type === 2) { let s = ''; for (let k = 0; k < cnt; k++) { const ch = u8[off + k]; if (!ch) break; s += String.fromCharCode(ch); } T[tag] = s; continue; }
      for (let k = 0; k < cnt && k < 1e6; k++) { const o = off + k * (SZ[type] || 1); v.push(type === 3 ? g16(o) : type === 4 ? g32(o) : type === 8 ? dv.getInt16(o, le) : type === 9 ? dv.getInt32(o, le) : type === 11 ? dv.getFloat32(o, le) : type === 12 ? dv.getFloat64(o, le) : type === 5 ? g32(o) / g32(o + 4) : u8[o]); }
      T[tag] = v;
    }
    if (!T[256] || !T[257]) throw new Error('not a readable TIFF (no image size)');
    const W = T[256][0], H = T[257][0], bps = (T[258] || [32])[0], comp = (T[259] || [1])[0], pred = (T[317] || [1])[0], spp = (T[277] || [1])[0], fmt = (T[339] || [bps === 32 || bps === 64 ? 3 : 1])[0], planar = (T[284] || [1])[0];
    if (![1, 5, 8, 32946].includes(comp)) throw new Error('this GeoTIFF uses a compression that cannot be read here (code ' + comp + '): save it uncompressed, LZW or Deflate, or as an ASCII grid');
    if (W * H > 40e6) throw new Error('this GeoTIFF is too big (' + W + ' × ' + H + ' cells): clip it to the catchment first');
    const B = bps / 8, tiled = !!T[322], tw = tiled ? T[322][0] : W, th = tiled ? T[323][0] : (T[278] ? T[278][0] : H), offs = tiled ? T[324] : T[273], cnts = tiled ? T[325] : T[279];
    const nodata = T[42113] != null ? parseFloat(T[42113]) : null, Z = new Float32Array(W * H).fill(NaN);
    const inflate = async (src) => new Uint8Array(await new Response(new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const lzw = (src, size) => {
      const out = new Uint8Array(size), pre = new Int32Array(4096), suf = new Uint8Array(4096), len = new Int32Array(4096), fst = new Uint8Array(4096); for (let i = 0; i < 256; i++) { pre[i] = -1; suf[i] = i; len[i] = 1; fst[i] = i; }
      let op = 0, bp = 0, next = 258, w = 9, old = -1; const nb = src.length * 8;
      const emit = c => { const L = len[c]; let p = op + L - 1, k = c; while (k >= 0) { if (p < size) out[p] = suf[k]; p--; k = pre[k]; } op += L; };
      while (bp + w <= nb && op < size) {
        let cde = 0; for (let k = 0; k < w; k++) { cde = (cde << 1) | ((src[bp >> 3] >> (7 - (bp & 7))) & 1); bp++; }
        if (cde === 257) break; if (cde === 256) { next = 258; w = 9; old = -1; continue; }
        if (old < 0) { emit(cde); old = cde; continue; }
        if (cde < next) { emit(cde); if (next < 4096) { pre[next] = old; suf[next] = fst[cde]; len[next] = len[old] + 1; fst[next] = fst[old]; next++; } }
        else { if (next < 4096) { pre[next] = old; suf[next] = fst[old]; len[next] = len[old] + 1; fst[next] = fst[old]; next++; } emit(cde); }
        old = cde; if (next + 1 >= (1 << w) && w < 12) w++;
      }
      return out;
    };
    const samples = planar === 2 ? 1 : spp;   // only the first band is used
    for (let t = 0; t < offs.length; t++) {
      if (planar === 2 && t >= offs.length / spp) break;
      const tilesAcross = Math.ceil(W / tw), tx0 = tiled ? (t % tilesAcross) * tw : 0, ty0 = tiled ? Math.floor(t / tilesAcross) * th : t * th, rows = tiled ? th : Math.min(th, H - ty0), cols = tw, need = rows * cols * samples * B;
      let raw = u8.subarray(offs[t], offs[t] + cnts[t]);
      raw = comp === 1 ? raw : comp === 5 ? lzw(raw, need) : await inflate(raw);
      let buf = new Uint8Array(need); buf.set(raw.subarray(0, Math.min(need, raw.length)));
      const rowB = cols * samples * B; let bd = new DataView(buf.buffer), bigE = !le;
      if (pred === 2) {   // horizontal differencing, sample by sample
        for (let r = 0; r < rows; r++) { const o = r * rowB; for (let c2 = samples; c2 < cols * samples; c2++) { const a = o + c2 * B, b = a - samples * B;
          if (B === 1) buf[a] = (buf[a] + buf[b]) & 255; else if (B === 2) bd.setUint16(a, (bd.getUint16(a, le) + bd.getUint16(b, le)) & 0xffff, le); else bd.setUint32(a, (bd.getUint32(a, le) + bd.getUint32(b, le)) >>> 0, le); } }
      } else if (pred === 3) {   // floating point: bytes differenced along the row, then split by byte significance (most significant first)
        const nb2 = new Uint8Array(need);
        for (let r = 0; r < rows; r++) { const o = r * rowB; for (let k = 1; k < rowB; k++) buf[o + k] = (buf[o + k] + buf[o + k - 1]) & 255; const n2 = cols * samples; for (let s2 = 0; s2 < n2; s2++) for (let b = 0; b < B; b++) nb2[o + s2 * B + b] = buf[o + b * n2 + s2]; }
        buf = nb2; bd = new DataView(buf.buffer); bigE = true;
      }
      const rd = o => fmt === 3 ? (B === 4 ? bd.getFloat32(o, !bigE) : bd.getFloat64(o, !bigE)) : fmt === 2 ? (B === 2 ? bd.getInt16(o, !bigE) : B === 4 ? bd.getInt32(o, !bigE) : (buf[o] << 24 >> 24)) : (B === 2 ? bd.getUint16(o, !bigE) : B === 4 ? bd.getUint32(o, !bigE) : buf[o]);
      for (let r = 0; r < rows; r++) { const y = ty0 + r; if (y >= H) break; for (let c2 = 0; c2 < cols; c2++) { const x = tx0 + c2; if (x >= W) break; const z = rd(r * rowB + c2 * samples * B); Z[(H - 1 - y) * W + x] = !isFinite(z) || (nodata != null && Math.abs(z - nodata) < 1e-6) || z < -1000 ? NaN : z; } }
    }
    let ox, oy, sx, sy; const keys = T[34735] || [], gk = {}; for (let i = 4; i + 3 < keys.length; i += 4) gk[keys[i]] = keys[i + 3];
    const isPoint = gk[1025] === 2;
    if (T[33550] && T[33922]) { const px = T[33550][0], py = T[33550][1], tp = T[33922]; sx = px; sy = py; ox = tp[3] - tp[0] * px; oy = tp[4] + tp[1] * py; }
    else if (T[34264]) { const m = T[34264]; sx = m[0]; sy = -m[5]; ox = m[3]; oy = m[7]; }
    else { sx = sy = 1; ox = 0; oy = H; }   // no georeference: one metre cells from the origin
    const half = isPoint ? 0 : 0.5, x0 = ox + half * sx, yTop = oy - half * sy;
    return gridStats({ x0, y0: yTop - (H - 1) * sy, cx: sx, cy: sy, W, H, Z, epsg: gk[3072] || gk[2048] || null, noGeo: !(T[33550] || T[34264]) });
  }
  // ---- a GeoTIFF picture (an aerial photo): 8-bit RGB, RGBA, grey or palette; uncompressed, LZW, Deflate, PackBits or JPEG; strips or tiles.
  // Returns its size, georeference (an affine: x = a*col + b*row + c, y = d*col + e*row + f, at pixel corners), its EPSG, and read(c0, r0, c1, r1, k): the pixels of
  // that window, every k-th one, as RGBA (alpha 0 where there is no picture), so a big photo is only decoded where it is needed
  function tiffInfo(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), le = u8[0] === 0x49, g16 = o => dv.getUint16(o, le), g32 = o => dv.getUint32(o, le);
    if (u8.length < 8 || !((u8[0] === 0x49 && u8[1] === 0x49) || (u8[0] === 0x4d && u8[1] === 0x4d))) throw new Error('not a TIFF file'); if (g16(2) === 43) throw new Error('BigTIFF files are not supported: save it as a standard GeoTIFF'); if (g16(2) !== 42) throw new Error('not a TIFF file');
    const SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }, T = {}, ifd = g32(4), nt = g16(ifd);
    for (let i = 0; i < nt; i++) { const e = ifd + 2 + i * 12, tag = g16(e), type = g16(e + 2), cnt = g32(e + 4), sz = (SZ[type] || 1) * cnt, off = sz <= 4 ? e + 8 : g32(e + 8);
      if (type === 2) { let t = ''; for (let k = 0; k < cnt; k++) { const ch = u8[off + k]; if (!ch) break; t += String.fromCharCode(ch); } T[tag] = t; continue; }
      if (type === 7 || type === 1 && cnt > 16) { T[tag] = u8.subarray(off, off + cnt); continue; }
      const v = []; for (let k = 0; k < cnt && k < 4e6; k++) { const o = off + k * (SZ[type] || 1); v.push(type === 3 ? g16(o) : type === 4 ? g32(o) : type === 8 ? dv.getInt16(o, le) : type === 9 ? dv.getInt32(o, le) : type === 11 ? dv.getFloat32(o, le) : type === 12 ? dv.getFloat64(o, le) : type === 5 ? g32(o) / (g32(o + 4) || 1) : u8[o]); } T[tag] = v; }
    if (!T[256] || !T[257]) throw new Error('not a readable TIFF (no image size)');
    const W = T[256][0], H = T[257][0], bps = (T[258] || [1])[0], comp = (T[259] || [1])[0], ph = (T[262] || [2])[0], spp = (T[277] || [1])[0], planar = (T[284] || [1])[0], pred = (T[317] || [1])[0], fmt = (T[339] || [1])[0];
    const keys = T[34735] || [], gk = {}; for (let i = 4; i + 3 < keys.length; i += 4) gk[keys[i]] = keys[i + 3];
    let A = null; const half = gk[1025] === 2 ? 0.5 : 0;   // (a point-registered picture: its tie point is the middle of a pixel)
    if (T[33550] && T[33922]) { const px = T[33550][0], py = T[33550][1], tp = T[33922]; A = { a: px, b: 0, c: tp[3] - (tp[0] + half) * px, d: 0, e: -py, f: tp[4] + (tp[1] + half) * py }; }
    else if (T[34264]) { const m = T[34264]; A = { a: m[0], b: m[1], c: m[3] - half * (m[0] + m[1]), d: m[4], e: m[5], f: m[7] - half * (m[4] + m[5]) }; }
    const image = comp === 7 || ph === 3 || ph === 6 || (bps === 8 || bps === 16) && fmt !== 3 && (spp >= 3 || (bps === 8 && spp <= 2));
    const tiled = !!T[322], tw = tiled ? T[322][0] : W, th = tiled ? T[323][0] : (T[278] ? Math.min(T[278][0], H) : H), offs = tiled ? T[324] : T[273], cnts = tiled ? T[325] : T[279], across = Math.ceil(W / tw), down = Math.ceil(H / th), per = across * down;
    const info = { W, H, bps, comp, ph, spp, epsg: gk[3072] || gk[2048] || null, A, image, tiled };
    if (!image) return info;
    if (![1, 5, 7, 8, 32946, 32773].includes(comp)) throw new Error('this TIFF uses a compression that cannot be read here (code ' + comp + '): save it uncompressed, LZW, Deflate or JPEG');
    if (bps !== 8 && bps !== 16) throw new Error('only 8 and 16-bit pictures can be read (this one is ' + bps + '-bit)');
    const inflate = async src => new Uint8Array(await new Response(new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const packbits = (src, size) => { const out = new Uint8Array(size); let i = 0, o = 0; while (i < src.length && o < size) { const n = src[i] << 24 >> 24; i++; if (n >= 0) { for (let k = 0; k <= n && o < size; k++) out[o++] = src[i++]; } else if (n !== -128) { const v = src[i++]; for (let k = 0; k < 1 - n && o < size; k++) out[o++] = v; } } return out; };
    const lzw = (src, size) => { const out = new Uint8Array(size), pre = new Int32Array(4096), suf = new Uint8Array(4096), len = new Int32Array(4096), fst = new Uint8Array(4096); for (let i = 0; i < 256; i++) { pre[i] = -1; suf[i] = i; len[i] = 1; fst[i] = i; }
      let op = 0, bp = 0, next = 258, w = 9, old = -1; const nb = src.length * 8, emit = c => { const L = len[c]; let p = op + L - 1, k = c; while (k >= 0) { if (p < size) out[p] = suf[k]; p--; k = pre[k]; } op += L; };
      while (bp + w <= nb && op < size) { let cde = 0; for (let k = 0; k < w; k++) { cde = (cde << 1) | ((src[bp >> 3] >> (7 - (bp & 7))) & 1); bp++; } if (cde === 257) break; if (cde === 256) { next = 258; w = 9; old = -1; continue; } if (old < 0) { emit(cde); old = cde; continue; }
        if (cde < next) { emit(cde); if (next < 4096) { pre[next] = old; suf[next] = fst[cde]; len[next] = len[old] + 1; fst[next] = fst[old]; next++; } } else { if (next < 4096) { pre[next] = old; suf[next] = fst[old]; len[next] = len[old] + 1; fst[next] = fst[old]; next++; } emit(cde); } old = cde; if (next + 1 >= (1 << w) && w < 12) w++; } return out; };
    const cmap = T[320], B = bps / 8, extra = T[338] ? T[338][0] : 0, alphaAt = spp >= 4 || (spp === 2) ? spp - 1 : -1, nodata = T[42113] != null ? parseFloat(T[42113]) : null;
    const tables = T[347] && T[347].length > 4 ? T[347] : null;
    // one chunk (a strip or a tile) as RGBA, rows × cols
    const chunk = async (t, rows, cols) => {
      const n = rows * cols, rgba = new Uint8ClampedArray(n * 4);
      if (comp === 7) { let src = u8.subarray(offs[t], offs[t] + cnts[t]); if (tables) { const tb = tables.subarray(2, tables.length - 2); const m = new Uint8Array(src.length + tb.length); m.set(src.subarray(0, 2)); m.set(tb, 2); m.set(src.subarray(2), 2 + tb.length); src = m; }
        const bmp = await createImageBitmap(new Blob([src], { type: 'image/jpeg' })); const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cols, rows) : Object.assign(document.createElement('canvas'), { width: cols, height: rows }), cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0); if (bmp.close) bmp.close(); const d = cx.getImageData(0, 0, cols, rows).data;
        if (ph === 1 || spp === 1) for (let k = 0; k < n; k++) { const v = d[4 * k]; rgba[4 * k] = rgba[4 * k + 1] = rgba[4 * k + 2] = v; rgba[4 * k + 3] = 255; } else rgba.set(d.subarray(0, n * 4)); return rgba; }
      const planes = planar === 2 ? Math.min(spp, 4) : 1, per1 = planar === 2 ? 1 : spp, bufs = [];
      for (let pl = 0; pl < planes; pl++) { const ti = t + pl * per, need = n * per1 * B; let raw = u8.subarray(offs[ti], offs[ti] + cnts[ti]); raw = comp === 1 ? raw : comp === 5 ? lzw(raw, need) : comp === 32773 ? packbits(raw, need) : await inflate(raw); const buf = new Uint8Array(need); buf.set(raw.subarray(0, Math.min(need, raw.length)));
        if (pred === 2 && B === 1) for (let r = 0; r < rows; r++) { const o = r * cols * per1; for (let c = per1; c < cols * per1; c++) buf[o + c] = (buf[o + c] + buf[o + c - per1]) & 255; } bufs.push(buf); }
      const rd = (buf, i) => B === 1 ? buf[i] : (le ? buf[2 * i + 1] : buf[2 * i]);   // (16-bit: the high byte)
      for (let k = 0; k < n; k++) { let r, g, b, a = 255;
        if (planar === 2) { r = rd(bufs[0], k); g = bufs[1] ? rd(bufs[1], k) : r; b = bufs[2] ? rd(bufs[2], k) : r; if (bufs[3]) a = rd(bufs[3], k); }
        else { const o = k * spp; if (ph === 3 && cmap) { const v = bufs[0][o], m = cmap.length / 3; r = cmap[v] >> 8; g = cmap[m + v] >> 8; b = cmap[2 * m + v] >> 8; } else if (spp >= 3) { r = rd(bufs[0], o); g = rd(bufs[0], o + 1); b = rd(bufs[0], o + 2); } else { r = g = b = rd(bufs[0], o); if (ph === 0) r = g = b = 255 - r; } if (alphaAt > 0 && (extra || spp === 4 || spp === 2)) a = rd(bufs[0], o + alphaAt); }
        if (nodata != null && r === nodata && g === nodata && b === nodata) a = 0; rgba[4 * k] = r; rgba[4 * k + 1] = g; rgba[4 * k + 2] = b; rgba[4 * k + 3] = a; }
      return rgba; };
    info.read = async (c0, r0, c1, r1, k) => {   // columns c0..c1 and rows r0..r1 (inclusive), every k-th
      c0 = Math.max(0, c0 | 0); r0 = Math.max(0, r0 | 0); c1 = Math.min(W - 1, c1 | 0); r1 = Math.min(H - 1, r1 | 0); k = Math.max(1, k | 0); const w = Math.floor((c1 - c0) / k) + 1, h = Math.floor((r1 - r0) / k) + 1, out = new Uint8ClampedArray(w * h * 4);
      if (c1 < c0 || r1 < r0) return { w: 0, h: 0, data: out };
      for (let ty = Math.floor(r0 / th); ty <= Math.floor(r1 / th) && ty < down; ty++) for (let tx = Math.floor(c0 / tw); tx <= Math.floor(c1 / tw) && tx < across; tx++) {
        const t = ty * across + tx, rows = tiled ? th : Math.min(th, H - ty * th), cols = tw; let px = null;
        for (let r = Math.max(r0, ty * th); r <= Math.min(r1, ty * th + rows - 1); r++) { if ((r - r0) % k) continue;
          for (let c = Math.max(c0, tx * tw); c <= Math.min(c1, tx * tw + cols - 1); c++) { if ((c - c0) % k) continue; if (!px) { try { px = await chunk(t, rows, cols); } catch (e) { px = new Uint8ClampedArray(rows * cols * 4); } }
            const s = ((r - ty * th) * cols + (c - tx * tw)) * 4, d = (((r - r0) / k) * w + (c - c0) / k) * 4; out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3]; } } }
      return { w, h, data: out };
    };
    return info;
  }
  // a world file (.tfw, .jgw …): six lines, the affine of the middle of the top-left pixel; returned at pixel corners, as tiffInfo gives it
  function worldFile(txt) { const v = String(txt).trim().split(/\s+/).map(Number); if (v.length < 6 || !v.slice(0, 6).every(isFinite)) throw new Error('not a world file (six numbers)'); const [a, d, b, e, c, f] = v; return { a, b, c: c - (a + b) / 2, d, e, f: f - (d + e) / 2 }; }
  // ---- catchments on a grid of levels. Priority-flood (Barnes et al. 2014): from the edge (and any gap) inwards, lowest first, each cell draining to the cell it was
  // reached from, so pits are filled and flats drain out; then every cell whose path leads into the target cells. Z: rows south to north, NaN = no level (an outlet)
  function flowDirs(Z, W, H) {
    const N = W * H, dir = new Int32Array(N).fill(-2), hk = new Float64Array(N + 8), hv = new Int32Array(N + 8); let hn = 0;
    const push = (z, i) => { let k = hn++; while (k > 0) { const p = (k - 1) >> 1; if (hk[p] <= z) break; hk[k] = hk[p]; hv[k] = hv[p]; k = p; } hk[k] = z; hv[k] = i; };
    const pop = () => { const i = hv[0], z = hk[0], lz = hk[--hn], lv = hv[hn]; let k = 0; for (;;) { let c = 2 * k + 1; if (c >= hn) break; if (c + 1 < hn && hk[c + 1] < hk[c]) c++; if (hk[c] >= lz) break; hk[k] = hk[c]; hv[k] = hv[c]; k = c; } hk[k] = lz; hv[k] = lv; return [i, z]; };
    const F = new Float64Array(N); for (let k = 0; k < N; k++) F[k] = Z[k];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (!(Z[k] === Z[k])) { dir[k] = -1; continue; } let edge = i === 0 || j === 0 || i === W - 1 || j === H - 1; if (!edge) for (const d of [-1, 1, -W, W]) if (!(Z[k + d] === Z[k + d])) { edge = true; break; } if (edge) { dir[k] = -1; push(F[k], k); } }
    const DI = [-1, 1, 0, 0, -1, -1, 1, 1], DJ = [0, 0, -1, 1, -1, 1, -1, 1];
    while (hn) { const [k, z] = pop(), i = k % W, j = (k / W) | 0;
      for (let d = 0; d < 8; d++) { const a = i + DI[d], b = j + DJ[d]; if (a < 0 || b < 0 || a >= W || b >= H) continue; const q = b * W + a; if (dir[q] !== -2) continue; dir[q] = k; const zq = F[q] > z ? F[q] : z + 1e-5; F[q] = zq; push(zq, q); } }
    return dir;
  }
  function flowAcc(dir) {   // how many cells drain through each cell (itself counted): the flow lines stand out as the cells with the most
    const N = dir.length, A = new Float64Array(N).fill(1), deg = new Int32Array(N); for (let k = 0; k < N; k++) if (dir[k] >= 0) deg[dir[k]]++; const st = []; for (let k = 0; k < N; k++) if (!deg[k]) st.push(k);
    while (st.length) { const k = st.pop(), q = dir[k]; if (q < 0) continue; A[q] += A[k]; if (--deg[q] === 0) st.push(q); } return A;
  }
  function upstreamOf(dir, targets) {   // every cell draining into one of targets (a Uint8Array mask), the targets included
    const N = dir.length, cnt = new Int32Array(N + 1); for (let k = 0; k < N; k++) if (dir[k] >= 0) cnt[dir[k] + 1]++; for (let k = 0; k < N; k++) cnt[k + 1] += cnt[k];
    const kids = new Int32Array(cnt[N]), at = cnt.slice(0, N); for (let k = 0; k < N; k++) if (dir[k] >= 0) kids[at[dir[k]]++] = k;
    const M = new Uint8Array(N), st = []; for (let k = 0; k < N; k++) if (targets[k]) { M[k] = 1; st.push(k); }
    while (st.length) { const k = st.pop(); for (let t = cnt[k]; t < cnt[k + 1]; t++) { const c = kids[t]; if (!M[c]) { M[c] = 1; st.push(c); } } } return M;
  }
  // the outlines of a mask, at cell corners (index units: x = column, y = row), each a closed ring, corners only
  // contour lines of a grid (rows south to north, NaN for no level): marching squares, the pieces joined into lines; every level that is a whole number of iv
  function isoLines(Z, W, H, x0, y0, c, iv, idx) {
    const segs = new Map(); let lo = Infinity, hi = -Infinity; for (let k = 0; k < Z.length; k++) { const v = Z[k]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } } if (!(hi > lo)) return [];
    const put = (z, a, b) => { let S = segs.get(z); if (!S) segs.set(z, S = []); S.push(a, b); };
    for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
      const p = j * W + i, a = Z[p], b = Z[p + 1], d = Z[p + W], e = Z[p + W + 1]; if (a !== a || b !== b || d !== d || e !== e) continue; const l = Math.min(a, b, d, e), h = Math.max(a, b, d, e); if (h - l < 1e-9) continue;
      for (let k = Math.ceil(l / iv); k * iv <= h; k++) { const z = Math.round(k * iv * 1000) / 1000; if (z <= l || z > h) continue; const E = [];   // (edge ids: 2p the edge east of node p, 2p+1 the edge north of it)
        if ((a < z) !== (b < z)) E.push(2 * p); if ((b < z) !== (e < z)) E.push(2 * (p + 1) + 1); if ((d < z) !== (e < z)) E.push(2 * (p + W)); if ((a < z) !== (d < z)) E.push(2 * p + 1);
        if (E.length === 2) put(z, E[0], E[1]); else if (E.length === 4) { if (((a + b + d + e) / 4 >= z) === (a >= z)) { put(z, E[0], E[1]); put(z, E[2], E[3]); } else { put(z, E[0], E[3]); put(z, E[1], E[2]); } } } }
    const at = (z, id) => { const q = id >> 1, i = q % W, j = (q - i) / W; if (id & 1) { const A = Z[q], B = Z[q + W]; return [x0 + i * c, y0 + (j + (z - A) / (B - A)) * c]; } const A = Z[q], B = Z[q + 1]; return [x0 + (i + (z - A) / (B - A)) * c, y0 + j * c]; };
    const out = [];
    for (const [z, S] of segs) { const adj = new Map(), used = new Uint8Array(S.length / 2), add = (id, s) => { const L = adj.get(id); if (L) L.push(s); else adj.set(id, [s]); };
      for (let s = 0; s < S.length / 2; s++) { add(S[2 * s], s); add(S[2 * s + 1], s); }
      const walk = (s, from) => { const P = []; let id = from; for (;;) { used[s] = 1; const o = S[2 * s] === id ? S[2 * s + 1] : S[2 * s]; P.push(o); const L = adj.get(o), nx = L && L.find(t => !used[t]); if (nx == null) break; s = nx; id = o; } return P; };
      for (let s = 0; s < S.length / 2; s++) { if (used[s]) continue; const A = S[2 * s], B = S[2 * s + 1]; used[s] = 1; const L1 = adj.get(B), n1 = L1 && L1.find(t => !used[t]), f = n1 != null ? walk(n1, B) : [];
        const L0 = adj.get(A), n0 = L0 && L0.find(t => !used[t]), r = n0 != null ? walk(n0, A) : []; const ids = r.reverse().concat([A, B], f); if (ids.length < 3) continue;
        out.push({ z, index: !!(idx && Math.abs(z / idx - Math.round(z / idx)) < 1e-6), pts: ids.map(id => at(z, id)) }); } }
    return out;
  }
  // the outlines of a mask (rings of cell corners, the mask on their left); where two cells meet only at a corner (a diagonal line of cells, as a line drawn across
  // the ground makes) the outline goes on through the corner, so the cells either side stay one shape: both of a corner's ways out are kept, and the one turning right taken
  function maskRings(M, w, h) {
    const at = (i, j) => i >= 0 && j >= 0 && i < w && j < h && M[j * w + i] === 1, next = new Map(), key = (i, j) => j * (w + 1) + i, put = (a, b) => { const L = next.get(a); if (L) L.push(b); else next.set(a, [b]); };
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { if (!at(i, j)) continue; if (!at(i, j - 1)) put(key(i, j), key(i + 1, j)); if (!at(i + 1, j)) put(key(i + 1, j), key(i + 1, j + 1)); if (!at(i, j + 1)) put(key(i + 1, j + 1), key(i, j + 1)); if (!at(i - 1, j)) put(key(i, j + 1), key(i, j)); }
    const W1 = w + 1, xy = k => [k % W1, Math.floor(k / W1)], take = (cur, prev) => { const L = next.get(cur); if (!L || !L.length) return null; let t = 0;
      if (L.length > 1 && prev != null) { const p = xy(prev), c = xy(cur), ix = c[0] - p[0], iy = c[1] - p[1]; let best = Infinity; L.forEach((v, n) => { const o = xy(v), ox = o[0] - c[0], oy = o[1] - c[1], cr = ix * oy - iy * ox; if (cr < best) { best = cr; t = n; } }); }   // (the right turn)
      const v = L[t]; L.splice(t, 1); if (!L.length) next.delete(cur); return v; };
    const out = [], starts = [...next.keys()].sort((a, b) => next.get(a).length - next.get(b).length);
    for (const k0 of starts) { while (next.has(k0)) { const P = []; let cur = k0, prev = null; for (let n = 0; n < 8e6; n++) { const v = take(cur, prev); if (v == null) break; P.push(xy(cur)); prev = cur; cur = v; if (cur === k0) break; }
      const Q = P.filter((p, t) => { const a = P[(t - 1 + P.length) % P.length], c = P[(t + 1) % P.length]; return !((a[0] === p[0] && p[0] === c[0]) || (a[1] === p[1] && p[1] === c[1])); }); if (Q.length >= 3) out.push(Q); } }
    return out;
  }
  function simplifyLine(P, tol) {   // Douglas-Peucker along an open line
    if (P.length < 3) return P; const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1; const st = [[0, P.length - 1]];
    while (st.length) { const [a, b] = st.pop(); let md = 0, mi = -1; const A = P[a], B = P[b], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy); for (let i = a + 1; i < b; i++) { const d = L > 1e-12 ? Math.abs((P[i][0] - A[0]) * dy - (P[i][1] - A[1]) * dx) / L : Math.hypot(P[i][0] - A[0], P[i][1] - A[1]); if (d > md) { md = d; mi = i; } } if (md > tol && mi > 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
    return P.filter((_, i) => keep[i]); }
  // a stair-stepped outline (cells, a raster catchment) made smooth for a mesh generator such as HEC-RAS's: Douglas-Peucker at tol, then corners rounded
  // (Chaikin, 3 passes), then thinned. Kept only if the ring stays simple; otherwise tried again at a smaller tol. Returns a closed ring, clockwise.
  function ringArea2(R) { let a = 0; for (let i = 0; i < R.length; i++) { const p = R[i], q = R[(i + 1) % R.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }
  function ringSimple(R) {   // no two edges cross or touch except neighbours (R open: last point not repeated)
    const n = R.length; if (n < 3) return false; const X = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const bb = []; for (let i = 0; i < n; i++) { const a = R[i], b = R[(i + 1) % n]; bb.push([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]); }
    const ord = [...Array(n).keys()].sort((i, j) => bb[i][0] - bb[j][0]);
    for (let u = 0; u < n; u++) { const i = ord[u]; for (let v = u + 1; v < n; v++) { const j = ord[v]; if (bb[j][0] > bb[i][2]) break; if (bb[j][1] > bb[i][3] || bb[j][3] < bb[i][1]) continue; if (Math.abs(i - j) <= 1 || Math.abs(i - j) === n - 1) continue;
      const a = R[i], b = R[(i + 1) % n], c = R[j], d = R[(j + 1) % n], d1 = X(c, d, a), d2 = X(c, d, b), d3 = X(a, b, c), d4 = X(a, b, d);
      if (((d1 > 0) !== (d2 > 0) || d1 === 0 || d2 === 0) && ((d3 > 0) !== (d4 > 0) || d3 === 0 || d4 === 0)) { const on = (p, q, r) => Math.min(p[0], q[0]) - 1e-9 <= r[0] && r[0] <= Math.max(p[0], q[0]) + 1e-9 && Math.min(p[1], q[1]) - 1e-9 <= r[1] && r[1] <= Math.max(p[1], q[1]) + 1e-9;
        if ((d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0) && d1 && d2 && d3 && d4) return false; if ((!d1 && on(c, d, a)) || (!d2 && on(c, d, b)) || (!d3 && on(a, b, c)) || (!d4 && on(a, b, d))) return false; } } }
    return true;
  }
  function smoothRing(R0, tol) {
    let R = R0.map(p => [+p[0], +p[1]]); if (R.length > 1 && R[0][0] === R[R.length - 1][0] && R[0][1] === R[R.length - 1][1]) R.pop();
    const cw = r => { if (ringArea2(r) > 0) r.reverse(); r.push(r[0].slice()); return r; };
    const dedup = r => r.filter((p, i) => { const q = r[(i + r.length - 1) % r.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
    R = dedup(R); if (R.length < 4 || !(tol > 0)) return { ring: cw(R), tol: 0, smoothed: false };
    for (let t = tol; t >= tol / 8; t /= 2) {
      let S = simplifyRing(R.concat([R[0]]), t); if (S.length > 1 && S[0][0] === S[S.length - 1][0] && S[0][1] === S[S.length - 1][1]) S.pop(); S = dedup(S); if (S.length < 3) continue;
      { const o = []; for (let i = 0; i < S.length; i++) { const a = S[i], b = S[(i + 1) % S.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(L / t)); for (let q = 0; q < k; q++) o.push([a[0] + (b[0] - a[0]) * q / k, a[1] + (b[1] - a[1]) * q / k]); } S = o; }   // (points every tol along the edges: the corners round over about tol, not a share of a long edge)
      for (let it = 0; it < 3; it++) { const o = []; for (let i = 0; i < S.length; i++) { const a = S[i], b = S[(i + 1) % S.length]; o.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]); } S = o; }
      let T = simplifyRing(S.concat([S[0]]), t * 0.05); if (T.length > 1 && T[0][0] === T[T.length - 1][0] && T[0][1] === T[T.length - 1][1]) T.pop(); T = dedup(T);
      if (T.length >= 4 && ringSimple(T) && Math.abs(ringArea2(T)) > 0.5 * Math.abs(ringArea2(R))) return { ring: cw(T.map(p => [+p[0].toFixed(3), +p[1].toFixed(3)])), tol: t, smoothed: true };
    }
    return { ring: cw(R), tol: 0, smoothed: false };
  }
  function simplifyRing(R, tol) {   // Douglas-Peucker round a closed ring
    if (R.length < 5) return R; const dp = (P) => { const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1; const st = [[0, P.length - 1]];
      while (st.length) { const [a, b] = st.pop(); let md = 0, mi = -1; const A = P[a], B = P[b], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy) || 1e-12; for (let i = a + 1; i < b; i++) { const d = Math.abs((P[i][0] - A[0]) * dy - (P[i][1] - A[1]) * dx) / L; if (d > md) { md = d; mi = i; } } if (md > tol && mi > 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
      return P.filter((_, i) => keep[i]); };
    let far = 0, fd = -1; for (let i = 1; i < R.length; i++) { const d = Math.hypot(R[i][0] - R[0][0], R[i][1] - R[0][1]); if (d > fd) { fd = d; far = i; } }
    const a = dp(R.slice(0, far + 1)), b = dp(R.slice(far).concat([R[0]])); return a.concat(b.slice(1, -1));
  }
  // ---- triangles (a TIN) laid onto a grid
  function tinToGrid(T, cell) {   // T: flat [x, y, z] × 3 per triangle
    const nt = T.length / 9; if (nt < 1) throw new Error('no triangles found');
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < T.length; i += 3) { const x = T[i], y = T[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const area = Math.max(1e-6, (x1 - x0) * (y1 - y0));
    let c = cell || niceCell(Math.sqrt(area / nt) * 0.6); c = Math.max(c, 0.1); while ((x1 - x0) / c * ((y1 - y0) / c) > 4e6) c *= 2;
    const W = Math.max(2, Math.floor((x1 - x0) / c) + 1), H = Math.max(2, Math.floor((y1 - y0) / c) + 1), Z = new Float32Array(W * H).fill(NaN);
    for (let t = 0; t < T.length; t += 9) {
      const ax = T[t], ay = T[t + 1], az = T[t + 2], bx = T[t + 3], by = T[t + 4], bz = T[t + 5], cx = T[t + 6], cy = T[t + 7], cz = T[t + 8];
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy); if (Math.abs(den) < 1e-12) continue;
      const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / c - 1e-9)), i1 = Math.min(W - 1, Math.floor((Math.max(ax, bx, cx) - x0) / c + 1e-9)), j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / c - 1e-9)), j1 = Math.min(H - 1, Math.floor((Math.max(ay, by, cy) - y0) / c + 1e-9));
      for (let j = j0; j <= j1; j++) { const y = y0 + j * c; for (let i = i0; i <= i1; i++) { const x = x0 + i * c, l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den, l3 = 1 - l1 - l2;
        if (l1 >= -1e-7 && l2 >= -1e-7 && l3 >= -1e-7) Z[j * W + i] = l1 * az + l2 * bz + l3 * cz; } }
    }
    return gridStats({ x0, y0, cx: c, cy: c, W, H, Z, epsg: null, tris: nt });
  }
  const NICE = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 3, 4, 5, 10, 20, 25, 50, 100];
  function niceCell(v) { for (const c of NICE) if (c >= v * 0.999) return c; return Math.ceil(v / 50) * 50; }
  // ---- LandXML surface: <Pnts><P id>N E Z</P> … <Faces><F>a b c</F>
  function surfLandXml(txt) {
    const P = new Map(), pm = /<P\s[^>]*?id="([^"]+)"[^>]*>\s*([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s*<\/P>/g; let m;
    while ((m = pm.exec(txt))) P.set(m[1], [+m[3], +m[2], +m[4]]);   // LandXML writes northing first
    if (P.size < 3) throw new Error('no surface points (<P>) found in that LandXML');
    const T = [], fm = /<F(\s[^>]*)?>\s*(\S+)\s+(\S+)\s+(\S+)\s*<\/F>/g;
    while ((m = fm.exec(txt))) { if (m[1] && /\bi="1"/.test(m[1])) continue; const a = P.get(m[2]), b = P.get(m[3]), c = P.get(m[4]); if (a && b && c) T.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); }
    if (!T.length) throw new Error('no surface faces (<F>) found in that LandXML');
    const g = tinToGrid(T); const e = /epsgCode="(\d+)"/.exec(txt); if (e) g.epsg = +e[1]; return g;
  }
  // ---- DXF with 3DFACE entities
  function surfDxfFaces(txt) {
    const L = txt.split(/\r?\n/), T = [];
    for (let i = 0; i + 1 < L.length; i += 2) {
      if (L[i].trim() !== '0' || L[i + 1].trim() !== '3DFACE') continue;
      const v = {}; let j = i + 2; for (; j + 1 < L.length; j += 2) { const cc = L[j].trim(); if (cc === '0') break; const n = +cc; if (n >= 10 && n <= 33) v[n] = +L[j + 1]; }
      if ([10, 20, 11, 21, 12, 22].every(k => isFinite(v[k]))) { const p = k => [v[10 + k], v[20 + k], v[30 + k] || 0], a = p(0), b = p(1), c = p(2), d = isFinite(v[13]) ? p(3) : c; T.push(...a, ...b, ...c); if (Math.hypot(d[0] - c[0], d[1] - c[1]) > 1e-9) T.push(...a, ...c, ...d); }
      i = j - 2;
    }
    if (!T.length) throw new Error('no 3D faces found in that DXF');
    let big = 0; for (let i = 0; i < T.length; i += 3) big = Math.max(big, Math.abs(T[i + 2]));
    return tinToGrid(T);
  }

  // ---- the simulation grid: square cells of size dx over the surface's extent
  function autoCell(g, target) { const wid = g.W * g.cx, hei = g.H * g.cy, src = Math.min(g.cx, g.cy); for (const c of NICE) if (c >= src * 0.999 && (wid / c) * (hei / c) <= target) return c; return niceCell(Math.sqrt(wid * hei / target)); }
  // an imported surface pasted over another (the LiDAR of a site): the levels of the top one wherever it has them, the base one everywhere else.
  // The result covers the base's extent and keeps its gaps (the simulation area stays as drawn), at the finer of the two cell sizes (within maxN levels).
  function mergeSurfaces(base, top, maxN) {
    maxN = maxN || 16e6; let c = Math.max(0.1, Math.min(base.cx, base.cy, top.cx, top.cy)); const ex = base.W * base.cx, ey = base.H * base.cy;
    while ((ex / c) * (ey / c) > maxN) c *= 2; const W = Math.max(2, Math.round(ex / c)), H = Math.max(2, Math.round(ey / c)), cx = ex / W, cy = ey / H, X0 = base.x0 - base.cx / 2, Y0 = base.y0 - base.cy / 2;
    const Z = new Float32Array(W * H), mask = new Uint8Array(W * H), same = Math.abs(cx - base.cx) < 1e-9 && Math.abs(cy - base.cy) < 1e-9; let nTop = 0, sum = 0, sum2 = 0, nB = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i, x = X0 + (i + 0.5) * cx, y = Y0 + (j + 0.5) * cy, b = same ? base.Z[k] : gridAt(base, x, y); if (!(b === b)) { Z[k] = NaN; continue; }
      const it = Math.round((x - top.x0) / top.cx), jt = Math.round((y - top.y0) / top.cy), t = it >= 0 && jt >= 0 && it < top.W && jt < top.H && top.Z[jt * top.W + it] === top.Z[jt * top.W + it] ? gridAt(top, x, y) : NaN;
      if (t === t) { Z[k] = t; mask[k] = 1; nTop++; const d = t - b; sum += d; sum2 += d * d; } else Z[k] = b; }
    // the step at the edge of the pasted levels: the top against the base just inside its edge (where the two meet)
    const steps = []; for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (!mask[k]) continue; const edge = (i > 0 && !mask[k - 1] && Z[k - 1] === Z[k - 1]) || (i < W - 1 && !mask[k + 1] && Z[k + 1] === Z[k + 1]) || (j > 0 && !mask[k - W] && Z[k - W] === Z[k - W]) || (j < H - 1 && !mask[k + W] && Z[k + W] === Z[k + W]); if (!edge) continue;
      const x = X0 + (i + 0.5) * cx, y = Y0 + (j + 0.5) * cy, b = same ? base.Z[k] : gridAt(base, x, y); if (b === b) { steps.push(Math.abs(Z[k] - b)); nB++; } }
    steps.sort((a, b) => a - b); let nIn = 0; for (let k = 0; k < top.Z.length; k++) if (top.Z[k] === top.Z[k]) nIn++;
    const g = gridStats({ W, H, cx, cy, x0: X0 + cx / 2, y0: Y0 + cy / 2, Z, epsg: base.epsg || null, fromSite: base.fromSite || null });
    g.merge = { cell: +cx.toFixed(4), topCell: +Math.min(top.cx, top.cy).toFixed(4), baseCell: +Math.min(base.cx, base.cy).toFixed(4), area: nTop * cx * cy, topArea: nIn * top.cx * top.cy, mean: nTop ? sum / nTop : 0, rms: nTop ? Math.sqrt(sum2 / nTop) : 0,
      edgeMed: steps.length ? steps[steps.length >> 1] : 0, edgeMax: steps.length ? steps[steps.length - 1] : 0, edgeN: nB };
    g.mergeMask = mask; return g;
  }
  // the crest on each face between two cells, from the finer ground the grid was made from (as TUFLOW's levels at the sides of its cells): for each line of the finer ground across the face,
  // the highest level between the two cell middles; the face takes the median of those, so a kerb, a median strip or a bund that runs along the face holds water back, while a ridge
  // that only crosses it does not. Only where it stands above both cells (by 10 mm or more); -1e30 elsewhere. Faces next to cells in skip (earthworks, buildings) are left alone.
  function faceLevels(g, sg, skip) {
    const W = sg.W, H = sg.H, dx = sg.dx, fx = new Float32Array((W + 1) * H).fill(-1e30), fy = new Float32Array(W * (H + 1)).fill(-1e30), Z = g.Z, zb = sg.zb, act = sg.act; let nx = 0, ny = 0;
    if (!(dx >= 1.5 * Math.min(g.cx, g.cy))) return { fx, fy, n: 0, why: 'the cells are no coarser than the ground they were made from' };
    const col = x => (x - g.x0) / g.cx, row = y => (y - g.y0) / g.cy, med = A => { A.sort((a, b) => a - b); return A[(A.length - 1) >> 1]; };
    for (let j = 0; j < H; j++) { const yc = sg.y0 + j * dx, r0 = Math.max(0, Math.ceil(row(yc - dx / 2))), r1 = Math.min(g.H - 1, Math.floor(row(yc + dx / 2) - 1e-9)); if (r1 < r0) continue;
      for (let i = 1; i < W; i++) { const a = j * W + i - 1, b = a + 1; if (!act[a] || !act[b] || (skip && (skip[a] || skip[b]))) continue; const c0 = Math.max(0, Math.ceil(col(sg.x0 + (i - 1) * dx))), c1 = Math.min(g.W - 1, Math.floor(col(sg.x0 + i * dx))); if (c1 < c0) continue;
        const M = []; for (let r = r0; r <= r1; r++) { let m = -Infinity; for (let q = c0; q <= c1; q++) { const z = Z[r * g.W + q]; if (z > m) m = z; } if (m > -Infinity) M.push(m); } if (!M.length) continue;
        const v = med(M), lo = Math.max(zb[a], zb[b]); if (v > lo + 0.01) { fx[j * (W + 1) + i] = v; nx++; } } }
    for (let j = 1; j < H; j++) { const r0 = Math.max(0, Math.ceil(row(sg.y0 + (j - 1) * dx))), r1 = Math.min(g.H - 1, Math.floor(row(sg.y0 + j * dx))); if (r1 < r0) continue;
      for (let i = 0; i < W; i++) { const a = (j - 1) * W + i, b = a + W; if (!act[a] || !act[b] || (skip && (skip[a] || skip[b]))) continue; const xc = sg.x0 + i * dx, c0 = Math.max(0, Math.ceil(col(xc - dx / 2))), c1 = Math.min(g.W - 1, Math.floor(col(xc + dx / 2) - 1e-9)); if (c1 < c0) continue;
        const M = []; for (let q = c0; q <= c1; q++) { let m = -Infinity; for (let r = r0; r <= r1; r++) { const z = Z[r * g.W + q]; if (z > m) m = z; } if (m > -Infinity) M.push(m); } if (!M.length) continue;
        const v = med(M), lo = Math.max(zb[a], zb[b]); if (v > lo + 0.01) { fy[j * W + i] = v; ny++; } } }
    return { fx, fy, n: nx + ny };
  }
  // sub-grid levels (as TUFLOW's sub-grid sampling): each cell keeps the levels of the finer ground in it as four quarters (the levels at 12.5, 37.5, 62.5 and 87.5% of its area), so it
  // holds the water its low parts hold; and each face the same four levels of the ground along it (for each line of the finer ground across the face, the highest between the two cell
  // middles), so water flows through the low part of a face, a channel narrower than a cell, as deep as it stands there. Cells and faces in skip (earthworks, buildings) keep their one level.
  function subgrid(g, sg, skip) {
    const W = sg.W, H = sg.H, dx = sg.dx, N = W * H, zz = sg.zs || sg.zb, cq = new Float32Array(N * 4), fx = new Float32Array((W + 1) * H * 4).fill(-1e30), fy = new Float32Array(W * (H + 1) * 4).fill(-1e30), Z = g.Z;
    const q4 = (A, o, out) => { A.sort((a, b) => a - b); const n = A.length; for (let k = 0; k < 4; k++) out[o + k] = A[Math.min(n - 1, Math.floor((k + 0.5) * n / 4))]; };
    const col = x => (x - g.x0) / g.cx, row = y => (y - g.y0) / g.cy, fine = dx >= 1.5 * Math.min(g.cx, g.cy); let nc = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i, o = 4 * k; cq[o] = cq[o + 1] = cq[o + 2] = cq[o + 3] = zz[k]; if (!fine || !sg.act[k] || (skip && skip[k])) continue;
      const xc = sg.x0 + i * dx, yc = sg.y0 + j * dx, c0 = Math.max(0, Math.ceil(col(xc - dx / 2))), c1 = Math.min(g.W - 1, Math.floor(col(xc + dx / 2) - 1e-9)), r0 = Math.max(0, Math.ceil(row(yc - dx / 2))), r1 = Math.min(g.H - 1, Math.floor(row(yc + dx / 2) - 1e-9));
      const A = []; for (let r = r0; r <= r1; r++) for (let q = c0; q <= c1; q++) { const z = Z[r * g.W + q]; if (z === z) A.push(z); } if (A.length >= 4) { q4(A, o, cq); nc++; } }
    const face = (a, b, M, out, o) => { const lo = Math.max(zz[a], zz[b]); if (!fine || (skip && (skip[a] || skip[b])) || M.length < 2) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = lo; return; } q4(M, o, out); };
    for (let j = 0; j < H; j++) { const yc = sg.y0 + j * dx, r0 = Math.max(0, Math.ceil(row(yc - dx / 2))), r1 = Math.min(g.H - 1, Math.floor(row(yc + dx / 2) - 1e-9));
      for (let i = 1; i < W; i++) { const a = j * W + i - 1, b = a + 1; if (!sg.act[a] || !sg.act[b]) continue; const c0 = Math.max(0, Math.ceil(col(sg.x0 + (i - 1) * dx))), c1 = Math.min(g.W - 1, Math.floor(col(sg.x0 + i * dx))), M = [];
        if (fine) for (let r = r0; r <= r1; r++) { let m = -Infinity; for (let q = c0; q <= c1; q++) { const z = Z[r * g.W + q]; if (z > m) m = z; } if (m > -Infinity) M.push(m); } face(a, b, M, fx, 4 * (j * (W + 1) + i)); } }
    for (let j = 1; j < H; j++) { const r0 = Math.max(0, Math.ceil(row(sg.y0 + (j - 1) * dx))), r1 = Math.min(g.H - 1, Math.floor(row(sg.y0 + j * dx)));
      for (let i = 0; i < W; i++) { const a = (j - 1) * W + i, b = a + W; if (!sg.act[a] || !sg.act[b]) continue; const xc = sg.x0 + i * dx, c0 = Math.max(0, Math.ceil(col(xc - dx / 2))), c1 = Math.min(g.W - 1, Math.floor(col(xc + dx / 2) - 1e-9)), M = [];
        if (fine) for (let q = c0; q <= c1; q++) { let m = -Infinity; for (let r = r0; r <= r1; r++) { const z = Z[r * g.W + q]; if (z > m) m = z; } if (m > -Infinity) M.push(m); } face(a, b, M, fy, 4 * (j * W + i)); } }
    return { cq, fx, fy, n: nc, why: fine ? '' : 'the cells are no coarser than the ground they were made from' };
  }
  // the water level in a cell that holds h (its volume over its area), on its four sub-grid levels; and the depth of flow at a face whose four levels are p (from o) under water level e
  function sgEta(q, o, h) { if (!(h > 0)) return q[o]; let s = 0; for (let m = 1; m <= 4; m++) { s += q[o + m - 1]; const e = (4 * h + s) / m; if (m === 4 || e <= q[o + m]) return e; } return q[o + 3] + h; }
  function sgDepth(p, o, e) { let d = 0; for (let k = 0; k < 4; k++) { const v = e - p[o + k]; if (v > 0) d += v; } return 0.25 * d; }
  // and its conveyance: the mean of the four depths to the 5/3 (so a deep channel across part of the face carries what it would on its own)
  function sgK(p, o, e) { let k5 = 0; for (let k = 0; k < 4; k++) { const v = e - p[o + k]; if (v > 0) k5 += v * Math.cbrt(v * v); } return 0.25 * k5; }
  /* ---------- writers for GIS files (for HEC-RAS and QGIS): GeoTIFF, ESRI shapefile, the .prj for MGA, and a plain zip */
  // a GeoTIFF of one band: rows given south to north (as the grids are kept), written north to south; type 'f32' (Float32) or 'u8'; x0, y0 the south-west corner of the south-west pixel
  function writeGeoTiff(W, H, data, type, x0, y0, px, epsg, nodata) {
    const bps = type === 'u8' ? 8 : 32, bpp = bps / 8, rowB = W * bpp, rps = Math.max(1, Math.min(H, Math.floor(262144 / rowB))), ns = Math.ceil(H / rps), nd = String(nodata) + '\0';
    const keys = [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg];
    const tags = [[256, 4, [W]], [257, 4, [H]], [258, 3, [bps]], [259, 3, [1]], [262, 3, [1]], [273, 4, new Array(ns).fill(0)], [277, 3, [1]], [278, 4, [rps]], [279, 4, Array.from({ length: ns }, (_, i) => Math.min(rps, H - i * rps) * rowB)],
      [284, 3, [1]], [339, 3, [type === 'u8' ? 1 : 3]], [33550, 12, [px, px, 0]], [33922, 12, [0, 0, 0, x0, y0 + H * px, 0]], [34735, 3, keys], [42113, 2, nd]];
    const sz = t => t === 3 ? 2 : t === 4 ? 4 : t === 12 ? 8 : 1, cnt = v => typeof v === 'string' ? v.length : v.length;
    let off = 8, ifdLen = 2 + tags.length * 12 + 4; const ifdOff = off; off += ifdLen; const ext = [];
    for (const t of tags) { const n = cnt(t[2]) * sz(t[1]); if (n > 4) { if (off % 2) off++; t.off = off; off += n; } }
    if (off % 2) off++; const dataOff = off, total = dataOff + rowB * H, buf = new ArrayBuffer(total), dv = new DataView(buf), u8 = new Uint8Array(buf);
    tags[5][2] = Array.from({ length: ns }, (_, i) => dataOff + i * rps * rowB);
    u8[0] = 0x49; u8[1] = 0x49; dv.setUint16(2, 42, true); dv.setUint32(4, ifdOff, true); dv.setUint16(ifdOff, tags.length, true);
    const put = (o, t, v) => { if (typeof v === 'string') { for (let i = 0; i < v.length; i++) u8[o + i] = v.charCodeAt(i); return; } v.forEach((x, i) => { if (t === 3) dv.setUint16(o + 2 * i, x, true); else if (t === 4) dv.setUint32(o + 4 * i, x, true); else dv.setFloat64(o + 8 * i, x, true); }); };
    tags.forEach((t, i) => { const o = ifdOff + 2 + i * 12, n = cnt(t[2]); dv.setUint16(o, t[0], true); dv.setUint16(o + 2, t[1], true); dv.setUint32(o + 4, n, true); if (t.off) { dv.setUint32(o + 8, t.off, true); put(t.off, t[1], t[2]); } else put(o + 8, t[1], t[2]); });
    dv.setUint32(ifdOff + 2 + tags.length * 12, 0, true);
    for (let r = 0; r < H; r++) { const j = H - 1 - r, o = dataOff + r * rowB; if (bps === 8) u8.set(data.subarray(j * W, j * W + W), o); else for (let i = 0; i < W; i++) dv.setFloat32(o + 4 * i, data[j * W + i], true); }
    return u8;
  }
  // the .prj of an MGA zone (GDA2020 7846–7859, GDA94 28346–28359), as ESRI writes it
  function prjMGA(epsg) { const g20 = epsg >= 7800 && epsg < 7900, z = g20 ? epsg - 7800 : epsg - 28300, cm = 6 * z - 183, gn = g20 ? 'GDA2020' : 'GDA_1994';
    return 'PROJCS["' + gn + '_MGA_Zone_' + z + '",GEOGCS["GCS_' + gn + '",DATUM["D_' + gn + '",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",10000000.0],PARAMETER["Central_Meridian",' + cm.toFixed(1) + '],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]'; }
  // an ESRI shapefile: kind 'pointz', 'polylinez', 'polyline' or 'polygon'; each record { parts: [[[x, y, z], …], …], attrs: {…} }; fields [[name (≤ 10), 'C'|'N', width, decimals]]
  function writeShapefile(kind, recs, fields) {
    const T = { pointz: 11, polylinez: 13, polyline: 3, polygon: 5 }[kind], hasZ = T === 11 || T === 13, B = [Infinity, Infinity, -Infinity, -Infinity, Infinity, -Infinity];
    const bodies = recs.map(r => { const pts = [].concat(...r.parts); let b = [Infinity, Infinity, -Infinity, -Infinity, Infinity, -Infinity]; for (const p of pts) { b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1]), Math.min(b[4], p[2] || 0), Math.max(b[5], p[2] || 0)]; }
      B[0] = Math.min(B[0], b[0]); B[1] = Math.min(B[1], b[1]); B[2] = Math.max(B[2], b[2]); B[3] = Math.max(B[3], b[3]); B[4] = Math.min(B[4], b[4]); B[5] = Math.max(B[5], b[5]);
      let n; if (T === 11) n = 4 + 32; else { const np = pts.length, nparts = r.parts.length; n = 4 + 32 + 8 + 4 * nparts + 16 * np + (hasZ ? 16 + 8 * np + 16 + 8 * np : 0); }
      const u = new Uint8Array(n), d = new DataView(u.buffer); d.setInt32(0, T, true);
      if (T === 11) { const p = pts[0]; d.setFloat64(4, p[0], true); d.setFloat64(12, p[1], true); d.setFloat64(20, p[2] || 0, true); d.setFloat64(28, 0, true); return u; }
      [b[0], b[1], b[2], b[3]].forEach((v, i) => d.setFloat64(4 + 8 * i, v, true)); d.setInt32(36, r.parts.length, true); d.setInt32(40, pts.length, true); let o = 44, s = 0;
      for (const P of r.parts) { d.setInt32(o, s, true); o += 4; s += P.length; } for (const p of pts) { d.setFloat64(o, p[0], true); d.setFloat64(o + 8, p[1], true); o += 16; }
      if (hasZ) { d.setFloat64(o, b[4], true); d.setFloat64(o + 8, b[5], true); o += 16; for (const p of pts) { d.setFloat64(o, p[2] || 0, true); o += 8; } d.setFloat64(o, 0, true); d.setFloat64(o + 8, 0, true); o += 16; for (let i = 0; i < pts.length; i++) { d.setFloat64(o, 0, true); o += 8; } }
      return u; });
    const hdr = (len) => { const u = new Uint8Array(100), d = new DataView(u.buffer); d.setInt32(0, 9994, false); d.setInt32(24, len / 2, false); d.setInt32(28, 1000, true); d.setInt32(32, T, true); const bb = recs.length ? B : [0, 0, 0, 0, 0, 0]; [bb[0], bb[1], bb[2], bb[3], hasZ ? bb[4] : 0, hasZ ? bb[5] : 0, 0, 0].forEach((v, i) => d.setFloat64(36 + 8 * i, v, true)); return u; };
    const shpLen = 100 + bodies.reduce((a, u) => a + 8 + u.length, 0), shp = new Uint8Array(shpLen), shx = new Uint8Array(100 + 8 * recs.length), dx = new DataView(shx.buffer), ds = new DataView(shp.buffer);
    shp.set(hdr(shpLen), 0); shx.set(hdr(shx.length), 0); let o = 100;
    bodies.forEach((u, i) => { ds.setInt32(o, i + 1, false); ds.setInt32(o + 4, u.length / 2, false); shp.set(u, o + 8); dx.setInt32(100 + 8 * i, o / 2, false); dx.setInt32(104 + 8 * i, u.length / 2, false); o += 8 + u.length; });
    // the attributes (dBASE III)
    const F = fields.map(f => ({ n: f[0].slice(0, 10), t: f[1], w: f[2], dec: f[3] || 0 })), recLen = 1 + F.reduce((a, f) => a + f.w, 0), hl = 32 + 32 * F.length + 1, dbf = new Uint8Array(hl + recLen * recs.length + 1), dd = new DataView(dbf.buffer), now = new Date();
    dbf[0] = 3; dbf[1] = now.getFullYear() - 1900; dbf[2] = now.getMonth() + 1; dbf[3] = now.getDate(); dd.setUint32(4, recs.length, true); dd.setUint16(8, hl, true); dd.setUint16(10, recLen, true); dbf[29] = 0x57;
    F.forEach((f, i) => { const o2 = 32 + 32 * i; for (let k = 0; k < f.n.length; k++) dbf[o2 + k] = f.n.charCodeAt(k); dbf[o2 + 11] = f.t.charCodeAt(0); dbf[o2 + 16] = f.w; dbf[o2 + 17] = f.dec; }); dbf[hl - 1] = 0x0d;
    recs.forEach((r, i) => { let o2 = hl + i * recLen; dbf[o2++] = 0x20; for (const f of F) { let v = r.attrs[f.n]; let s2;
        if (f.t === 'N') { s2 = v == null || !isFinite(v) ? '' : (+v).toFixed(f.dec); if (s2.length > f.w) s2 = s2.slice(0, f.w); s2 = s2.padStart(f.w, ' '); } else { s2 = String(v == null ? '' : v).replace(/[^\x20-\x7e]/g, '?').slice(0, f.w).padEnd(f.w, ' '); }
        for (let k = 0; k < f.w; k++) dbf[o2 + k] = s2.charCodeAt(k); o2 += f.w; } });
    dbf[dbf.length - 1] = 0x1a; return { shp, shx, dbf };
  }
  // a zip of the files, stored (no compression): [{ name, data: Uint8Array | string }]
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = u => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC_T[(c ^ u[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zipFiles(files) {
    const enc = s => typeof s === 'string' ? new TextEncoder().encode(s) : s, L = files.map(f => ({ name: new TextEncoder().encode(f.name), data: enc(f.data) })), parts = [], cen = []; let off = 0;
    const d0 = new Date(), dt = ((d0.getHours() << 11) | (d0.getMinutes() << 5) | (d0.getSeconds() >> 1)), dd = (((d0.getFullYear() - 1980) << 9) | ((d0.getMonth() + 1) << 5) | d0.getDate());
    for (const f of L) { const c = crc32(f.data), h = new Uint8Array(30 + f.name.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, 0, true); v.setUint16(10, dt, true); v.setUint16(12, dd, true); v.setUint32(14, c, true); v.setUint32(18, f.data.length, true); v.setUint32(22, f.data.length, true); v.setUint16(26, f.name.length, true); h.set(f.name, 30);
      const ce = new Uint8Array(46 + f.name.length), w = new DataView(ce.buffer); w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true); w.setUint16(12, dt, true); w.setUint16(14, dd, true); w.setUint32(16, c, true); w.setUint32(20, f.data.length, true); w.setUint32(24, f.data.length, true); w.setUint16(28, f.name.length, true); w.setUint32(42, off, true); ce.set(f.name, 46);
      parts.push(h, f.data); cen.push(ce); off += h.length + f.data.length; }
    const cs = cen.reduce((a, u) => a + u.length, 0), end = new Uint8Array(22), e = new DataView(end.buffer); e.setUint32(0, 0x06054b50, true); e.setUint16(8, L.length, true); e.setUint16(10, L.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
    const out = new Uint8Array(off + cs + 22); let o = 0; for (const u of parts.concat(cen, [end])) { out.set(u, o); o += u.length; } return out;
  }
  // rings of a mask (cells set to 1) as map coordinates, outer rings clockwise and holes anticlockwise (as shapefiles want); sg gives the grid
  function maskPolys(M, W, H, x0, y0, dx) {
    const R = maskRings(M, W, H).map(r => r.map(q => [x0 + (q[0] - 0.5) * dx, y0 + (q[1] - 0.5) * dx])), area = r => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
    if (!R.length) return []; const big = R.reduce((b, r) => Math.abs(area(r)) > Math.abs(area(b)) ? r : b, R[0]), flip = area(big) > 0;   // (the largest is an outer ring: make it clockwise, and every ring with it)
    // a ring that passes through the same corner twice (cells touching only at a corner) is split there into rings that do not touch themselves, as GIS wants them
    const split = r => { const pts = r.slice(); if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop(); const out = [], st = [], at = new Map(), k = p => p[0].toFixed(4) + ',' + p[1].toFixed(4);
      for (const p of pts) { const kk = k(p); if (at.has(kk)) { const i = at.get(kk), loop = st.splice(i + 1); for (const q of loop) at.delete(k(q)); out.push([p].concat(loop)); } else { at.set(kk, st.length); st.push(p); } }
      if (st.length >= 3) out.push(st); return out.filter(q => q.length >= 3); };
    return [].concat(...R.map(r => split(flip ? r.slice().reverse() : r.slice()))).map(o => { o.push(o[0].slice()); return o; });
  }
  // the crests the solver sees on the faces: the higher of a check dam's crest and the ground's own (either may be missing)
  function mergeFaces(a, b) { if (!a) return b || null; if (!b) return a; const o = new Float32Array(a.length); for (let k = 0; k < a.length; k++) o[k] = a[k] > b[k] ? a[k] : b[k]; return o; }
  // the edge cells that let water out, for an outflow boundary on the low part of the edge only: every edge cell whose ground is within tol of the lowest edge cell
  function lowEdge(sg, tol) {
    const W = sg.W, H = sg.H, act = sg.act, z = sg.zs || sg.zb, m = new Uint8Array(W * H), edge = k => { const i = k % W, j = (k / W) | 0; return i === 0 || j === 0 || i === W - 1 || j === H - 1 || !act[k - 1] || !act[k + 1] || !act[k - W] || !act[k + W]; };
    let lo = Infinity; for (let k = 0; k < W * H; k++) if (act[k] && edge(k) && z[k] < lo) lo = z[k]; let n = 0; for (let k = 0; k < W * H; k++) if (act[k] && edge(k) && z[k] <= lo + tol) { m[k] = 1; n++; } return { mask: m, n, lo };
  }
  function makeSimGrid(g, dx) {
    const xmin = g.x0 - g.cx / 2, ymin = g.y0 - g.cy / 2, wid = g.W * g.cx, hei = g.H * g.cy;
    const W = Math.max(3, Math.floor(wid / dx + 1e-6)), H = Math.max(3, Math.floor(hei / dx + 1e-6)), N = W * H, zb = new Float32Array(N).fill(NaN), x0 = xmin + dx / 2, y0 = ymin + dx / 2;
    if (dx > Math.min(g.cx, g.cy) * 1.2) {   // coarser than the surface: the mean of the levels that fall in each cell
      const sum = new Float64Array(N), cnt = new Uint32Array(N), Z = g.Z;
      for (let j = 0; j < g.H; j++) { const sj = Math.floor((g.y0 + j * g.cy - ymin) / dx); if (sj < 0 || sj >= H) continue; for (let i = 0; i < g.W; i++) { const z = Z[j * g.W + i]; if (z !== z) continue; const si = Math.floor((g.x0 + i * g.cx - xmin) / dx); if (si < 0 || si >= W) continue; sum[sj * W + si] += z; cnt[sj * W + si]++; } }
      for (let k = 0; k < N; k++) if (cnt[k]) zb[k] = sum[k] / cnt[k];
    } else for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) zb[j * W + i] = gridAt(g, x0 + i * dx, y0 + j * dx);
    const act = new Uint8Array(N); let nAct = 0, lo = Infinity, hi = -Infinity;
    for (let k = 0; k < N; k++) { const z = zb[k]; if (z === z) { act[k] = 1; nAct++; if (z < lo) lo = z; if (z > hi) hi = z; } }
    return { W, H, dx, x0, y0, zb, act, nAct, zmin: lo, zmax: hi, epsg: g.epsg || null };
  }
  // buildings: every cell whose middle is inside an outline is lifted by the building height, so flow has to go round it and the rain that lands on it runs off its edges.
  // list: [{ rings: [[[x, y], …], …] }] (even–odd, so a courtyard stays open); skip: a Set of cells to leave alone (a pit sits there).
  // The ground itself (sg.zb) is left as it is: the lifted levels come back as zs, for the solver only.
  // list: [{ ring | rings, h (its own height, else the general one), ucr (the clear height of an undercroft: the building stands off the ground, and water passes beneath up to that height) }]
  // Returns { zs (the bed with the buildings on it), mask (1 solid, 2 undercroft), n, nu (cells of each), nb, id (the building of each cell, -1 none), top (roof level, for pointing at one), uc (clear height by cell, or null) }
  function raiseBuildings(sg, list, h, skip) {
    const W = sg.W, H = sg.H, dx = sg.dx, zs = new Float32Array(sg.zb), top = new Float32Array(sg.zb), mask = new Uint8Array(W * H), id = new Int32Array(W * H).fill(-1); let n = 0, nb = 0, nu = 0, uc = null, bi = -1;
    for (const b of list || []) {
      bi++; const hb = b.h > 0 ? +b.h : h; if (!(hb > 0)) continue; const cl = b.ucr > 0 ? Math.min(+b.ucr, Math.max(0.1, hb - 0.2)) : 0;
      const rings = b.rings || (b.ring ? [b.ring] : []); let y0 = Infinity, y1 = -Infinity, got = 0; for (const r of rings) for (const p of r) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
      for (let j = Math.max(0, Math.ceil((y0 - sg.y0) / dx)), j1 = Math.min(H - 1, Math.floor((y1 - sg.y0) / dx)); j <= j1; j++) {
        const y = sg.y0 + j * dx + 1e-7, xs = [];
        for (const r of rings) for (let i = 0, k = r.length - 1; i < r.length; k = i++) { const a = r[i], c = r[k]; if ((a[1] > y) !== (c[1] > y)) xs.push(a[0] + (y - a[1]) / (c[1] - a[1]) * (c[0] - a[0])); }
        xs.sort((a, c) => a - c);
        for (let s = 0; s + 1 < xs.length; s += 2) for (let i = Math.max(0, Math.ceil((xs[s] - sg.x0) / dx)), i1 = Math.min(W - 1, Math.floor((xs[s + 1] - sg.x0) / dx)); i <= i1; i++) { const k = j * W + i; if (!sg.act[k] || mask[k]) continue; id[k] = bi; top[k] = sg.zb[k] + hb; got++;
          if (cl) { mask[k] = 2; if (!uc) uc = new Float32Array(W * H); uc[k] = cl; nu++; } else if (!(skip && skip.has(k))) { mask[k] = 1; zs[k] = sg.zb[k] + hb; n++; } }
      }
      if (got) nb++;
    }
    return { zs, mask, n, nu, nb, id, top, uc };
  }
  // an undercroft: the opening on every face of a cell under the building reaches no higher than the soffit (the ground there plus the clear height).
  // Returns { ux, uy }: the soffit level by face (far above everything where there is none), or nulls with no undercroft
  function underFaces(sg, zb, uc) {
    if (!uc) return { ux: null, uy: null }; const W = sg.W, H = sg.H, ux = new Float32Array((W + 1) * H).fill(1e30), uy = new Float32Array(W * (H + 1)).fill(1e30);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i, cl = uc[k]; if (!(cl > 0)) continue; const s = zb[k] + cl, fx = j * (W + 1) + i;
      if (s < ux[fx]) ux[fx] = s; if (s < ux[fx + 1]) ux[fx + 1] = s; if (s < uy[k]) uy[k] = s; if (s < uy[k + W]) uy[k + W] = s; }
    return { ux, uy };
  }
  // check dams: a line across a flow path with a level crest, a set height above the lowest ground it crosses. The faces it runs across get that crest level:
  // water builds up behind it and passes over as over a weir (1.7 H^1.5 a metre), and where the ground stands above the crest the dam does nothing.
  // dams: [{ pts, h }]. Returns { sx, sy (crest level by face, or null with no dams), per: [{ crest, low, faces }] }
  function damFaces(sg, dams) {
    const W = sg.W, H = sg.H, zb = sg.zb, per = []; let sx = null, sy = null;
    for (const d of dams || []) { const f = wallFaces(sg, [d]), hh = Math.max(0.05, +d.h || 0.5); let low = Infinity;
      for (const k of f.wx) { const i = k % (W + 1), j = (k / (W + 1)) | 0, z = Math.max(zb[j * W + i - 1], zb[j * W + i]); if (z < low) low = z; } for (const k of f.wy) { const z = Math.max(zb[k - W], zb[k]); if (z < low) low = z; }
      if (!(low < Infinity)) { per.push({ crest: null, low: null, faces: 0 }); continue; } const crest = low + hh; if (!sx) { sx = new Float32Array((W + 1) * H).fill(-1e30); sy = new Float32Array(W * (H + 1)).fill(-1e30); }
      for (const k of f.wx) if (crest > sx[k]) sx[k] = crest; for (const k of f.wy) if (crest > sy[k]) sy[k] = crest; per.push({ crest, low, faces: f.wx.length + f.wy.length }); }
    return { sx, sy, per };
  }
  /* ---------- earthworks: pads as Sandpit makes them (an outline with a level at each corner and a batter slope), and a design surface laid over the ground */
  function earclip(P) {   // a plain outline cut into triangles: [[i, j, k], …]
    const n = P.length, T = [], Q = []; if (n < 3) return T; let A = 0; for (let i = 0, j = n - 1; i < n; j = i++) A += P[j][0] * P[i][1] - P[i][0] * P[j][1];
    for (let i = 0; i < n; i++) Q.push(A > 0 ? i : n - 1 - i); const cr = (a, b, c) => (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[b][1] - P[a][1]) * (P[c][0] - P[a][0]); let guard = 0;
    while (Q.length > 3 && guard++ < 4000) { let cut = -1, flat = 0, fv = Infinity;
      for (let i = 0; i < Q.length && cut < 0; i++) { const a = Q[(i + Q.length - 1) % Q.length], b = Q[i], c = Q[(i + 1) % Q.length], k = cr(a, b, c); if (Math.abs(k) < fv) { fv = Math.abs(k); flat = i; } if (k <= 1e-9) continue; let ok = true;
        for (const p of Q) { if (p === a || p === b || p === c) continue; if (cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0) { ok = false; break; } } if (ok) cut = i; }
      if (cut < 0) { Q.splice(flat, 1); continue; } T.push([Q[(cut + Q.length - 1) % Q.length], Q[cut], Q[(cut + 1) % Q.length]]); Q.splice(cut, 1); }
    if (Q.length === 3) T.push([Q[0], Q[1], Q[2]]); return T;
  }
  // the level at each corner of a pad: the ones that are set, and the others read between their neighbours round the outline (as Sandpit does)
  function padLevels(s) {
    const n = s.pts.length, z = Array.isArray(s.z) ? s.z.slice(0, n) : []; while (z.length < n) z.push(null); const known = z.map(v => v != null && v !== '' && isFinite(+v)); if (!known.some(Boolean)) return z.map(() => +s.zc || 0);
    return z.map((v, i) => { if (known[i]) return +v; let a = i, b = i, da = 0, db = 0; do { a = (a + n - 1) % n; da++; } while (!known[a]); do { b = (b + 1) % n; db++; } while (!known[b]); return +z[a] + (+z[b] - +z[a]) * da / (da + db); });
  }
  const polyArea = P => { let a = 0; for (let i = 0, j = P.length - 1; i < P.length; j = i++) a += (P[j][0] + P[i][0]) * (P[j][1] - P[i][1]); return Math.abs(a / 2); };
  // the ground with the pads on it. Inside a pad: the planes between its corner levels. Outside: a batter at 1 in N from the nearest point of its edge, down to the ground (fill)
  // or up to it (cut), for as far as the batter stays clear of the ground on the way out. base: the levels to build on (left as they are). pads: [{ pts, z, bat }].
  // Returns { z, mask (1 pad, 2 batter), cut, fill (m³), per: [{ area, cut, fill, lo, hi }] }
  // the earthworks as they are drawn: the same pads, worked on a fine lattice (about 0.25 m) from the ground read between the cells, so the top, its edge and the
  // batters show smooth; the water still runs on the grid (applyPads). Returns the lattice: levels Z, F (0 ground, 1 pad top, 2 batter) and the ground G
  // the surface types, laid on the grid finer than its cells (up to 4 × 4 samples a cell, no finer than 1 m), so a cell can be part road and part lawn:
  // feats [{ c (a type, 1–255), r (its rank: higher is laid over lower), t ('poly' | 'line'), w (a line's width, m), g (rings or lines, in the grid's metres) }]
  function roughRaster(sg, feats) {
    const W = sg.W, H = sg.H, dx = sg.dx; let f = Math.min(4, Math.max(1, Math.ceil(dx / 1 - 1e-9))); while (f > 1 && W * H * f * f > 3.2e7) f--;
    const W2 = W * f, H2 = H * f, s = dx / f, X0 = sg.x0 - dx / 2 + s / 2, Y0 = sg.y0 - dx / 2 + s / 2, C = new Uint8Array(W2 * H2);
    const L = feats.filter(q => q && q.c > 0 && q.g && q.g.length).map((q, i) => ({ q, i })).sort((a, b) => (a.q.r || 0) - (b.q.r || 0) || a.i - b.i);
    for (const { q } of L) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const R of q.g) for (const p of R) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
      const hw = q.t === 'line' ? Math.max((q.w || 1) / 2, s * 0.5) : 0; x0 -= hw; y0 -= hw; x1 += hw; y1 += hw;
      const i0 = Math.max(0, Math.ceil((x0 - X0) / s)), i1 = Math.min(W2 - 1, Math.floor((x1 - X0) / s)), j0 = Math.max(0, Math.ceil((y0 - Y0) / s)), j1 = Math.min(H2 - 1, Math.floor((y1 - Y0) / s)); if (i0 > i1 || j0 > j1) continue;
      if (q.t === 'line') { const h2 = hw * hw;
        for (const P of q.g) for (let k = 0; k + 1 < P.length; k++) { const a = P[k], b = P[k + 1], vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1e-12;
          const ia = Math.max(i0, Math.ceil((Math.min(a[0], b[0]) - hw - X0) / s)), ib = Math.min(i1, Math.floor((Math.max(a[0], b[0]) + hw - X0) / s)), ja = Math.max(j0, Math.ceil((Math.min(a[1], b[1]) - hw - Y0) / s)), jb = Math.min(j1, Math.floor((Math.max(a[1], b[1]) + hw - Y0) / s));
          for (let j = ja; j <= jb; j++) { const y = Y0 + j * s; for (let i = ia; i <= ib; i++) { const x = X0 + i * s, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / L2)), ex = x - a[0] - t * vx, ey = y - a[1] - t * vy; if (ex * ex + ey * ey <= h2) C[j * W2 + i] = q.c; } } }
        continue; }
      const E = []; for (const R of q.g) for (let k = 0; k < R.length; k++) { const a = R[k], b = R[(k + 1) % R.length]; if (a[1] !== b[1]) E.push(a[0], a[1], b[0], b[1]); }   // (rings closed or not; holes and islands by even-odd)
      const xs = []; for (let j = j0; j <= j1; j++) { const y = Y0 + j * s; xs.length = 0; for (let e = 0; e < E.length; e += 4) { const ay = E[e + 1], by = E[e + 3]; if ((ay > y) !== (by > y)) xs.push(E[e] + (y - ay) / (by - ay) * (E[e + 2] - E[e])); }
        if (xs.length < 2) continue; xs.sort((a, b) => a - b); for (let m = 0; m + 1 < xs.length; m += 2) { const ia = Math.max(i0, Math.ceil((xs[m] - X0) / s)), ib = Math.min(i1, Math.floor((xs[m + 1] - X0) / s)); for (let i = ia; i <= ib; i++) C[j * W2 + i] = q.c; } }
    }
    return { f, W2, H2, s, C };
  }
  // each cell's n from the surface types under it: the mean of its samples' n (a type with no n, or none, takes n0); and how much of each type is in the model (m²)
  // each cell's n (the mean of the types under it) and, when fOf is given, its impervious fraction (the same mean, of each type's fraction; f0 where a type has none)
  function roughCells(sg, R, nOf, n0, fOf, f0) { const W = sg.W, H = sg.H, f = R.f, W2 = R.W2, C = R.C, out = new Float32Array(W * H), fo = fOf ? new Float32Array(W * H) : null, area = {}, a1 = R.s * R.s, ff = f * f, nv = new Float32Array(256), fv = new Float32Array(256);
    for (let c = 0; c < 256; c++) { const v = nOf(c); nv[c] = v > 0 ? v : n0; if (fOf) { const u = fOf(c); fv[c] = u != null && u >= 0 ? Math.min(1, u) : f0; } }
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (sg.act && !sg.act[k]) { out[k] = n0; if (fo) fo[k] = f0; continue; } let t = 0, u = 0; for (let b = 0; b < f; b++) { const r0 = (j * f + b) * W2 + i * f; for (let a = 0; a < f; a++) { const c = C[r0 + a]; t += nv[c]; u += fv[c]; area[c] = (area[c] || 0) + a1; } } out[k] = t / ff; if (fo) fo[k] = u / ff; }
    return { n: out, fi: fo, area }; }
  function padSurface(sg, base, pads, res) {
    const ps = (pads || []).filter(p => p.pts && p.pts.length >= 3); if (!ps.length) return null; const dx = sg.dx, W = sg.W, H = sg.H, act = sg.act;
    const gAt = (x, y) => { const fx = (x - sg.x0) / dx, fy = (y - sg.y0) / dx, i = Math.floor(fx), j = Math.floor(fy); if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) { const a = Math.round(fx), b = Math.round(fy); return a >= 0 && b >= 0 && a < W && b < H && act[b * W + a] ? base[b * W + a] : NaN; }
      const k = j * W + i, tx = fx - i, ty = fy - j; if (!(act[k] && act[k + 1] && act[k + W] && act[k + W + 1])) { const a = Math.round(fx), b = Math.round(fy), q = b * W + a; return act[q] ? base[q] : NaN; } return (base[k] * (1 - tx) + base[k + 1] * tx) * (1 - ty) + (base[k + W] * (1 - tx) + base[k + W + 1] * tx) * ty; };
    const P2 = ps.map(p => { const P = p.pts, n = P.length, Z = padLevels(p), T = earclip(P), N = Math.min(50, Math.max(0.2, +p.bat || 2)); let dz = 0; P.forEach((q, i) => { const e = gAt(q[0], q[1]); if (e === e) dz = Math.max(dz, Math.abs(Z[i] - e)); });
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of P) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); } const R = Math.min(150, N * (dz + 2) + 2 * dx); return { P, n, Z, T, N, R, box: [x0 - R, y0 - R, x1 + R, y1 + R] }; });
    let X0 = Math.min(...P2.map(q => q.box[0])), Y0 = Math.min(...P2.map(q => q.box[1])), X1 = Math.max(...P2.map(q => q.box[2])), Y1 = Math.max(...P2.map(q => q.box[3]));
    X0 = Math.max(X0, sg.x0); Y0 = Math.max(Y0, sg.y0); X1 = Math.min(X1, sg.x0 + (W - 1) * dx); Y1 = Math.min(Y1, sg.y0 + (H - 1) * dx); if (!(X1 > X0 && Y1 > Y0)) return null;
    let d = res || Math.min(0.25, dx / 2); while (((X1 - X0) / d + 1) * ((Y1 - Y0) / d + 1) > 1.6e6) d *= 1.25; const LW = Math.floor((X1 - X0) / d) + 1, LH = Math.floor((Y1 - Y0) / d) + 1, NL = LW * LH, Z = new Float32Array(NL), G = new Float32Array(NL), F = new Uint8Array(NL), SD = new Float32Array(NL).fill(1e4), SC = new Float32Array(NL).fill(-1e4);
    for (let j = 0; j < LH; j++) for (let i = 0; i < LW; i++) { const k = j * LW + i, x = X0 + i * d, y = Y0 + j * d, g = gAt(x, y); G[k] = Z[k] = g; }
    for (const Q of P2) { const { P, n, Z: ZZ, T, N, R } = Q, i0 = Math.max(0, Math.floor((Q.box[0] - X0) / d)), i1 = Math.min(LW - 1, Math.ceil((Q.box[2] - X0) / d)), j0 = Math.max(0, Math.floor((Q.box[1] - Y0) / d)), j1 = Math.min(LH - 1, Math.ceil((Q.box[3] - Y0) / d));
      const inside = (x, y) => { let c = false; for (let i = 0, j = n - 1; i < n; j = i++) { const a = P[i], q = P[j]; if ((a[1] > y) !== (q[1] > y) && x < (q[0] - a[0]) * (y - a[1]) / (q[1] - a[1]) + a[0]) c = !c; } return c; };
      const level = (x, y) => { for (const [a1, b1, c1] of T) { const a = P[a1], b = P[b1], c = P[c1], dd = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(dd) < 1e-12) continue; const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / dd, l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / dd, l3 = 1 - l1 - l2; if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return l1 * ZZ[a1] + l2 * ZZ[b1] + l3 * ZZ[c1]; } return ZZ.reduce((a, v) => a + v, 0) / n; };
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * LW + i, x = X0 + i * d, y = Y0 + j * d, g = Z[k]; if (!(g === g)) continue;
        let bd = Infinity, bz = 0; for (let e = 0; e < n; e++) { const a = P[e], b = P[(e + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey || 1e-12, t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / L2)), dd = Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t); if (dd < bd) { bd = dd; bz = ZZ[e] + (ZZ[(e + 1) % n] - ZZ[e]) * t; } }
        if (inside(x, y)) { Z[k] = level(x, y); F[k] = 1; SD[k] = Math.min(SD[k], -bd); SC[k] = 10; continue; } SD[k] = Math.min(SD[k], bd); if (F[k] === 1) continue;
        if (bd > R) continue; const zf = bz - bd / N, zc = bz + bd / N; SC[k] = Math.max(SC[k], zf - g, g - zc); if (g < zf - 1e-4) { Z[k] = zf; F[k] = 2; } else if (g > zc + 1e-4) { Z[k] = zc; F[k] = 2; } } }
    return { x0: X0, y0: Y0, d, W: LW, H: LH, Z, G, F, SD, SC };   // SD: signed distance to the nearest pad's edge (inside < 0), SC: how far the ground is moved (> 0) or how far it is from being moved (< 0): their zeros are the pad edge and the toe of the batters
  }
  function applyPads(sg, base, pads) {
    const W = sg.W, H = sg.H, dx = sg.dx, act = sg.act, A = dx * dx, z = new Float32Array(base), mask = new Uint8Array(W * H), per = []; let cut = 0, fill = 0;
    const at = (g, x, y) => { const i = Math.round((x - sg.x0) / dx), j = Math.round((y - sg.y0) / dx); return i < 0 || j < 0 || i >= W || j >= H || !act[j * W + i] ? NaN : g[j * W + i]; };
    for (const p of pads || []) {
      const P = p.pts, n = P ? P.length : 0; if (n < 3) { per.push({ area: 0, cut: 0, fill: 0 }); continue; } const Z = padLevels(p), T = earclip(P), N = Math.min(50, Math.max(0.2, +p.bat || 2)), g0 = new Float32Array(z); let dz = 0, pc = 0, pf = 0;
      P.forEach((q, i) => { const e = at(g0, q[0], q[1]); if (e === e) dz = Math.max(dz, Math.abs(Z[i] - e)); }); const R = Math.min(150, N * (dz + 2) + 2 * dx);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of P) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      const i0 = Math.max(0, Math.floor((x0 - R - sg.x0) / dx)), i1 = Math.min(W - 1, Math.ceil((x1 + R - sg.x0) / dx)), j0 = Math.max(0, Math.floor((y0 - R - sg.y0) / dx)), j1 = Math.min(H - 1, Math.ceil((y1 + R - sg.y0) / dx));
      const inside = (x, y) => { let c = false; for (let i = 0, j = n - 1; i < n; j = i++) { const a = P[i], q = P[j]; if ((a[1] > y) !== (q[1] > y) && x < (q[0] - a[0]) * (y - a[1]) / (q[1] - a[1]) + a[0]) c = !c; } return c; };
      const level = (x, y) => { for (const [i, j, k] of T) { const a = P[i], b = P[j], c = P[k], d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(d) < 1e-12) continue; const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d, l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d, l3 = 1 - l1 - l2; if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * Z[i] + l2 * Z[j] + l3 * Z[k]; } return Z.reduce((a, v) => a + v, 0) / n; };
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * W + i; if (!act[k]) continue; const x = sg.x0 + i * dx, y = sg.y0 + j * dx, g = g0[k]; let zn;
        if (inside(x, y)) { zn = level(x, y); mask[k] = 1; }
        else { if (mask[k] === 1) continue; let bd = Infinity, bz = 0, bx = 0, by = 0;
          for (let e = 0; e < n; e++) { const a = P[e], b = P[(e + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey || 1e-12, t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / L2)), px = a[0] + ex * t, py = a[1] + ey * t, d = Math.hypot(x - px, y - py); if (d < bd) { bd = d; bz = Z[e] + (Z[(e + 1) % n] - Z[e]) * t; bx = px; by = py; } }
          if (bd > R) continue; const zf = bz - bd / N, zc = bz + bd / N, sgn = g < zf - 1e-4 ? 1 : g > zc + 1e-4 ? -1 : 0; if (!sgn) continue;
          let clear = true; for (let m = Math.floor(bd / dx) - 1; m >= 1 && clear; m--) { const f = m * dx / bd, e = at(g0, bx + (x - bx) * f, by + (y - by) * f), d = bd * f; if (e === e && (sgn > 0 ? e >= bz - d / N : e <= bz + d / N)) clear = false; }   // (the batter has to be clear of the ground all the way out from the edge)
          if (!clear) continue; zn = sgn > 0 ? zf : zc; if (!mask[k]) mask[k] = 2; }
        const d = zn - g; if (d > 0) pf += d * A; else pc -= d * A; z[k] = zn; }
      cut += pc; fill += pf; per.push({ area: polyArea(P), cut: pc, fill: pf, lo: Math.min(...Z), hi: Math.max(...Z) });
    }
    return { z, mask, cut, fill, per };
  }
  // a design surface laid over the ground: wherever it has a level, that is the new ground. Returns { z, mask, cut, fill, n }
  function applySurface(sg, base, g) {
    const W = sg.W, H = sg.H, dx = sg.dx, A = dx * dx, z = new Float32Array(base), mask = new Uint8Array(W * H); let cut = 0, fill = 0, n = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (!sg.act[k]) continue; const v = gridAt(g, sg.x0 + i * dx, sg.y0 + j * dx); if (!(v === v)) continue; const d = v - z[k]; if (d > 0) fill += d * A; else cut -= d * A; z[k] = v; mask[k] = 1; n++; }
    return { z, mask, cut, fill, n };
  }
  // walls: the faces between cells that a wall line runs across. A face is shut when the line joining the two cell middles crosses the wall, so no way round is left open
  // between one side and the other (a wall takes up no room of its own). walls: [{ pts: [[x, y], …] }]. Returns the face numbers the solver uses: wx east–west faces, wy north–south.
  function wallFaces(sg, walls) {
    const W = sg.W, H = sg.H, dx = sg.dx, act = sg.act, X = new Set(), Y = new Set();
    for (const w of walls || []) { const P = w.pts || w; for (let s = 0; s + 1 < P.length; s++) {
      // (nudged by a hair, so a wall never runs exactly through the middle of a cell and leaves it joined to both sides)
      const ax = (P[s][0] - sg.x0) / dx + 1.3e-6, ay = (P[s][1] - sg.y0) / dx + 2.9e-6, bx = (P[s + 1][0] - sg.x0) / dx + 1.3e-6, by = (P[s + 1][1] - sg.y0) / dx + 2.9e-6;
      if (ay !== by) for (let j = Math.max(0, Math.ceil(Math.min(ay, by))), j1 = Math.min(H - 1, Math.floor(Math.max(ay, by))); j <= j1; j++) { const i = Math.floor(ax + (j - ay) / (by - ay) * (bx - ax)) + 1; if (i >= 1 && i <= W - 1 && act[j * W + i - 1] && act[j * W + i]) X.add(j * (W + 1) + i); }
      if (ax !== bx) for (let i = Math.max(0, Math.ceil(Math.min(ax, bx))), i1 = Math.min(W - 1, Math.floor(Math.max(ax, bx))); i <= i1; i++) { const j = Math.floor(ay + (i - ax) / (bx - ax) * (by - ay)) + 1; if (j >= 1 && j <= H - 1 && act[(j - 1) * W + i] && act[j * W + i]) Y.add(j * W + i); }
    } }
    return { wx: Int32Array.from(X), wy: Int32Array.from(Y) };
  }

  // a flow gauge: the faces between cells that its line crosses, each with the sense in which a flow across it counts (+1: from the left of the line,
  // as drawn, to its right), and the cells either side. Returns { fx, sx, fy, sy, cells, lo (the mean ground on the left less that on the right) }
  function gaugeFaces(sg, pts) {
    const W = sg.W, H = sg.H, dx = sg.dx, act = sg.act, X = new Map(), Y = new Map(), cells = new Set(); let zl = 0, nl = 0, zr = 0, nr = 0;
    for (let s = 0; s + 1 < pts.length; s++) {
      const ax = (pts[s][0] - sg.x0) / dx + 1.3e-6, ay = (pts[s][1] - sg.y0) / dx + 2.9e-6, bx = (pts[s + 1][0] - sg.x0) / dx + 1.3e-6, by = (pts[s + 1][1] - sg.y0) / dx + 2.9e-6, up = by > ay ? 1 : -1, east = bx > ax ? 1 : -1;
      if (ay !== by) for (let j = Math.max(0, Math.ceil(Math.min(ay, by))), j1 = Math.min(H - 1, Math.floor(Math.max(ay, by))); j <= j1; j++) { const i = Math.floor(ax + (j - ay) / (by - ay) * (bx - ax)) + 1, f = j * (W + 1) + i; if (i >= 1 && i <= W - 1 && act[j * W + i - 1] && act[j * W + i] && !X.has(f)) { X.set(f, up); cells.add(j * W + i - 1); cells.add(j * W + i); const L = up > 0 ? j * W + i - 1 : j * W + i, R = up > 0 ? j * W + i : j * W + i - 1; zl += sg.zb[L]; nl++; zr += sg.zb[R]; nr++; } }
      if (ax !== bx) for (let i = Math.max(0, Math.ceil(Math.min(ax, bx))), i1 = Math.min(W - 1, Math.floor(Math.max(ax, bx))); i <= i1; i++) { const j = Math.floor(ay + (i - ax) / (bx - ax) * (by - ay)) + 1, f = j * W + i; if (j >= 1 && j <= H - 1 && act[(j - 1) * W + i] && act[j * W + i] && !Y.has(f)) { Y.set(f, -east); cells.add((j - 1) * W + i); cells.add(j * W + i); const L = east > 0 ? j * W + i : (j - 1) * W + i, R = east > 0 ? (j - 1) * W + i : j * W + i; zl += sg.zb[L]; nl++; zr += sg.zb[R]; nr++; } }
    }
    return { fx: Int32Array.from(X.keys()), sx: Float32Array.from(X.values()), fy: Int32Array.from(Y.keys()), sy: Float32Array.from(Y.values()), cells: Int32Array.from(cells), lo: nl && nr ? zl / nl - zr / nr : 0 };
  }

  /* ================================================================ rainfall */
  // BoM 2016 design rainfall depths (mm) for Brisbane CBD, 27.4698°S 153.0251°E (nearest grid cell 27.4625°S 153.0375°E)
  const BRIS_D = [[1, 2.63, 2.98, 4.06, 4.78, 5.49, 6.41, 7.10], [2, 4.37, 4.95, 6.80, 8.08, 9.33, 11.0, 12.3], [3, 6.16, 6.97, 9.55, 11.3, 13.1, 15.4, 17.1], [4, 7.83, 8.87, 12.1, 14.3, 16.5, 19.4, 21.5],
    [5, 9.38, 10.6, 14.5, 17.1, 19.6, 23.0, 25.5], [10, 15.4, 17.5, 23.7, 27.9, 32.0, 37.2, 41.2], [15, 19.6, 22.2, 30.2, 35.5, 40.7, 47.3, 52.4], [20, 22.8, 25.8, 35.1, 41.3, 47.3, 55.1, 61.0],
    [25, 25.3, 28.6, 38.9, 45.9, 52.6, 61.4, 68.1], [30, 27.3, 30.9, 42.1, 49.7, 57.0, 66.6, 74.0], [45, 31.8, 36.0, 49.3, 58.2, 67.0, 78.7, 87.6], [60, 35.0, 39.7, 54.4, 64.4, 74.4, 87.6, 97.8],
    [90, 39.7, 45.0, 61.8, 73.5, 85.1, 101, 113], [120, 43.2, 49.0, 67.4, 80.4, 93.3, 111, 125], [180, 48.6, 55.1, 76.2, 91.1, 106, 127, 143], [270, 54.9, 62.3, 86.5, 104, 121, 146, 165],
    [360, 60.1, 68.3, 95.1, 114, 134, 161, 183], [540, 68.7, 78.2, 110, 132, 156, 188, 215], [720, 75.7, 86.5, 122, 148, 174, 212, 242], [1080, 87.3, 100, 143, 174, 206, 251, 288], [1440, 96.5, 111, 160, 196, 233, 285, 328]];
  // and the columns the BoM table on the ARR Data Hub adds: 0.5 EY (39.35%) and 0.2 EY (18.13%), and the rare 0.5%, 0.2%, 0.1% and 0.05% AEP (from 5 min; none is published for 1 to 4 min)
  const BRIS_X = { 5: [11.8, 14.8, 28.9, 33.8, 37.8, 42.1], 10: [19.4, 24.2, 46.4, 54.1, 60.4, 67.1], 15: [24.7, 30.8, 59, 68.8, 76.8, 85.3], 20: [28.6, 35.8, 68.8, 80.3, 89.7, 99.7], 25: [31.7, 39.7, 76.8, 89.7, 100, 111], 30: [34.3, 43, 83.5, 97.7, 109, 121], 45: [40, 50.2, 99.1, 116, 130, 145], 60: [44.1, 55.5, 111, 130, 145, 162], 90: [49.9, 63.1, 128, 150, 168, 187], 120: [54.3, 68.8, 141, 165, 185, 206], 180: [61.2, 77.7, 161, 189, 211, 234], 270: [69.2, 88.2, 186, 216, 241, 268], 360: [75.8, 97, 206, 240, 267, 296], 540: [86.8, 112, 241, 280, 312, 345], 720: [96, 125, 271, 315, 351, 389], 1080: [111, 146, 324, 378, 421, 467], 1440: [123, 163, 370, 432, 483, 537] };
  const BRIS_IFD = { src: 'BoM 2016 IFD', place: 'Brisbane CBD (27.47°S, 153.03°E)', builtIn: true, aeps: [63.2, 50, 39.35, 20, 18.13, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05], durs: BRIS_D.map(r => r[0]),
    I: BRIS_D.map(r => { const x = BRIS_X[r[0]] || [null, null, null, null, null, null], d = [r[1], r[2], x[0], r[3], x[1], r[4], r[5], r[6], r[7], x[2], x[3], x[4], x[5]]; return d.map(v => v == null ? null : +(v / (r[0] / 60)).toFixed(3)); }) };
  const EY = [[63.2, '1 EY'], [39.35, '0.5 EY'], [18.13, '0.2 EY']], aepLabel = a => { const v = +a, e = EY.find(q => Math.abs(v - q[0]) < 0.05); if (e) return e[1]; return (v >= 1 ? +v.toFixed(2) : v) + '% AEP'; };
  // the storms offered at the top, frequent to rare (as many as the IFD table in use has)
  const STD_AEPS = [63.2, 39.35, 18.13, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05];
  const durLabel = d => d < 60 ? d + ' min' : (d % 60 === 0 ? d / 60 + ' h' : +(d / 60).toFixed(2) + ' h');

  // an IFD table from the BoM or the ARR Data Hub (CSV or pasted text): durations down the side, AEPs across the top, depths (mm) or intensities (mm/h)
  function ifdParse(text) {
    const raw = String(text || '').replace(/\r/g, ''); if (!raw.trim()) return { err: 'There is nothing to read.' };
    const lines = raw.split('\n'), split = l => (/\t/.test(l) ? l.split('\t') : /,/.test(l) ? l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/) : l.trim().split(/\s{2,}|\s+(?=\d)/)).map(c => c.replace(/^\s*"|"\s*$/g, '').trim());
    const eyAep = ey => 100 * (1 - Math.exp(-ey));
    const colOf = c => { let s = String(c).replace(/[#*^]+/g, '').trim(); let m = /^(\d+(?:\.\d+)?)\s*%(?:\s*AEP)?$/i.exec(s) || /^AEP\s*(\d+(?:\.\d+)?)\s*%?$/i.exec(s); if (m) return +m[1]; m = /^(\d+(?:\.\d+)?)\s*EY$/i.exec(s); if (m) return +eyAep(+m[1]).toFixed(2); m = /^1\s*in\s*(\d+(?:\.\d+)?)$/i.exec(s); if (m) return +(100 / +m[1]).toFixed(3); m = /^(\d+)\s*(?:yr|year)s?\s*(?:ARI)?$/i.exec(s); if (m) return +eyAep(1 / +m[1]).toFixed(2); return null; };
    const durOf = c => { const s = String(c).trim().toLowerCase().replace(/\s*\(.*\)\s*$/, ''); let m = /^(\d+(?:\.\d+)?)\s*(min|mins|minute|minutes|m)$/.exec(s); if (m) return +m[1]; m = /^(\d+(?:\.\d+)?)\s*(hour|hours|hr|hrs|h)$/.exec(s); if (m) return +m[1] * 60; m = /^(\d+(?:\.\d+)?)\s*(day|days|d)$/.exec(s); if (m) return +m[1] * 1440; return null; };
    let hdr = -1, cols = null;
    { let best = -1e9; const BAD = /pre-?burst|loss|ratio|factor|temporal|areal|\barf\b|baseflow|increment|probabilit(y|ies) of|climate change factor/i, GOOD = /\bifd\b|intensity|rainfall depth|design rainfall|depths?\s*\(mm\)/i;
      for (let i = 0; i < lines.length; i++) { const c = split(lines[i]), a = c.map(colOf), k = a.filter(v => v != null).length; if (k < 2) continue;
        let sc = k, ctx = ''; for (let j = Math.max(0, i - 8); j < i; j++) ctx += ' ' + lines[j]; if (GOOD.test(ctx) || GOOD.test(lines[i])) sc += 20; if (BAD.test(ctx)) sc -= 30;
        let rows = 0; for (let j = i + 1; j < Math.min(lines.length, i + 60); j++) { const c2 = split(lines[j]); if (c2.length >= 2 && (durOf(c2[0]) != null || /^\d+(\.\d+)?$/.test(c2[0]))) rows++; else if (rows > 2) break; } sc += Math.min(rows, 30) * 0.5;
        if (sc > best) { best = sc; hdr = i; cols = a; } } }
    if (hdr < 0) return { err: 'No row of AEPs (such as 63.2%, 50%, 20%, 10%, 5%, 2%, 1%) was found.' };
    const aepIdx = cols.map((v, j) => v != null ? j : -1).filter(j => j >= 0), durs = [], V = [];
    for (let i = hdr + 1; i < lines.length; i++) {
      const c = split(lines[i]); if (c.length < 2) { if (durs.length > 3 && !lines[i].trim()) break; continue; }
      let d = durOf(c[0]); const minCol = c.findIndex((x, j) => j > 0 && j < aepIdx[0] && /^\d+(\.\d+)?$/.test(x)); if (minCol > 0 && /min/i.test(lines[hdr].split(/[,\t]/)[minCol] || '')) d = +c[minCol]; else if (d == null && /^\d+(\.\d+)?$/.test(c[0]) && aepIdx[0] > 0) d = +c[0];
      if (d == null) { if (durs.length > 3 && /[a-z]{4,}/i.test(c[0]) && !durOf(c[0])) break; continue; }
      const row = aepIdx.map(j => { const v = parseFloat(c[j]); return isFinite(v) ? v : null; }); if (row.every(v => v == null)) continue;
      durs.push(d); V.push(row);
    }
    if (durs.length < 2) return { err: 'No durations (such as 5 min, 10 min, 1 hour) with values were found under the AEPs.' };
    const head = lines.slice(0, hdr + 1).join(' ').toLowerCase(), all = raw.toLowerCase();
    let kind = /mm\s*\/\s*h|intensit/.test(head) ? 'int' : /depth|\(mm\)|rainfall depth/.test(head) ? 'depth' : null;
    if (!kind) { const j = durs.findIndex(d => d >= 60), k = durs.findIndex(d => d <= 10); kind = j >= 0 && k >= 0 && V[j][0] > V[k][0] ? 'depth' : 'int'; }
    const I = V.map((r, i) => r.map(v => v == null ? null : kind === 'depth' ? v / (durs[i] / 60) : v));
    const ll = /lat(?:itude)?[^\d-]*(-?\d+\.\d+)[\s\S]{0,80}?lon(?:gitude)?[^\d-]*(-?\d+\.\d+)/i.exec(raw);
    const src = /arr data hub|data\.arr-software/.test(all) ? 'ARR Data Hub' : /bureau of meteorology|bom\.gov|revised-ifd|ifd design rainfall/.test(all) ? 'BoM 2016 IFD' : 'IFD table';
    const ord = durs.map((d, i) => i).sort((a, b) => durs[a] - durs[b]);
    return { src, kind, lat: ll ? +ll[1] : null, lon: ll ? +ll[2] : null, aeps: aepIdx.map(j => cols[j]), durs: ord.map(i => durs[i]), I: ord.map(i => I[i].map(v => v == null ? null : +v.toFixed(3))) };
  }
  function ifdI(ifd, dur, aep) {   // intensity (mm/h) for a duration (min) and AEP (%): log-log between durations, log between AEPs
    if (!ifd || !ifd.durs || !ifd.durs.length) return null; const D = ifd.durs, A = ifd.aeps, d = Math.max(D[0], Math.min(D[D.length - 1], +dur || D[0]));
    const at = j => { let i = 1; while (i < D.length - 1 && D[i] < d) i++; const d0 = D[i - 1], d1 = D[i], v0 = ifd.I[i - 1][j], v1 = ifd.I[i][j]; if (v0 == null || v1 == null) return v0 != null ? v0 : v1; if (d <= d0) return v0; const t = Math.log(d / d0) / Math.log(d1 / d0); return Math.exp(Math.log(v0) + (Math.log(v1) - Math.log(v0)) * t); };
    const a = +aep, ex = A.findIndex(x => Math.abs(x - a) < 0.01); if (ex >= 0) return at(ex);
    const idx = A.map((x, j) => j).sort((p, q) => A[q] - A[p]); let lo = null, hi = null;
    for (const j of idx) { if (A[j] >= a) lo = j; else { hi = j; break; } } if (lo == null || hi == null) return null;
    const v0 = at(lo), v1 = at(hi), t = Math.log(A[lo] / a) / Math.log(A[lo] / A[hi]); return v0 && v1 ? Math.exp(Math.log(v0) + (Math.log(v1) - Math.log(v0)) * t) : null;
  }
  const ifdDepth = (ifd, dur, aep) => { const i = ifdI(ifd, dur, aep); return i == null ? null : i * dur / 60; };
  // ---- the ARR Data Hub (data.arr-software.org, version 2026v1 on) answers a plain GET request with the IFD depth tables for a point: BoMIFD=1 asks for its default table for the place
  // (on the 2030 and the 1961-1990 baselines), AllIFDDatasets=1 for every dataset it holds there (BoM 2016 everywhere; QRA SEQ 2025 in south-east Queensland)
  const arrIfdUrl = (lat, lon, fmt, base, more) => (base || 'https://data.arr-software.org/') + '?lon_coord=' + (+lon).toFixed(5) + '&lat_coord=' + (+lat).toFixed(5) + '&type=' + (fmt || 'text') + '&BoMIFD=1&AllIFDDatasets=1' + (more || '');
  // asks for the tables, through the relay when there is one and then the Data Hub itself. The Data Hub does not send the header that lets a web page read its answer (Access-Control-Allow-Origin),
  // so a relay (a small Cloudflare Worker) passes the same request on and adds it. Resolves with the text of the first answer; rejects with the reasons, in order.
  async function arrIfdFetch(lat, lon, relay, ms, more, info) {
    return arrGet((relay ? [['the relay', arrIfdUrl(lat, lon, 'text', relay, more)]] : []).concat([['the Data Hub', arrIfdUrl(lat, lon, 'text', '', more)]]), false, ms, info);
  }
  // the first of the routes that answers: its text, or its bytes; info.via says which answered. Rejects with the reason for each, in order
  async function arrGet(routes, bytes, ms, info) {
    const wait = ms || 45000, whys = [];
    for (const [who, u] of routes) {
      const ac = new AbortController(), to = setTimeout(() => ac.abort(), wait);
      try { const r = await fetch(u, { signal: ac.signal, cache: info && info.reload ? 'reload' : 'default' }); if (!r.ok) throw new Error('answered ' + r.status); const t = bytes ? await r.arrayBuffer() : await r.text(); clearTimeout(to);
        if (bytes && !(t.byteLength > 4 && new Uint8Array(t, 0, 2)[0] === 0x50 && new Uint8Array(t, 0, 2)[1] === 0x4b)) throw new Error('sent something that is not a zip file'); if (info) { info.via = who; info.relay = r.headers.get('X-Relay') || ''; } return t; }
      catch (e) { clearTimeout(to); whys.push(who + ' ' + (e && e.name === 'AbortError' ? 'gave no answer in ' + Math.round(wait / 1000) + ' seconds' : e && /^(answered \d|sent something)/.test(e.message) ? e.message : 'could not be reached by the browser')); }
    }
    const err = new Error(whys.join('; ')); err.whys = whys; throw err;
  }
  // every IFD depth table in a Data Hub answer – its text or JSON output, the .txt saved from its results page, or the tables copied from that page:
  // [{ name, group, durs (min), aeps (%), D (mm, by duration then AEP), meta, lat, lon, version }]. None when the text is not the Data Hub's.
  function arrIfdTables(payload) {
    const out = [], numOk = v => typeof v === 'number' && isFinite(v);
    const add = (name, group, durs, aeps, D, meta, c) => {
      if (!(durs.length >= 2 && aeps.length >= 2 && D.length === durs.length) || !durs.every(d => numOk(d) && d > 0) || !aeps.every(a => numOk(a) && a > 0 && a < 100)) return;
      const rows = D.map(r => aeps.map((a, j) => (numOk(r[j]) && r[j] > 0 ? r[j] : null))); if (!rows.some(r => r.some(v => v != null))) return;
      const ord = durs.map((d, i) => i).sort((p, q) => durs[p] - durs[q]); let nm = String(name || '').trim() || 'IFD table ' + (out.length + 1); while (out.some(t => t.name === nm)) nm += ' (2)';
      out.push({ name: nm, group: group || '', durs: ord.map(i => durs[i]), aeps: aeps.slice(), D: ord.map(i => rows[i]), meta: meta || {}, lat: c.lat, lon: c.lon, version: c.version });
    };
    let obj = null; if (payload && typeof payload === 'object') obj = payload; else { const s = String(payload == null ? '' : payload).trim(); if (s[0] === '{') { try { obj = JSON.parse(s); } catch (e) { return out; } } }
    if (obj) {   // type=json: layers.RecIFD and layers.AllIFDDatasets hold tables as { index: [min], columns: [AEP %], data: [[mm]] }
      const inp = obj.input_data || {}, c = { lat: numOk(+inp.Latitude) ? +inp.Latitude : null, lon: numOk(+inp.Longitude) ? +inp.Longitude : null, version: String(obj.datahub_version || '') };
      const walk = (node, group, name, depth) => { if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 4) return;
        if (Array.isArray(node.index) && Array.isArray(node.columns) && Array.isArray(node.data)) { add(name, group, node.index.map(Number), node.columns.map(Number), node.data.map(r => (Array.isArray(r) ? r.map(Number) : [])), {}, c); return; }
        for (const k of Object.keys(node)) walk(node[k], group, name == null ? k : name + ' / ' + k, depth + 1); };
      const L = obj.layers && typeof obj.layers === 'object' ? obj.layers : {}; for (const g of Object.keys(L)) if (/ifd/i.test(g)) walk(L[g], g, null, 0);
      return out;
    }
    const lines = String(payload == null ? '' : payload).replace(/\r/g, '').split('\n'), HDR = /^\s*"?\s*min\s*\(h\)\s*\\\s*AEP\s*\(%\)/i, isTag = l => /^\s*\[[^\]]+\]\s*$/.test(l);
    const clean = x => x.replace(/^\s*"|"\s*$/g, '').trim();   // cells split on tabs (copied from the results page), commas (the text output), or spaces
    const cells = l => { if (/\t/.test(l)) return l.split('\t').map(clean); if (/,/.test(l)) return l.split(',').map(clean); const m = /^\s*(min\s*\(h\)\s*\\\s*AEP\s*\(%\)|\d+(?:\.\d+)?\s*(?:\([^)]*\))?)\s+(.*)$/i.exec(l); return m ? [m[1]].concat(m[2].trim().split(/\s+/)) : [l.trim()]; };
    const txt = lines.join('\n'), lm = /^\s*Latitude\s*[,\t]\s*(-?\d+(?:\.\d+)?)\s*$/im.exec(txt), gm = /^\s*Longitude\s*[,\t]\s*(-?\d+(?:\.\d+)?)\s*$/im.exec(txt), vm = /Data Hub Version\s*[,\t:]\s*([^\n]+)/i.exec(txt);
    const c = { lat: lm ? +lm[1] : null, lon: gm ? +gm[1] : null, version: vm ? vm[1].trim() : '' }, stack = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (isTag(ln)) { const tag = ln.trim().slice(1, -1); if (/^END_/.test(tag)) { if (stack.length && stack[stack.length - 1] === tag.slice(4)) stack.pop(); } else if (!/_META$/.test(tag) && tag !== 'STARTTXT' && tag !== 'ENDTXT') stack.push(tag); continue; }
      if (!HDR.test(ln)) continue;
      const aeps = cells(ln).slice(1).map(parseFloat); while (aeps.length && !numOk(aeps[aeps.length - 1])) aeps.pop();
      let k = i - 1; while (k >= 0 && (!lines[k].trim() || isTag(lines[k]))) k--;
      let name = k >= 0 ? lines[k].replace(/\s*\|\s*Download.*$/i, '').replace(/^#+\s*/, '').trim() : ''; if (name.length > 90 || /^\d/.test(name) || /^[A-Za-z ]+[,\t]/.test(name)) name = '';
      const durs = [], D = []; let j = i + 1, other = /pre-?burst|ratio|loss/i.test(name) || (stack.length > 0 && !/ifd/i.test(stack[0]));   // the pre-burst tables have the same heading row, with a ratio in brackets after each depth
      for (; j < lines.length; j++) { const cc = cells(lines[j]), m = /^(\d+(?:\.\d+)?)\s*(?:\(|$)/.exec(cc[0] || ''); if (!m || cc.length < 2) break; const row = cc.slice(1).map(parseFloat); if (!row.some(numOk)) break; if (cc.slice(1).some(x => /\(/.test(x))) other = true; durs.push(+m[1]); D.push(row); }
      const meta = {};
      if (j < lines.length && /_META\]\s*$/.test(lines[j]) && isTag(lines[j])) { for (j++; j < lines.length && !isTag(lines[j]); j++) { const p = lines[j].indexOf(','); if (p <= 0) continue;
        meta[lines[j].slice(0, p).trim()] = lines[j].slice(p + 1).replace(/<a [^>]*href="([^"]+)"[^>]*>.*?<\/a>/gi, '$1').replace(/(<br\s*\/?>|<\/br>)+/gi, '; ').replace(/<[^>]+>/g, '').replace(/:;\s*/g, ': ').trim(); } }
      if (!other) add(name, stack[0] || '', durs, aeps, D, meta, c); i = j - 1;
    }
    return out;
  }
  // what a Data Hub table is, in a line, from its name; and the figures to tell the tables apart: the 1 hour depths at 10% and 1% AEP
  const arrIfdAbout = t => { const n = t.name, m = t.meta || {};
    return t.env ? 'The maximum envelope of the BoM 2016 IFD and the LIMB 2020 IFD (the Data Hub default here), on the 1961–1990 baseline: the BoM ' + t.env.nb + ' and LIMB ' + t.env.nl + ' of the depths' : /default.*(current|2030)/i.test(n) ? 'The Data Hub default for this place, scaled to 2030 (its current climate)' : /default.*historical/i.test(n) ? 'The Data Hub default on the 1961–1990 baseline (no warming added)' : /default.*native/i.test(n) ? 'The Data Hub default dataset on its own baseline, as published'
      : /\bbom\b/i.test(n) ? 'Bureau of Meteorology 2016 IFD, as on the BoM page (1961–1990 baseline)' : /qra/i.test(n) ? 'QRA south-east Queensland 2025 IFD on its own (2010 baseline)' : m.Baseline ? 'Baseline ' + m.Baseline : 'A table from the Data Hub'; };
  // the BoM / LIMB maximum envelope: where the Data Hub's default for a place is built from the LIMB 2020 IFDs (Lockyer, Ipswich, Moreton Bay and Brisbane), the larger of that default
  // (on the 1961-1990 baseline, as the BoM's is) and the BoM 2016 IFD, duration by duration and AEP by AEP. Put first, as the table the storms use; the other tables follow as they came
  function arrEnvelope(T) {
    if (!T || T.length < 2 || T.some(t => t.env)) return T || []; const bom = T.find(t => /\bbom\b/i.test(t.name)), lim = T.find(t => /limb/i.test((t.meta || {}).Datasets || '') && /historical|1961/i.test(t.name)) || T.find(t => /limb/i.test((t.meta || {}).Datasets || '') && !/current|2030/i.test(t.name));
    if (!bom || !lim) return T; const durs = bom.durs.filter(d => lim.durs.indexOf(d) >= 0), aeps = bom.aeps.filter(a => lim.aeps.some(b => Math.abs(a - b) < 0.01)); if (durs.length < 2 || aeps.length < 2) return T;
    let nb = 0, nl = 0; const D = durs.map(d => aeps.map(a => { const x = arrIfdAt(bom, d, a), y = arrIfdAt(lim, d, a); if (x == null && y == null) return null; if (y == null || (x != null && x >= y)) { nb++; return x; } nl++; return y; }));
    const ds = String(lim.meta.Datasets || 'LIMB IFD (2020)').replace(/^\s*envelope of\s*/i, ''), env = { name: 'Envelope of BoM 2016 and LIMB 2020 (1961-1990 baseline)', group: 'Griddy', durs, aeps, D, lat: bom.lat != null ? bom.lat : lim.lat, lon: bom.lon != null ? bom.lon : lim.lon, version: bom.version || lim.version, env: { nb, nl, bom: bom.name, lim: lim.name },
      meta: { Datasets: 'The larger of the BoM IFD (2016) and the Data Hub default (' + ds + '), both on the 1961-1990 baseline', Baseline: '1961-1990', 'Time Accessed': (lim.meta || {})['Time Accessed'] || (bom.meta || {})['Time Accessed'] || '' } };
    return [env].concat(T);
  }
  // the ARR pattern a design storm takes by default: of the ten in its duration and AEP band, the one just above the median when they are ranked by their most intense step (ARR Book 2, the pattern above the median of the ensemble)
  function arrMedianPattern(P, dur, aep) { const band = arrBand(aep), L = (P || []).filter(p => p.dur === dur && p.band === band); if (!L.length) return null; const R = L.map(p => ({ p, pk: Math.max(...p.pct) })).sort((a, b) => a.pk - b.pk || a.p.id - b.p.id); return R[Math.min(R.length - 1, Math.floor(R.length / 2))].p; }
  const arrIfdAt = (t, dur, aep) => { const i = t.durs.indexOf(dur), j = t.aeps.findIndex(a => Math.abs(a - aep) < 0.01); return i >= 0 && j >= 0 ? t.D[i][j] : null; };
  const arrIfdNote = t => { const a = arrIfdAt(t, 60, 10), b = arrIfdAt(t, 60, 1), m = t.meta || {}; return arrIfdAbout(t) + (m.Datasets ? ' · ' + m.Datasets : '') + (a != null && b != null ? ' · 1 hour: ' + a + ' mm at 10% AEP, ' + b + ' mm at 1% AEP' : ''); };
  // one of those tables as the IFD table the page works with (intensities in mm/h, from the depths)
  function arrIfdTable(t, lat, lon) {
    const m = t.meta || {}, la = t.lat != null ? t.lat : lat != null && isFinite(+lat) ? +lat : null, lo = t.lon != null ? t.lon : lon != null && isFinite(+lon) ? +lon : null;
    return { src: 'ARR Data Hub', kind: 'depth', lat: la, lon: lo, aeps: t.aeps.slice(), durs: t.durs.slice(), I: t.D.map((r, i) => r.map(v => (v == null ? null : +(v / (t.durs[i] / 60)).toFixed(3)))), label: t.name,
      hub: { table: t.name, about: arrIfdAbout(t), datasets: m.Datasets || '', baseline: m.Baseline || m['Native Baseline'] || '', version: t.version || '', at: m['Time Accessed'] || '' } };
  }
  // MGA easting, northing -> latitude, longitude in degrees (Krüger series on GRS80, as Groundwork's): the point to ask the Data Hub about
  const TM = (() => { const a = 6378137, f = 1 / 298.257222101, n = f / (2 - f), n2 = n * n, n3 = n2 * n, A = a / (1 + n) * (1 + n2 / 4 + n2 * n2 / 64);
  return { a, f, e2: f * (2 - f), n, A, k0: 0.9996, al: [n / 2 - 2 * n2 / 3 + 5 * n3 / 16, 13 * n2 / 48 - 3 * n3 / 5, 61 * n3 / 240], be: [n / 2 - 2 * n2 / 3 + 37 * n3 / 96, n2 / 48 + n3 / 15, 17 * n3 / 480], de: [2 * n - 2 * n2 / 3 - 2 * n3, 7 * n2 / 3 - 8 * n3 / 5, 56 * n3 / 15] }; })();
  function tmFwd(lat, lon, zone) {   // degrees -> MGA easting, northing
    const p = lat * Math.PI / 180, dl = (lon - (zone * 6 - 183)) * Math.PI / 180, c = 2 * Math.sqrt(TM.n) / (1 + TM.n);
    const t = Math.sinh(Math.atanh(Math.sin(p)) - c * Math.atanh(c * Math.sin(p))), xi = Math.atan(t / Math.cos(dl)), eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
    let E = eta, N = xi; for (let j = 1; j <= 3; j++) { E += TM.al[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); N += TM.al[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); }
    return [500000 + TM.k0 * TM.A * E, 10000000 + TM.k0 * TM.A * N];
  }
  function tmInv(E, N, zone) {
    const xi = (N - 10000000) / (TM.k0 * TM.A), eta = (E - 500000) / (TM.k0 * TM.A); let xp = xi, ep = eta;
    for (let j = 1; j <= 3; j++) { xp -= TM.be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); ep -= TM.be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); }
    const chi = Math.asin(Math.sin(xp) / Math.cosh(ep)); let q = chi; for (let j = 1; j <= 3; j++) q += TM.de[j - 1] * Math.sin(2 * j * chi);
    return [q * 180 / Math.PI, zone * 6 - 183 + Math.atan(Math.sinh(ep) / Math.cos(xp)) * 180 / Math.PI];
  }

  // ---- coordinate systems and local survey datums, as Groundwork does them (its own code: exact MGA zone and GDA94 / GDA2020 conversion; a survey placed by fitting its lot boundary to the property boundary)
  function gda94to20(lat, lon, back) {   // the GDA94 -> GDA2020 transformation (ICSM, 7 parameters, coordinate frame rotations); back: the other way
    const p = lat * Math.PI / 180, l = lon * Math.PI / 180, a = TM.a, e2 = TM.e2, Nn = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2);
    const X = Nn * Math.cos(p) * Math.cos(l), Y = Nn * Math.cos(p) * Math.sin(l), Z = Nn * (1 - e2) * Math.sin(p), sg = back ? -1 : 1, as = Math.PI / 648000;
    const tx = 0.06155 * sg, ty = -0.01087 * sg, tz = -0.04019 * sg, s = -0.009994e-6 * sg, rx = -0.0394924 * as * sg, ry = -0.0327221 * as * sg, rz = -0.0328979 * as * sg;
    const X2 = tx + (1 + s) * (X + rz * Y - ry * Z), Y2 = ty + (1 + s) * (-rz * X + Y + rx * Z), Z2 = tz + (1 + s) * (ry * X - rx * Y + Z);
    const pr = Math.hypot(X2, Y2); let p2 = Math.atan2(Z2, pr * (1 - e2)); for (let i = 0; i < 6; i++) { const N2 = a / Math.sqrt(1 - e2 * Math.sin(p2) ** 2); p2 = Math.atan2(Z2 + e2 * N2 * Math.sin(p2), pr); }
    return [p2 * 180 / Math.PI, Math.atan2(Y2, X2) * 180 / Math.PI];
  }
  function crsConv(x, y, from, to) {   // a point from one coordinate system to another
    if (from.d === to.d && !!from.geo === !!to.geo && (from.geo || from.z === to.z)) return [x, y];
    let ll = from.geo ? [y, x] : tmInv(x, y, from.z);
    if (from.d !== to.d) ll = gda94to20(ll[0], ll[1], from.d === '20');
    return to.geo ? [ll[1], ll[0]] : tmFwd(ll[0], ll[1], to.z);
  }
  const crsOfEpsg = e => { e = +e; if (e >= 28348 && e <= 28358) return { d: '94', z: e - 28300 }; if (e >= 7846 && e <= 7859) return { d: '20', z: e - 7800 }; if (e === 4283) return { d: '94', geo: true }; if (e === 7844 || e === 4326) return { d: '20', geo: true }; return null; };
  const crsName = c => c ? (c.d === '94' ? 'GDA94' : 'GDA2020') + (c.geo ? ' latitude / longitude' : ' / MGA zone ' + c.z) : '';
  const crsSame = (a, b) => !!a && !!b && a.d === b.d && !!a.geo === !!b.geo && (a.geo || a.z === b.z);
  // a grid from its own coordinate system onto the project's: every cell of a new grid (square to the project's axes) looks up its level in the old one.
  // The conversion is worked exactly on a coarse lattice and interpolated between (it is smooth), so a big DEM is quick.
  function gridReproject(g, from, to) {
    const xs = [g.x0, g.x0 + (g.W - 1) * g.cx], ys = [g.y0, g.y0 + (g.H - 1) * g.cy], cs = []; for (const x of xs) for (const y of ys) cs.push(crsConv(x, y, from, to));
    const mx = g.x0 + (g.W - 1) * g.cx / 2, my = g.y0 + (g.H - 1) * g.cy / 2, p0 = crsConv(mx, my, from, to), p1 = crsConv(mx + g.cx, my, from, to), p2 = crsConv(mx, my + g.cy, from, to);
    let c = Math.max(0.1, Math.min(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), Math.hypot(p2[0] - p0[0], p2[1] - p0[1])));   // the source cell size, in the new system
    const x0 = Math.min(...cs.map(q => q[0])), y0 = Math.min(...cs.map(q => q[1])), x1 = Math.max(...cs.map(q => q[0])), y1 = Math.max(...cs.map(q => q[1])), n0 = ((x1 - x0) / c + 1) * ((y1 - y0) / c + 1); if (n0 > 16e6) c *= Math.sqrt(n0 / 16e6);
    const W = Math.floor((x1 - x0) / c) + 1, H = Math.floor((y1 - y0) / c) + 1, Z = new Float32Array(W * H), S = 16, LW = Math.ceil((W - 1) / S) + 1, LH = Math.ceil((H - 1) / S) + 1, LX = new Float64Array(LW * LH), LY = new Float64Array(LW * LH);
    for (let j = 0; j < LH; j++) for (let i = 0; i < LW; i++) { const q = crsConv(x0 + Math.min(W - 1, i * S) * c, y0 + Math.min(H - 1, j * S) * c, to, from); LX[j * LW + i] = q[0]; LY[j * LW + i] = q[1]; }
    for (let j = 0; j < H; j++) { const lj = Math.min(LH - 2, Math.floor(j / S)), j0 = lj * S, j1 = Math.min(H - 1, (lj + 1) * S), ty = j1 > j0 ? (j - j0) / (j1 - j0) : 0;
      for (let i = 0; i < W; i++) { const li = Math.min(LW - 2, Math.floor(i / S)), i0 = li * S, i1 = Math.min(W - 1, (li + 1) * S), tx = i1 > i0 ? (i - i0) / (i1 - i0) : 0, k00 = lj * LW + li, k10 = k00 + 1, k01 = k00 + LW, k11 = k01 + 1;
        const sx = (LX[k00] * (1 - tx) + LX[k10] * tx) * (1 - ty) + (LX[k01] * (1 - tx) + LX[k11] * tx) * ty, sy = (LY[k00] * (1 - tx) + LY[k10] * tx) * (1 - ty) + (LY[k01] * (1 - tx) + LY[k11] * tx) * ty;
        Z[j * W + i] = gridAt(g, sx, sy); } }
    return gridStats({ x0, y0, cx: c, cy: c, W, H, Z, epsg: null });
  }
  // a grid in a local survey datum, laid onto MGA through an overlay's transform T (rotation, scale, shift): resampled onto a grid square to MGA
  function gridToGround(g, T) {
    const cs = [[g.x0, g.y0], [g.x0 + (g.W - 1) * g.cx, g.y0], [g.x0, g.y0 + (g.H - 1) * g.cy], [g.x0 + (g.W - 1) * g.cx, g.y0 + (g.H - 1) * g.cy]].map(q => ovToGround(T, q[0], q[1]));
    const x0 = Math.min(...cs.map(q => q[0])), y0 = Math.min(...cs.map(q => q[1])), x1 = Math.max(...cs.map(q => q[0])), y1 = Math.max(...cs.map(q => q[1]));
    let c = Math.min(g.cx, g.cy) * T.s; const n0 = ((x1 - x0) / c + 1) * ((y1 - y0) / c + 1); if (n0 > 16e6) c *= Math.sqrt(n0 / 16e6);
    const W = Math.floor((x1 - x0) / c) + 1, H = Math.floor((y1 - y0) / c) + 1, Z = new Float32Array(W * H), kz = T.s < 0.01 && g.zmax > 1700 ? 0.001 : 1;   // (a survey in millimetres has its levels in millimetres too)
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const l = ovToLocal(T, x0 + i * c, y0 + j * c); Z[j * W + i] = gridAt(g, l[0], l[1]) * kz; }
    return gridStats({ x0, y0, cx: c, cy: c, W, H, Z, epsg: null, mm: kz !== 1 });
  }
  const ovAreaS = r => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  function ovCentroid(r) { let A = 0, X = 0, Y = 0; for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n], c = p[0] * q[1] - q[0] * p[1]; A += c; X += (p[0] + q[0]) * c; Y += (p[1] + q[1]) * c; } if (Math.abs(A) < 1e-12) { let sx = 0, sy = 0; for (const p of r) { sx += p[0]; sy += p[1]; } return [sx / r.length, sy / r.length]; } return [X / (3 * A), Y / (3 * A)]; }
  function ovClean(ring) {   // drop the repeated last point, duplicates and points on a straight run
    let r = ring.slice(); if (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) < 1e-9) r.pop();
    const sz = Math.sqrt(Math.abs(ovAreaS(r))) || 1, tol = 0.002 * sz;
    for (let pass = 0; pass < 3; pass++) {
      const out = []; for (let i = 0; i < r.length; i++) {
        const a = out.length ? out[out.length - 1] : r[(i + r.length - 1) % r.length], b = r[i], c = r[(i + 1) % r.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < tol) continue;
        const dx = c[0] - a[0], dy = c[1] - a[1], L = Math.hypot(dx, dy) || 1, d = Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / L; if (d < tol * 0.5) continue; out.push(b);
      }
      if (out.length === r.length || out.length < 3) { r = out.length >= 3 ? out : r; break; } r = out;
    }
    return r;
  }
  const ovToGround = (T, x, y) => { const c = Math.cos(T.r) * T.s, sn = Math.sin(T.r) * T.s; return [T.tx + c * x - sn * y, T.ty + sn * x + c * y]; };
  const ovToLocal = (T, X, Y) => { const c = Math.cos(T.r) / T.s, sn = Math.sin(T.r) / T.s, dx = X - T.tx, dy = Y - T.ty; return [c * dx + sn * dy, -sn * dx + c * dy]; };
  function ovSolve(locals, grounds, fixS) {   // least-squares similarity (scale, rotation, move) for 2 or more point pairs; returns the transform and the residuals in metres
    const n = locals.length; if (n < 2) return null;
    let lx = 0, ly = 0, gx = 0, gy = 0; for (let i = 0; i < n; i++) { lx += locals[i][0]; ly += locals[i][1]; gx += grounds[i][0]; gy += grounds[i][1]; } lx /= n; ly /= n; gx /= n; gy /= n;
    let re = 0, im = 0, den = 0;   // a = sum conj(p) q / sum |p|^2  (complex)
    for (let i = 0; i < n; i++) { const px = locals[i][0] - lx, py = locals[i][1] - ly, qx = grounds[i][0] - gx, qy = grounds[i][1] - gy; re += px * qx + py * qy; im += px * qy - py * qx; den += px * px + py * py; }
    if (den < 1e-18) return null; re /= den; im /= den; const r = Math.atan2(im, re), s = fixS || Math.hypot(re, im); if (s < 1e-12) return null; if (fixS) { re = s * Math.cos(r); im = s * Math.sin(r); }
    const T = { s, r, tx: gx - (re * lx - im * ly), ty: gy - (im * lx + re * ly) };
    const res = locals.map((p, i) => { const g = ovToGround(T, p[0], p[1]); return Math.hypot(g[0] - grounds[i][0], g[1] - grounds[i][1]); });
    return { T, res };
  }
  const ovAng = a => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
  function ovDense(r, n) {   // about n points round a closed ring, vertices included
    const per = r.reduce((s, p, i) => s + Math.hypot(p[0] - r[(i + 1) % r.length][0], p[1] - r[(i + 1) % r.length][1]), 0), st = per / n, out = [];
    for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.round(L / st)); for (let j = 0; j < k; j++) out.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]); }
    return out;
  }
  function ovNearRing(p, R) {   // the nearest point on a closed ring
    let best = null;
    for (let i = 0; i < R.length; i++) {
      const a = R[i], b = R[(i + 1) % R.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0, q = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (!best || d < best.d) best = { d, q };
    }
    return best;
  }
  function ovIcp(P, Q, T0, iters, fixS) {   // slide the proposed outline onto the site outline: pair each point with the nearest point on the other outline, solve, repeat
    const dP = ovDense(P, 160), dQ = ovDense(Q, 160); let T = Object.assign({}, T0);
    for (let it = 0; it < iters; it++) {
      const loc = [], gro = [], dd = [];
      for (const p of dP) { const g = ovToGround(T, p[0], p[1]), n = ovNearRing(g, Q); loc.push(p); gro.push(n.q); dd.push(n.d); }
      for (const q of dQ) { const l = ovToLocal(T, q[0], q[1]), n = ovNearRing(l, P); loc.push(n.q); gro.push(q); const g = ovToGround(T, n.q[0], n.q[1]); dd.push(Math.hypot(g[0] - q[0], g[1] - q[1])); }
      const med = dd.slice().sort((a, b) => a - b)[dd.length >> 1], cut = Math.max(2.5 * med, 1e-6), L2 = [], G2 = [];
      for (let i = 0; i < dd.length; i++) if (dd[i] <= cut) { L2.push(loc[i]); G2.push(gro[i]); }
      if (L2.length < 6) break; const sol = ovSolve(L2, G2, fixS); if (!sol) break;
      const moved = Math.hypot(sol.T.tx - T.tx, sol.T.ty - T.ty) + Math.abs(sol.T.r - T.r) * 10 + Math.abs(Math.log(sol.T.s / T.s)) * 10; T = sol.T; if (moved < 1e-7) break;
    }
    return T;
  }

  // every closed outline in a DXF, with its layer: closed polylines, and lines and open polylines that join up end to end (a lot boundary is often drawn in pieces)
  function dxfRings(txt) {
    const L = String(txt).split(/\r?\n/), out = [], segs = []; let i = 0; const n = L.length;
    const ent = () => { const t = L[i + 1].trim(), v = { t, lay: '', f: 0, P: [], x: [], y: [] }; i += 2; for (; i + 1 < n; i += 2) { const c = L[i].trim(); if (c === '0') break; const val = L[i + 1].trim(); if (c === '8') v.lay = val; else if (c === '70') v.f = +val | 0; else if (c === '10') v.x.push(+val); else if (c === '20') v.y.push(+val); else if (c === '11') v.x2 = +val; else if (c === '21') v.y2 = +val; } return v; };
    const add = (P, lay, closed) => { if (P.length > 1 && Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 1e-9) { P = P.slice(0, -1); closed = true; } if (closed && P.length >= 3) { const r = ovClean(P); if (r.length >= 3 && Math.abs(ovAreaS(r)) > 1e-9) out.push({ ring: r, lay, area: Math.abs(ovAreaS(r)) }); } else for (let k = 1; k < P.length; k++) segs.push([P[k - 1], P[k], lay]); };
    while (i + 1 < n && out.length < 5000) {
      if (L[i].trim() !== '0') { i += 2; continue; } const t = L[i + 1].trim();
      if (t === 'LWPOLYLINE') { const v = ent(); add(v.x.map((x, k) => [x, v.y[k]]).filter(q => isFinite(q[0]) && isFinite(q[1])), v.lay, !!(v.f & 1)); continue; }
      if (t === 'LINE') { const v = ent(); if (isFinite(v.x[0]) && isFinite(v.y[0]) && isFinite(v.x2) && isFinite(v.y2)) segs.push([[v.x[0], v.y[0]], [v.x2, v.y2], v.lay]); continue; }
      if (t === 'POLYLINE') { const v = ent(), P = []; if (v.f & (16 | 64)) continue;   // (a polygon or polyface mesh is not an outline)
        while (i + 1 < n && L[i].trim() === '0' && L[i + 1].trim() === 'VERTEX') { const w = ent(); if (!(w.f & 128) && isFinite(w.x[0]) && isFinite(w.y[0])) P.push([w.x[0], w.y[0]]); } add(P, v.lay, !!(v.f & 1)); continue; }
      i += 2;
    }
    // the pieces joined up, layer by layer, where exactly two meet at a point
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const g of segs) for (const q of [g[0], g[1]]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    const tol = Math.max(1e-6, Math.hypot(x1 - x0, y1 - y0) * 2e-7), key = q => Math.round(q[0] / tol) + ',' + Math.round(q[1] / tol), byLay = new Map();
    for (const g of segs) { if (key(g[0]) === key(g[1])) continue; if (!byLay.has(g[2])) byLay.set(g[2], []); byLay.get(g[2]).push(g); }   // (a line of no length would make a third piece at a corner)
    // every face the lines of a layer close round (lines may meet three or more at a corner, as lot lines do): traced round, keeping to the left at every corner
    for (const [lay, S] of byLay) { if (S.length > 60000) continue; const id = new Map(), X = [], ends = [];
      const node = q => { const k = key(q); let n = id.get(k); if (n == null) { n = X.length; id.set(k, n); X.push(q); } return n; };
      for (const g of S) { const a = node(g[0]), b = node(g[1]); if (a !== b) ends.push(a, b); }
      const nE = ends.length / 2, outs = X.map(() => []); for (let e = 0; e < nE; e++) { outs[ends[2 * e]].push(2 * e); outs[ends[2 * e + 1]].push(2 * e + 1); }
      const from = h => ends[h], to = h => ends[h ^ 1], ang = h => Math.atan2(X[to(h)][1] - X[from(h)][1], X[to(h)][0] - X[from(h)][0]), pos = new Int32Array(2 * nE);
      for (const o of outs) { o.sort((p, q) => ang(p) - ang(q)); o.forEach((h, k) => { pos[h] = k; }); }
      const used = new Uint8Array(2 * nE);
      for (let h0 = 0; h0 < 2 * nE && out.length < 5000; h0++) { if (used[h0]) continue; const P = []; let h = h0, ok = false;
        for (let step = 0; step < 4000; step++) { used[h] = 1; P.push(X[from(h)]); const o = outs[to(h)], tw = h ^ 1, nx = o[(pos[tw] - 1 + o.length) % o.length]; if (nx === h0) { ok = true; break; } if (used[nx]) break; h = nx; }
        if (!ok || P.length < 3) continue; const r = ovClean(P), A = ovAreaS(r); if (r.length >= 3 && A > 1e-9) out.push({ ring: r, lay, area: A, joined: true }); }   // (the faces inside come round one way: the outside of a group of lines the other, and is left out)
    }
    return out;
  }
  // the share of two outlines that overlaps (intersection over union), counted on a fine lattice over the two
  function ringIoU(A, B) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of A.concat(B)) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    const N = 72, dx = (x1 - x0) / N, dy = (y1 - y0) / N; if (!(dx > 0 && dy > 0)) return 0; let a = 0, b = 0, ab = 0;
    const inside = (P, x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const p = P[i], q = P[j]; if ((p[1] > y) !== (q[1] > y) && x < (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]) + p[0]) c = !c; } return c; };
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = x0 + (i + 0.5) * dx, y = y0 + (j + 0.5) * dy, ia = inside(A, x, y), ib = inside(B, x, y); if (ia) a++; if (ib) b++; if (ia && ib) ab++; } return ab / Math.max(1, a + b - ab); }
  // Groundwork's outline fit, for survey data: which closed outline in the survey is the lot, and how it turns and moves onto the property boundary Q
  // (at its own scale: metres, or millimetres). extra(T): a further score (higher is better), to choose between near-equal answers (the half-turned lot).
  // Returns { T, iou, c, alts, ambig } or null
  function fitBoundary(cands, Q, extra) {
    Q = ovClean(Q); const aQ = Math.abs(ovAreaS(Q)), cQ = ovCentroid(Q), sz = Math.sqrt(aQ), pQ = Q.reduce((s, p, i) => s + Math.hypot(p[0] - Q[(i + 1) % Q.length][0], p[1] - Q[(i + 1) % Q.length][1]), 0), compQ = 4 * Math.PI * aQ / (pQ * pQ);
    const BDY_RE = /lot|bound|bdy|bndy|\bbnd|cadas|parcel|title|propert|\bsite\b|site[_ -]?(line|bdy|bound)|bdry|(^|[^a-z])rp([^a-z]|$)/i, bdyLay = c => !!c.lay && BDY_RE.test(c.lay) && !/text|txt|label|anno|dim|hatch|no\.?$|num/i.test(c.lay);
    const U = [1, 0.001], pre = []; for (const c of cands) { const u = U.find(v => { const a = c.area * v * v; return a > aQ * 0.6 && a < aQ * 1.6; }); if (!u) continue; const r = c.ring, p = r.reduce((s, q, i) => s + Math.hypot(q[0] - r[(i + 1) % r.length][0], q[1] - r[(i + 1) % r.length][1]), 0), comp = 4 * Math.PI * c.area / (p * p);
      pre.push({ c, u, score: Math.abs(Math.log(comp / compQ)) + 0.25 * Math.abs(r.length - Q.length) / Math.max(r.length, Q.length) + Math.abs(Math.log(c.area * u * u / aQ)) - (bdyLay(c) ? 0.6 : 0) }); }
    pre.sort((a, b) => a.score - b.score); if (!pre.length) return null;
    const withT = (ring, T) => ring.map(p => ovToGround(T, p[0], p[1])), evalT = (ring, T) => ringIoU(withT(ring, T), Q);
    const edges = r => r.map((p, i) => { const q = r[(i + 1) % r.length]; return { a: Math.atan2(q[1] - p[1], q[0] - p[0]), l: Math.hypot(q[0] - p[0], q[1] - p[1]) }; }).sort((u, v) => v.l - u.l).slice(0, 5), eQ = edges(Q);
    const fromRot = (c, s0, rot) => { const cP = ovCentroid(c.ring), cr = Math.cos(rot) * s0, sr = Math.sin(rot) * s0; return { s: s0, r: rot, tx: cQ[0] - (cr * cP[0] - sr * cP[1]), ty: cQ[1] - (sr * cP[0] + cr * cP[1]) }; };
    const hyps = []; for (const { c, u } of pre.slice(0, 20)) { const rots = new Set(), found = []; for (const a of edges(c.ring)) for (const b of eQ) { rots.add(Math.round(ovAng(b.a - a.a) * 573) / 573); rots.add(Math.round(ovAng(b.a - a.a + Math.PI) * 573) / 573); }
      for (const rot of rots) { const T = fromRot(c, u, rot); found.push({ c, u, T, iou: evalT(c.ring, T) }); } found.sort((a, b) => b.iou - a.iou); const keep = [];
      for (const h of found) { if (keep.length >= 4) break; if (keep.every(k => Math.abs(ovAng(k.T.r - h.T.r)) > 0.05)) keep.push(h); } hyps.push(...keep); }
    if (!hyps.length) return null; hyps.forEach(h => { h.e0 = h.iou + (bdyLay(h.c) ? 0.3 : 0) + 0.02 * Math.cos(h.T.r); }); hyps.sort((a, b) => b.e0 - a.e0);
    const polish = h => { const P = h.c.ring; let T = Object.assign({}, h.T), cur = h.iou, st = [0.02 * sz, 0.02 * sz, 0.01];
      for (let it = 0; it < 50 && st[0] > 1e-4 * sz; it++) { let moved = false; for (let k = 0; k < 3; k++) for (const sg of [1, -1]) { const V = Object.assign({}, T); if (k === 0) V.tx += sg * st[0]; else if (k === 1) V.ty += sg * st[1]; else { const cr = Math.cos(sg * st[2]), sr = Math.sin(sg * st[2]), dx = V.tx - cQ[0], dy = V.ty - cQ[1]; V.r += sg * st[2]; V.tx = cQ[0] + cr * dx - sr * dy; V.ty = cQ[1] + sr * dx + cr * dy; } const v = evalT(P, V); if (v > cur + 1e-5) { cur = v; T = V; moved = true; } } if (!moved) st = st.map(v => v / 2); }
      if (cur > 0.35) { const V = ovIcp(P, Q, T, 14, h.u), v = evalT(P, V); if (v >= cur - 0.004) { T = V; cur = Math.max(cur, v); } }
      if (P.length === Q.length && cur > 0.6) { let best = null; for (const dir of [1, -1]) for (let sh = 0; sh < Q.length; sh++) { const lp = P.map((_, i) => P[(dir * i + sh + Q.length * 2) % Q.length]), sol = ovSolve(lp, Q, h.u); if (!sol || Math.abs(ovAng(sol.T.r - T.r)) > 0.45) continue; const rms = Math.sqrt(sol.res.reduce((s, v) => s + v * v, 0) / Q.length); if (!best || rms < best.rms) best = { rms, T: sol.T }; }
        if (best) { const v = evalT(P, best.T); if (v >= cur - 0.01) { T = best.T; cur = Math.max(cur, v); } } }
      const res = ovDense(P, 120).map(p => ovNearRing(ovToGround(T, p[0], p[1]), Q).d).sort((a, b) => a - b);
      return { c: h.c, u: h.u, T, iou: cur, med: res[res.length >> 1], e1: cur + (bdyLay(h.c) ? 0.3 : 0) + 0.02 * Math.cos(T.r) }; };
    const fin = hyps.slice(0, 10).map(polish).sort((a, b) => b.e1 - a.e1), top = fin.filter(h => h.e1 >= fin[0].e1 - 0.12).slice(0, 5);
    for (const h of top) { h.x = extra ? extra(h.T) : 0; h.e2 = h.e1 + h.x; } top.sort((a, b) => b.e2 - a.e2); const best = top[0];
    return { T: best.T, iou: best.iou, med: best.med, c: best.c, lay: best.c.lay, bdy: bdyLay(best.c), alts: top.length, x: best.x, ambig: top.some(h => h !== best && Math.abs(ovAng(h.T.r - best.T.r)) > 2.4 && best.e2 - h.e2 < 0.04) };
  }

  // ARR Data Hub temporal patterns (the …_Increments.csv file): EventID, Duration, TimeStep, Region, AEP band, then the percentage in each time step
  function parseArrPatterns(text) {
    const out = []; for (const line of String(text || '').split(/\r?\n/)) { const c = line.split(',').map(s => s.trim()); if (c.length < 7 || !/^\d+$/.test(c[0]) || !isFinite(+c[1]) || !isFinite(+c[2])) continue;
      const pct = c.slice(5).filter(s => s !== '').map(Number).filter(v => isFinite(v)); if (pct.length < 2) continue; const sum = pct.reduce((a, b) => a + b, 0); if (!(sum > 50 && sum < 150)) continue;
      out.push({ id: +c[0], dur: +c[1], step: +c[2], region: c[3], band: /freq/i.test(c[4]) ? 'frequent' : /inter/i.test(c[4]) ? 'intermediate' : /rare/i.test(c[4]) ? 'rare' : c[4].toLowerCase(), pct: pct.map(v => v * 100 / sum) }); }
    return out;
  }
  const arrBand = aep => aep > 14.4 ? 'frequent' : aep >= 3.2 ? 'intermediate' : 'rare';
  // ---- the rest of a Data Hub answer that the rainfall needs: the temporal pattern region (TemporalPatterns=1), the storm losses (StormLosses=1) and the median pre-burst depths (Preburst=1)
  // From its text output (or the .txt saved from its results page) or its JSON. Returns { tp: { code, label, url, version } | null, losses: { il, cl, version, note } | null, pre: { durs, aeps, depth[][], ratio[][], meta } | null }
  const ARR_RAIN_LAYERS = '&TemporalPatterns=1&StormLosses=1&Preburst=1';
  function arrRainExtras(payload) {
    const out = { tp: null, losses: null, pre: null }, num = v => (v == null || v === '' || !isFinite(+v) ? null : +v), clean = s => String(s == null ? '' : s).replace(/<a [^>]*href="([^"]+)"[^>]*>.*?<\/a>/gi, '$1').replace(/(<br\s*\/?>|<\/br>)+/gi, '; ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    let obj = null; if (payload && typeof payload === 'object') obj = payload; else { const s = String(payload == null ? '' : payload).trim(); if (s[0] === '{') { try { obj = JSON.parse(s); } catch (e) { return out; } } }
    if (obj) {
      const L = obj.layers && typeof obj.layers === 'object' ? obj.layers : {};
      for (const k of Object.keys(L)) { const v = L[k]; if (!v || typeof v !== 'object') continue;
        if (/^PointTP$|temporal/i.test(k) && v.code && !out.tp) out.tp = { code: String(v.code), label: String(v.Label || v.label || v.code), url: String(v.url || ''), version: String(v.Version || v.version || '') };
        else if (/loss/i.test(k)) { const il = Object.keys(v).find(q => /initial loss/i.test(q)), cl = Object.keys(v).find(q => /continuing loss/i.test(q)); if (il && cl && num(v[il]) != null && num(v[cl]) != null) out.losses = { il: num(v[il]), cl: num(v[cl]), version: String(v.Version || ''), note: clean(v.Note || '') }; } }
      return out;
    }
    const lines = String(payload == null ? '' : payload).replace(/\r/g, '').split('\n'), isTag = l => /^\s*\[[^\]]+\]\s*$/.test(l), tagOf = l => l.trim().slice(1, -1);
    const block = (tag) => { const i = lines.findIndex(l => isTag(l) && tagOf(l) === tag); if (i < 0) return null; const body = [], meta = {}; let j = i + 1, inMeta = false;
      for (; j < lines.length; j++) { const l = lines[j]; if (isTag(l)) { const t = tagOf(l); if (t === tag + '_META') { inMeta = true; continue; } break; } if (!l.trim()) continue; if (inMeta) { const p = l.indexOf(','); if (p > 0 && !(l.slice(0, p).trim() in meta)) meta[l.slice(0, p).trim()] = clean(l.slice(p + 1)); } else body.push(l); }
      return { body, meta }; };
    const kv = (b, re) => { for (const l of b) { const p = l.indexOf(','); if (p > 0 && re.test(l.slice(0, p))) return l.slice(p + 1).trim(); } return null; };
    const tp = block('TP');
    if (tp) { const code = kv(tp.body, /^code$/i), label = kv(tp.body, /^label$/i), u = tp.body.map(l => /(https?:\/\/\S+\.zip)/i.exec(l)).find(Boolean);
      if (code) out.tp = { code, label: label || code, url: u ? u[1] : '', version: tp.meta.Version || '' }; }
    const lo = block('LOSSES');
    if (lo) { const il = num(kv(lo.body, /initial loss/i)), cl = num(kv(lo.body, /continuing loss/i)); if (il != null && cl != null) out.losses = { il, cl, version: lo.meta.Version || '', note: lo.meta.Note || '' }; }
    // the median pre-burst table: depth (ratio) in each cell, durations down the side from 30 minutes, AEPs across the top
    const pi = lines.findIndex(l => isTag(l) && tagOf(l) === 'PREBURST');
    if (pi >= 0) { const hdr = lines.slice(pi + 1, pi + 4).find(l => /^\s*min\s*\(h\)/i.test(l));
      if (hdr) { const aeps = hdr.split(',').slice(1).map(parseFloat).filter(isFinite), durs = [], depth = [], ratio = []; let j = lines.indexOf(hdr) + 1;
        for (; j < lines.length && !isTag(lines[j]); j++) { const c = lines[j].split(','), m = /^\s*(\d+(?:\.\d+)?)/.exec(c[0] || ''); if (!m || c.length < aeps.length + 1) continue;
          const cells = c.slice(1, aeps.length + 1).map(x => /^\s*(-?\d+(?:\.\d+)?)\s*(?:\(\s*(-?\d+(?:\.\d+)?)\s*\))?/.exec(x)); if (!cells.every(Boolean)) continue;
          durs.push(+m[1]); depth.push(cells.map(x => +x[1])); ratio.push(cells.map(x => (x[2] != null ? +x[2] : null))); }
        const b = block('PREBURST'); if (durs.length >= 2 && aeps.length >= 2) out.pre = { durs, aeps, depth, ratio, meta: b ? b.meta : {} }; } }
    return out;
  }
  // the pre-burst ratio (pre-burst depth over burst depth) for a storm: read between durations on a log scale, the 60 minute ratio below an hour (as the Data Hub does),
  // the longest at longer durations; between AEPs on a log scale, 50% for more frequent storms and 1% for rarer ones (as ARR says for rarer than 1%)
  function preburstRatio(pre, aep, dur) {
    if (!pre || !pre.durs || !pre.durs.length) return null; const D = pre.durs, A = pre.aeps, R = pre.ratio;
    const at = (i, a) => { const row = R[i]; if (a >= A[0]) return row[0]; if (a <= A[A.length - 1]) return row[A.length - 1]; for (let j = 1; j < A.length; j++) if (a >= A[j]) { const t = Math.log(A[j - 1] / a) / Math.log(A[j - 1] / A[j]); return row[j - 1] == null || row[j] == null ? null : row[j - 1] + t * (row[j] - row[j - 1]); } return null; };
    let d = Math.max(dur, D.includes(60) ? 60 : D[0]); if (d >= D[D.length - 1]) return at(D.length - 1, aep); if (d <= D[0]) return at(0, aep);
    for (let i = 1; i < D.length; i++) if (d <= D[i]) { const a = at(i - 1, aep), b = at(i, aep); if (a == null || b == null) return null; const t = Math.log(d / D[i - 1]) / Math.log(D[i] / D[i - 1]); return a + t * (b - a); }
    return null;
  }
  // ---- zip files (the Data Hub hands temporal patterns out as a zip): the entries, unpacked with the browser's own deflate. Stored and deflated entries; no encryption, no zip64
  async function unzip(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dec = new TextDecoder('utf-8'); let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('not a zip file');
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = [];
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('the zip file is damaged');
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + xl + cl;
      if (/\/$/.test(name)) continue;
      if (dv.getUint32(off, true) !== 0x04034b50) throw new Error('the zip file is damaged');
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), raw = u8.subarray(start, start + csize);
      out.push({ name, size: usize, read: async () => {
        if (flags & 1) throw new Error(name + ' is encrypted');
        if (method === 0) return raw.slice();
        if (method !== 8) throw new Error(name + ' is packed in a way that cannot be read here');
        const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); if (data.length !== usize) throw new Error(name + ' did not unpack whole'); return data; } });
    }
    return out;
  }
  // the point temporal patterns in a Data Hub zip (its …_Increments.csv), parsed
  async function arrPatternsFromZip(buf) {
    const E = await unzip(buf), csv = E.filter(x => /\.csv$/i.test(x.name)), pick = csv.find(x => /_Increments\.csv$/i.test(x.name)) || null, order = pick ? [pick].concat(csv.filter(x => x !== pick)) : csv;
    for (const x of order) { if (/allstats/i.test(x.name)) continue; const t = new TextDecoder('utf-8').decode(await x.read()); if (!/EventID\s*,\s*Duration\s*,\s*TimeStep/i.test(t.slice(0, 4000))) continue; const P = parseArrPatterns(t); if (P.length) return { pats: P, file: x.name.split('/').pop() }; }
    throw new Error('no temporal patterns file (…_Increments.csv) was found in that zip');
  }
  // latitude, longitude in degrees -> MGA easting, northing (Krüger series on GRS80), with the zone: for the report
  function tmFwd(lat, lon, zone) {
    const z = zone || Math.floor((lon + 180) / 6) + 1, a = 6378137, f = 1 / 298.257222101, n = f / (2 - f), n2 = n * n, n3 = n2 * n, A = a / (1 + n) * (1 + n2 / 4 + n2 * n2 / 64), al = [n / 2 - 2 * n2 / 3 + 5 * n3 / 16, 13 * n2 / 48 - 3 * n3 / 5, 61 * n3 / 240];
    const e = Math.sqrt(f * (2 - f)), ph = lat * Math.PI / 180, lam = (lon - (z * 6 - 183)) * Math.PI / 180, t = Math.sinh(Math.atanh(Math.sin(ph)) - e * Math.atanh(e * Math.sin(ph))), xi0 = Math.atan2(t, Math.cos(lam)), eta0 = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
    let xi = xi0, eta = eta0; for (let j = 1; j <= 3; j++) { xi += al[j - 1] * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0); eta += al[j - 1] * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0); }
    return [500000 + 0.9996 * A * eta, 10000000 + 0.9996 * A * xi, z];
  }
  // Australia's coast (mainland, Tasmania and the larger islands): Natural Earth 1:50 000 000 (public domain), simplified; lon,lat pairs, one ring to each | part. For the report's map
  const AUS_OUTLINE = '143.18,-11.96 143.11,-12.30 143.40,-12.64 143.59,-13.44 143.55,-13.74 143.75,-14.35 143.96,-14.46 144.47,-14.23 144.65,-14.49 145.29,-14.94 145.27,-15.48 145.46,-16.06 145.43,-16.41 145.76,-16.88 145.91,-16.91 145.90,-17.07 146.13,-17.64 146.03,-18.27 146.33,-18.55 146.30,-18.84 146.38,-18.98 146.69,-19.19 147.00,-19.26 147.14,-19.39 147.42,-19.38 147.74,-19.77 148.60,-20.15 148.76,-20.29 148.88,-20.48 148.73,-20.47 148.68,-20.58 149.21,-21.12 149.33,-21.48 149.45,-21.58 149.59,-22.26 149.71,-22.44 149.82,-22.39 149.98,-22.55 149.94,-22.31 149.98,-22.18 150.08,-22.16 150.23,-22.37 150.54,-22.56 150.57,-22.38 150.67,-22.42 150.76,-22.58 150.84,-23.46 151.15,-23.78 151.83,-24.12 152.13,-24.60 152.46,-24.80 152.65,-25.20 152.91,-25.43 152.92,-25.69 153.17,-25.96 153.08,-26.30 153.16,-26.98 153.12,-27.19 153.58,-28.24 153.62,-28.67 153.60,-28.86 153.35,-29.29 153.27,-29.89 153.03,-30.56 152.95,-31.43 152.79,-31.79 152.56,-32.05 152.47,-32.44 152.14,-32.68 152.16,-32.76 151.81,-32.90 151.43,-33.52 151.29,-33.58 151.28,-33.93 151.12,-34.01 151.23,-34.03 150.96,-34.30 150.87,-34.50 150.80,-35.01 150.70,-35.04 150.69,-35.18 150.57,-35.21 150.20,-35.83 149.96,-36.85 149.93,-37.53 149.48,-37.77 148.26,-37.83 147.88,-37.93 146.86,-38.66 146.22,-38.73 146.34,-38.89 146.47,-38.84 146.48,-39.06 146.40,-39.15 146.16,-38.87 145.94,-38.90 145.79,-38.67 145.40,-38.54 145.54,-38.39 145.48,-38.24 145.29,-38.24 145.19,-38.38 144.96,-38.50 144.72,-38.34 144.91,-38.34 145.12,-38.09 144.89,-37.90 144.40,-38.14 144.67,-38.21 143.54,-38.82 142.46,-38.39 142.19,-38.40 141.72,-38.27 141.59,-38.39 141.43,-38.36 141.01,-38.08 140.63,-38.03 140.39,-37.90 139.78,-37.25 139.74,-37.06 139.86,-36.66 139.73,-36.37 139.55,-36.10 138.97,-35.58 139.18,-35.52 139.29,-35.61 139.28,-35.38 139.19,-35.35 138.52,-35.64 138.19,-35.61 138.40,-35.33 138.51,-35.02 138.49,-34.76 138.09,-34.17 137.69,-35.14 136.88,-35.24 137.02,-34.92 137.39,-34.91 137.49,-34.60 137.49,-34.16 137.65,-33.86 137.93,-33.58 137.85,-33.20 137.99,-33.09 137.78,-32.58 137.79,-32.82 137.44,-33.19 137.24,-33.63 136.43,-34.03 135.89,-34.66 135.97,-34.98 135.79,-34.86 135.65,-34.94 135.32,-34.64 135.12,-34.59 135.22,-34.49 135.45,-34.58 135.22,-33.96 134.89,-33.63 134.72,-33.26 134.30,-33.17 134.10,-32.75 134.23,-32.73 134.23,-32.55 133.66,-32.21 133.21,-32.18 132.76,-31.96 132.21,-32.01 131.72,-31.70 131.14,-31.50 130.78,-31.60 130.13,-31.58 128.95,-31.70 128.07,-32.07 127.32,-32.26 125.92,-32.30 124.76,-32.88 124.24,-33.01 123.87,-33.60 123.51,-33.92 123.21,-33.99 123.07,-33.90 122.78,-33.89 122.15,-33.99 122.06,-33.87 121.41,-33.83 119.85,-33.97 119.63,-34.10 119.45,-34.37 118.90,-34.48 118.14,-34.99 117.86,-35.05 117.58,-35.10 116.52,-34.99 115.99,-34.80 115.57,-34.43 115.01,-34.26 114.99,-33.51 115.18,-33.64 115.36,-33.64 115.52,-33.53 115.68,-33.19 115.62,-32.67 115.72,-32.40 115.70,-31.70 115.08,-30.56 114.97,-30.04 114.96,-29.43 114.86,-29.14 114.63,-28.87 114.54,-28.54 114.17,-28.08 114.03,-27.35 113.18,-26.18 113.32,-26.24 113.36,-26.08 113.58,-26.56 113.73,-26.59 113.83,-26.50 113.85,-26.33 113.59,-26.10 113.40,-25.71 113.45,-25.60 113.71,-25.83 113.72,-26.13 113.77,-26.16 113.85,-26.02 113.99,-26.32 114.09,-26.39 114.22,-26.29 114.21,-25.85 113.42,-24.44 113.49,-23.87 113.76,-23.42 113.80,-22.91 113.68,-22.64 114.02,-21.88 114.12,-21.83 114.14,-21.91 114.14,-22.48 114.38,-22.34 114.71,-21.82 115.45,-21.49 116.01,-21.03 116.71,-20.65 117.14,-20.64 117.41,-20.72 118.20,-20.37 118.75,-20.26 119.11,-19.99 119.58,-20.04 120.43,-19.84 121.00,-19.60 121.34,-19.32 121.83,-18.48 122.35,-18.11 122.36,-18.04 122.24,-17.97 122.14,-17.43 122.33,-17.06 122.72,-16.79 122.97,-16.44 123.14,-16.86 123.56,-17.52 123.59,-17.03 123.83,-17.12 123.88,-16.92 123.49,-16.49 123.63,-16.42 123.61,-16.22 123.73,-16.19 123.86,-16.38 124.04,-16.27 124.30,-16.39 124.77,-16.40 124.40,-16.30 124.42,-16.13 124.58,-16.11 124.65,-15.87 124.61,-15.82 124.51,-15.97 124.38,-15.76 124.44,-15.49 124.56,-15.50 124.69,-15.27 125.06,-15.44 125.07,-15.31 124.91,-15.31 124.84,-15.16 125.04,-15.00 125.36,-15.12 125.38,-15.02 125.24,-14.94 125.18,-14.72 125.28,-14.58 125.58,-14.48 125.63,-14.26 125.70,-14.29 125.66,-14.53 125.74,-14.44 125.82,-14.47 125.89,-14.62 126.02,-14.50 126.11,-14.11 126.05,-13.98 126.18,-14.00 126.26,-14.16 126.40,-14.02 126.57,-14.16 126.78,-13.96 126.78,-13.79 126.90,-13.74 127.46,-14.03 128.18,-14.71 128.07,-15.33 128.16,-15.23 128.25,-15.30 128.17,-15.10 128.22,-14.99 128.58,-14.77 129.06,-14.88 129.21,-15.16 129.27,-14.87 129.46,-14.93 129.64,-15.14 129.64,-14.85 129.85,-14.83 129.60,-14.65 129.70,-14.56 129.38,-14.39 129.46,-14.21 129.71,-13.98 129.84,-13.57 130.14,-13.45 130.26,-13.30 130.14,-13.15 130.17,-12.96 130.32,-12.88 130.40,-12.69 130.62,-12.65 130.62,-12.43 130.74,-12.43 130.87,-12.56 130.87,-12.37 131.03,-12.34 131.02,-12.21 131.22,-12.18 131.29,-12.07 131.44,-12.28 132.07,-12.28 132.25,-12.19 132.41,-12.30 132.51,-12.13 132.71,-12.12 132.63,-12.04 132.67,-11.65 132.48,-11.49 132.07,-11.47 131.82,-11.30 131.96,-11.18 132.16,-11.31 132.26,-11.20 132.34,-11.22 132.68,-11.51 132.96,-11.41 133.19,-11.71 133.91,-11.83 134.42,-12.05 134.73,-11.98 135.03,-12.19 135.22,-12.22 135.92,-11.83 135.84,-11.90 135.89,-11.99 135.71,-12.21 135.94,-12.15 136.08,-12.42 136.26,-12.43 136.33,-12.31 136.27,-12.13 136.44,-11.95 136.54,-11.96 136.61,-12.13 136.90,-12.24 136.95,-12.35 136.54,-12.79 136.59,-13.00 136.46,-13.23 136.30,-13.14 135.93,-13.30 135.95,-13.93 135.89,-14.15 135.41,-14.76 135.45,-14.92 136.21,-15.40 136.29,-15.57 136.58,-15.71 136.71,-15.69 136.70,-15.84 136.79,-15.89 137.00,-15.88 137.70,-16.23 138.25,-16.72 139.01,-16.90 139.25,-17.33 140.04,-17.70 140.51,-17.63 140.83,-17.41 140.96,-17.01 141.22,-16.65 141.41,-16.07 141.45,-15.61 141.63,-15.06 141.52,-14.47 141.59,-14.15 141.47,-13.80 141.65,-13.26 141.61,-12.94 141.78,-12.78 141.92,-12.80 141.88,-12.61 141.68,-12.49 141.69,-12.35 141.87,-11.98 141.96,-12.05 142.17,-10.95 142.33,-10.88 142.46,-10.71 142.61,-10.75 142.55,-10.87 142.72,-11.01 142.84,-11.31 142.87,-11.82|145.04,-40.79 145.28,-40.77 146.32,-41.16 146.72,-41.08 146.85,-41.17 146.86,-41.06 146.99,-40.99 147.46,-41.00 147.62,-40.84 147.87,-40.87 147.97,-40.78 148.22,-40.85 148.29,-40.95 148.34,-42.22 148.29,-42.26 148.18,-42.06 148.22,-41.97 148.02,-42.26 147.91,-42.66 147.98,-43.16 147.79,-43.22 147.65,-43.02 147.77,-43.00 147.80,-42.93 147.57,-42.85 147.54,-43.00 147.45,-43.03 147.30,-42.79 147.34,-42.96 147.24,-43.22 147.17,-43.26 147.00,-43.16 147.08,-43.28 146.87,-43.61 146.55,-43.51 146.04,-43.55 145.99,-43.38 146.21,-43.32 145.87,-43.29 145.49,-42.93 145.27,-42.54 145.20,-42.23 145.47,-42.49 145.52,-42.35 145.33,-42.15 145.23,-42.20 145.24,-42.02 144.77,-41.39 144.65,-40.98 144.72,-40.67|130.62,-11.38 131.02,-11.33 131.27,-11.19 131.54,-11.44 131.46,-11.59 130.95,-11.93 130.51,-11.62 130.37,-11.22 130.43,-11.18|137.60,-35.74 137.93,-35.73 138.12,-35.85 137.67,-35.90 137.59,-36.03 137.45,-36.08 137.21,-35.98 136.76,-36.03 136.54,-35.89 136.64,-35.75 137.33,-35.59 137.58,-35.62|136.71,-13.80 136.89,-13.79 136.75,-14.07 136.79,-14.16 136.95,-14.18 136.89,-14.29 136.34,-14.21 136.43,-14.13 136.43,-13.86 136.66,-13.68';
  // a recorded or custom storm: time, then depth (mm) in the step or intensity (mm/h)
  function parseHyetograph(text) {
    const rows = [], lines = String(text || '').split(/\r?\n/); let head = '';
    for (const line of lines) { const t = line.trim(); if (!t) continue; const c = t.split(/[,;\t]+|\s{2,}/).map(s => s.trim()); const nums = c.map(s => /^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(s) ? +s : NaN);
      if (c.length >= 2 && nums[nums.length - 1] === nums[nums.length - 1]) { let tm = nums[0]; if (tm !== tm) { const hm = /^(\d+):(\d\d)(?::(\d\d))?$/.exec(c[0]); if (hm) tm = +hm[1] * 60 + +hm[2] + (+hm[3] || 0) / 60; else { const d = Date.parse(c[0].replace(/^(\d\d)\/(\d\d)\/(\d{4})/, '$3-$2-$1')); tm = isFinite(d) ? d / 60000 : NaN; } rows.push({ t: tm, v: nums[nums.length - 1], clock: true }); } else rows.push({ t: tm, v: nums[nums.length - 1] }); }
      else if (c.length === 1 && nums[0] === nums[0]) rows.push({ t: NaN, v: nums[0] });
      else if (!rows.length) head += ' ' + t.toLowerCase(); }
    if (rows.length < 2) return { err: 'No rows of time and rainfall were found.' };
    const isInt = /mm\s*\/\s*h|intens/.test(head), clock = rows.some(r => r.clock); let k = clock ? 1 : /\b(hour|hours|hr|hrs)\b|\(h\)/.test(head) ? 60 : /\b(sec|second|seconds)\b|\(s\)/.test(head) ? 1 / 60 : 1;
    const ts = rows.map(r => r.t * k); let step = 5; if (ts.every(t => t === t)) { const d = []; for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]); d.sort((a, b) => a - b); step = d[d.length >> 1]; }
    if (!(step > 0)) return { err: 'The times in that file do not increase.' };
    const mm = rows.map(r => Math.max(0, isInt ? r.v * step / 60 : r.v));
    while (mm.length > 1 && mm[mm.length - 1] === 0) mm.pop();
    return { stepMin: step, mm, total: mm.reduce((a, b) => a + b, 0), kind: isInt ? 'intensity' : 'depth' };
  }
  // a design storm from the IFD: o { aep, dur (min), pattern: 'nested' | 'uniform' | 'arr', peak 0…1, uplift %, arr: { step, pct[] } }
  function makeStorm(ifd, o) {
    const up = 1 + (+o.uplift || 0) / 100, total0 = ifdDepth(ifd, o.dur, o.aep); if (total0 == null) return null; const total = total0 * up; let step, mm;
    if (o.pattern === 'arr' && o.arr && o.arr.pct) { step = o.arr.step; mm = o.arr.pct.map(p => p / 100 * total); }
    else {
      step = o.dur <= 30 ? 1 : o.dur <= 360 ? 5 : 15; const n = Math.max(1, Math.round(o.dur / step));
      if (o.pattern === 'uniform') mm = new Array(n).fill(total / n);
      else {   // nested burst (alternating blocks): every shorter burst of the same AEP sits inside the storm
        const cum = [0]; for (let k = 1; k <= n; k++) cum.push(Math.max(cum[k - 1], k === n ? total : ifdDepth(ifd, k * step, o.aep) * up));
        const inc = []; for (let k = 1; k <= n; k++) inc.push(cum[k] - cum[k - 1]); inc.sort((a, b) => b - a);
        mm = new Array(n).fill(0); const p = Math.min(n - 1, Math.max(0, Math.round((o.peak != null ? o.peak : 0.5) * (n - 1)))); let l = p - 1, r = p + 1; mm[p] = inc[0];
        for (let k = 1; k < n; k++) { const right = (k % 2 === 1 && r < n) || l < 0; if (right) mm[r++] = inc[k]; else mm[l--] = inc[k]; }
      }
    }
    return { stepMin: step, mm, total: mm.reduce((a, b) => a + b, 0), durMin: step * mm.length, peakI: Math.max(...mm) / step * 60 };
  }

  /* ================================================================ pits and pipes */
  const PIT_TYPES = { KIP: { name: 'Kerb inlet pit – lip in line', inlet: true }, KIL: { name: 'Kerb inlet pit – kerb in line', inlet: true }, APG: { name: 'Anti-ponding gully', inlet: true }, FIP: { name: 'Field inlet pit (grated)', inlet: true },
    GP: { name: 'Grated gully pit', inlet: true }, MH: { name: 'Manhole (access chamber)', inlet: false }, JP: { name: 'Junction pit (sealed lid)', inlet: false }, HW: { name: 'Headwall', inlet: false }, ND: { name: 'Node / bend (no pit)', inlet: false } };
  const PIPE_N = { RCP: 0.013, FRC: 0.013, uPVC: 0.011, HDPE: 0.011, PP: 0.011, GRP: 0.011, DICL: 0.012, CSP: 0.024, RCBC: 0.013 };
  const fin = v => v != null && v !== '' && isFinite(+v);
  // a network as Groundwork and Sandpit keep it (work.drn): pits { id, x, y, type, size, sl … } and pipes { us, ds, dia, usIL, dsIL, mat … }
  // (a pipe with a width w is a box culvert w wide and dia high; nb is the number of barrels side by side; xk > 1 adds the capacity of a different pipe laid beside it; 'as' lists what was assumed and not read)
  function normNet(drn) {
    if (!drn || !Array.isArray(drn.pits) || !drn.pits.length) return null;
    const pits = drn.pits.filter(p => p && fin(p.x) && fin(p.y)).map((p, i) => ({ id: String(p.id != null ? p.id : 'p' + i), name: String(p.nameSet || p.name || (p.num != null && p.line != null ? p.num + '/' + p.line : 'P' + (i + 1))), x: +p.x, y: +p.y,
      type: PIT_TYPES[p.type] ? p.type : 'FIP', size: p.size || '', n: fin(p.n) && +p.n > 1 ? Math.min(20, Math.round(+p.n)) : 1, sl: fin(p.slSet) ? +p.slSet : fin(p.sl) ? +p.sl : null, as: p.as || '', what: p.what || '' }));
    const ids = new Set(pits.map(p => p.id));
    const pipes = (drn.pipes || []).filter(q => q && ids.has(String(q.us)) && ids.has(String(q.ds)) && String(q.us) !== String(q.ds)).map((q, i) => ({ id: String(q.id != null ? q.id : 'q' + i), us: String(q.us), ds: String(q.ds), dia: +q.dia > 0 ? (+q.dia < 5 ? +q.dia * 1000 : +q.dia) : 375,
      usIL: fin(q.usIL) ? +q.usIL : null, dsIL: fin(q.dsIL) ? +q.dsIL : null, mat: q.mat || 'RCP', n: fin(q.n) ? +q.n : null, name: q.name || '', w: +q.w > 0 ? (+q.w < 20 ? +q.w * 1000 : +q.w) : 0, nb: +q.nb > 1 ? Math.min(40, Math.round(+q.nb)) : 1, xk: +q.xk > 1 ? +q.xk : 1, as: q.as || '' }));
    return { pits, pipes };
  }
  // a Groundwork (.gwk / .json) or Sandpit (.spt) project: its surfaces, its network and its IFD table
  function parseProject(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('not a project file');
    const out = { app: obj.app || '', address: (obj.site && (obj.site.address || (obj.site.rec && obj.site.rec.address))) || '', surfaces: [], net: null, ifd: null };
    const unb64 = s => { if (typeof atob === 'function') { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; } return new Uint8Array(Buffer.from(s, 'base64')); };
    const addG = (x, label) => { const g = x && x.g; if (!g || !g.z || !(g.W > 1) || !(g.H > 1)) return; try { const u = unb64(g.z); if (u.byteLength < g.W * g.H * 4) return; const Z = new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + g.W * g.H * 4)); out.surfaces.push(Object.assign(gridStats({ x0: +g.x0, y0: +g.y0, cx: +g.cx, cy: +g.cy || +g.cx, W: g.W | 0, H: g.H | 0, Z, epsg: g.epsg || null }), { name: label })); } catch (e) { /* not a grid */ } };
    const W = obj.work || obj; const des = W.design || obj.design; if (des) addG(des, 'Design surface' + (des.name ? ' – ' + des.name : ''));
    const S = obj.surfaces || W.surfaces || []; if (Array.isArray(S)) S.forEach((s, i) => addG(s, (s.name || ({ dem: 'DEM', survey: 'Survey', gis: 'GIS contours' })[s.kind] || 'Surface ' + (i + 1))));
    out.net = normNet(W.drn || obj.drn || obj.network || (Array.isArray(obj.pits) ? obj : null));
    out.pads = (Array.isArray(W.shapes) ? W.shapes : Array.isArray(obj.shapes) ? obj.shapes : []).filter(q => q && q.pad && Array.isArray(q.pts) && q.pts.length >= 3 && q.pts.every(c => Array.isArray(c) && isFinite(+c[0]) && isFinite(+c[1]))).map(q => ({ pts: q.pts.map(c => [+c[0], +c[1]]), z: padLevels(q), bat: +q.bat > 0 ? +q.bat : 2, name: q.name || '' }));   // Sandpit's earthworks pads (its retaining walls and feature lines are in its design surface, not here)
    const ifd = (W.rat && W.rat.ifd) || obj.ifd; if (ifd && Array.isArray(ifd.aeps) && Array.isArray(ifd.durs) && Array.isArray(ifd.I)) out.ifd = ifd;
    if (obj.site && obj.site.rec && obj.site.rec.wkid) out.epsg = obj.site.rec.wkid;
    return out;
  }
  // a LandXML pipe network (as Groundwork, Sandpit, Civil 3D and 12d write it)
  function parseLandXmlPipes(txt) {
    const attr = (s, k) => { const m = new RegExp('\\b' + k + '="([^"]*)"').exec(s); return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') : null; };
    const pits = [], pipes = [], inv = [], sm = /<Struct\b([^>]*)>([\s\S]*?)<\/Struct>/g; let m;
    const diaMm = /diameterUnit="mill/i.test(txt);
    while ((m = sm.exec(txt))) {
      const a = m[1], body = m[2], name = attr(a, 'name') || 'S' + (pits.length + 1), c = /<Center>\s*([-+\d.eE]+)\s+([-+\d.eE]+)/.exec(body); if (!c) continue;
      const desc = (attr(a, 'desc') || '').toLowerCase(); let type = 'FIP', size = '';
      const rs = /<RectStruct\b([^>]*)/.exec(body), cs = /<CircStruct\b([^>]*)/.exec(body);
      if (/<OutletStruct|<InletStruct/.test(body) || /headwall|outlet|endwall/.test(desc)) type = 'HW';
      else if (/<Connection/.test(body) || /\bnode\b|null struct/.test(desc)) type = 'ND';
      else if (/kerb inlet|lintel|gully.*kerb/.test(desc)) type = 'KIP'; else if (/manhole|access chamber/.test(desc)) type = 'MH'; else if (/junction|sealed/.test(desc)) type = 'JP'; else if (/gully/.test(desc)) type = 'GP'; else if (/field inlet|grate/.test(desc)) type = 'FIP';
      else if (cs) type = 'MH';
      const lint = /\(([\d.]+)\s*m lintel\)/.exec(desc); if (lint) size = lint[1] + ' m lintel';
      else if (rs) { let L = +attr(rs[1], 'length'), Wd = +attr(rs[1], 'width'); if (L > 0 && Wd > 0) { if (L > 20) { L /= 1000; Wd /= 1000; } size = Math.round(L * 1000) + ' × ' + Math.round(Wd * 1000); } }
      else if (cs) { let d = +attr(cs[1], 'diameter'); if (d > 0) size = Math.round(d > 20 ? d : d * 1000) + ' dia'; }
      const rim = attr(a, 'elevRim'); pits.push({ id: name, name, x: +c[2], y: +c[1], type, size, sl: fin(rim) && +rim !== 0 ? +rim : null });
      const im = /<Invert\b([^>]*)/g; let q; while ((q = im.exec(body))) inv.push({ pit: name, pipe: attr(q[1], 'refPipe'), dir: attr(q[1], 'flowDir'), il: +attr(q[1], 'elev') });
    }
    const pm = /<Pipe\b([^>]*)>([\s\S]*?)<\/Pipe>/g;
    while ((m = pm.exec(txt))) {
      const a = m[1], body = m[2], name = attr(a, 'name') || 'Q' + (pipes.length + 1), s = attr(a, 'refStart'), e = attr(a, 'refEnd'); if (!s || !e) continue;
      const cp = /<(?:Circ|Egg|Elliptic)Pipe\b([^>]*)/.exec(body), rp = /<RectPipe\b([^>]*)/.exec(body); let dia = cp ? +attr(cp[1], 'diameter') : rp ? Math.sqrt(4 * (+attr(rp[1], 'width') || 0) * (+attr(rp[1], 'height') || 0) / Math.PI) : 0.375; if (!(dia > 0)) dia = 0.375; if (!diaMm && dia < 20) dia *= 1000;
      const iu = inv.find(v => v.pipe === name && v.pit === s), id2 = inv.find(v => v.pipe === name && v.pit === e), mat = (attr(cp ? cp[1] : a, 'material') || '').toUpperCase();
      pipes.push({ id: name, name, us: s, ds: e, dia: Math.round(dia), usIL: iu && fin(iu.il) ? iu.il : null, dsIL: id2 && fin(id2.il) ? id2.il : null, mat: PIPE_N[mat] ? mat : 'RCP' });
    }
    for (const q of pipes) if (q.usIL != null && q.dsIL != null && q.dsIL > q.usIL + 1e-6) { const t = q.us; q.us = q.ds; q.ds = t; const z = q.usIL; q.usIL = q.dsIL; q.dsIL = z; }   // drawn against the flow: turn it round
    return normNet({ pits, pipes });
  }
  // how a pit takes water in: a weir length P (m) and a clear opening A (m²), by its type and size
  function inletGeom(type, size, dOut) {
    const s = String(size || ''), lint = /([\d.]+)\s*m lintel/.exec(s), sq = /(\d+)\s*(?:sq|square)/i.exec(s), r = /(\d+)\s*[×x]\s*(\d+)/.exec(s) || (sq ? [0, sq[1], sq[1]] : null);
    if (type === 'HW') { const D = (dOut || 375) / 1000; return { P: 2.5 * D, A: Math.PI * D * D / 4, grate: false }; }
    if (!PIT_TYPES[type] || !PIT_TYPES[type].inlet) return null;
    if (lint || type === 'KIP' || type === 'KIL') { const L = lint ? +lint[1] : 2.4; return { P: L + 1.8, A: L * 0.1 + 0.2, grate: true }; }
    const a = r ? +r[1] / 1000 : 0.6, b = r ? +r[2] / 1000 : 0.6; return { P: 2 * (a + b) - (type === 'APG' ? Math.max(a, b) : 0), A: a * b * 0.5, grate: true };
  }
  function pitPlan(type, size) {   // plan size of a pit (m) for drawing it
    const s = String(size || ''), lint = /([\d.]+)\s*m lintel/.exec(s), sq = /(\d+)\s*(?:sq|square)/i.exec(s), r = /(\d+)\s*[×x]\s*(\d+)/.exec(s) || (sq ? [0, sq[1], sq[1]] : null), d = /(\d+)\s*dia/.exec(s);
    if (type === 'ND') return [0.3, 0.3, 1]; if (type === 'HW') return [1.6, 0.5, 0]; if (d) return [+d[1] / 1000 + 0.3, +d[1] / 1000 + 0.3, 1];
    if (lint) return [+lint[1], 0.9, 0]; if (r) return [+r[1] / 1000 + 0.2, +r[2] / 1000 + 0.2, 0]; return [1, 1, 0];
  }
  // the network made ready for a simulation grid: each pit's cell and surface level, each pipe's inverts, length and conveyance, and the order to work down it
  function prepNet(net, sg, o) {
    o = o || {}; if (!net || !net.pits.length) return null;
    const idx = new Map(net.pits.map((p, i) => [p.id, i])), nP = net.pits.length, out = new Array(nP).fill(-1), into = net.pits.map(() => []);
    const pipes = net.pipes.map((q, k) => ({ k, us: idx.get(q.us), ds: idx.get(q.ds), dia: q.dia, D: q.dia / 1000, w: q.w || 0, nb: q.nb || 1, xk: q.xk || 1, as: q.as || '', usIL: q.usIL, dsIL: q.dsIL, n: q.n || PIPE_N[q.mat] || 0.013, mat: q.mat, id: q.id, name: q.name, hand: !!q.il0 })).filter(q => q.us != null && q.ds != null);
    const use = []; for (const q of pipes) { if (out[q.us] >= 0) continue; out[q.us] = use.length; q.k = use.length; use.push(q); }   // one pipe out of each pit
    use.forEach(q => into[q.ds].push(q.k));
    const pits = net.pits.map((p, i) => {
      const ci = Math.floor((p.x - (sg.x0 - sg.dx / 2)) / sg.dx), cj = Math.floor((p.y - (sg.y0 - sg.dx / 2)) / sg.dx), on = ci >= 0 && cj >= 0 && ci < sg.W && cj < sg.H && sg.act[cj * sg.W + ci] === 1, cell = on ? cj * sg.W + ci : -1;
      const zs = on ? sg.zb[cell] : (p.sl != null ? p.sl : NaN), hasOut = out[i] >= 0, T = PIT_TYPES[p.type] || PIT_TYPES.FIP;
      let g = p.type === 'HW' ? (hasOut ? inletGeom('HW', '', use[out[i]].dia) : null) : inletGeom(p.type, p.size);
      if (g && p.type === 'HW') { const q = use[out[i]], w = q.w / 1000; if (w > 0) g = { P: q.nb * (w + q.D), A: q.nb * w * q.D, grate: false }; else if (q.nb > 1) g = { P: g.P * q.nb, A: g.A * q.nb, grate: false }; }   // a culvert mouth: every barrel, and the full width of a box
      const nPit = p.type === 'HW' || p.type === 'ND' ? 1 : Math.max(1, Math.min(20, Math.round(+p.n || 1))); if (g && nPit > 1) g = { P: g.P * nPit, A: g.A * nPit, grate: g.grate };   // several pits side by side at the one node: each takes water in
      return { i, id: p.id, name: p.name, type: p.type, size: p.size, n: nPit, as: p.as || '', what: p.what || '', x: p.x, y: p.y, cell, zs, sl: p.sl != null ? p.sl : zs, inlet: !!g, P: g ? g.P : 0, A: g ? g.A : 0, grate: g ? g.grate : false, out: out[i], inn: into[i], terminal: !hasOut, sealed: !g && hasOut && p.lid !== 'open' && (p.type === 'MH' || p.type === 'JP' || p.type === 'ND' || p.lid === 'sealed'), plan: pitPlan(p.type, p.size) };   // (sealed: a manhole, a junction pit or a joint, its lid bolted down: what comes in goes on down the pipe, under pressure if it must)
    });
    for (const q of use) {
      const a = pits[q.us], b = pits[q.ds]; q.L = Math.max(0.5, Math.hypot(b.x - a.x, b.y - a.y)); q.assumed = false;
      const za = a.zs === a.zs ? a.zs : (a.sl != null ? a.sl : 0), zb2 = b.zs === b.zs ? b.zs : (b.sl != null ? b.sl : za - 0.01 * q.L);
      if (q.usIL == null) { q.usIL = a.type === 'HW' ? za : za - 0.6 - q.D; q.assumed = true; }
      if (q.dsIL == null) { q.dsIL = b.type === 'HW' ? zb2 : zb2 - 0.6 - q.D; q.assumed = true; if (q.dsIL > q.usIL - 0.005 * q.L) q.dsIL = q.usIL - 0.005 * q.L; }
      // (xk: the share of a second, different pipe that runs beside this one)
      const bw = q.w / 1000, a1 = bw > 0 ? bw * q.D : Math.PI * q.D * q.D / 4, r1 = bw > 0 ? a1 / (2 * (bw + q.D)) : q.D / 4;   // one barrel: its area and hydraulic radius running full
      q.S = (q.usIL - q.dsIL) / q.L; q.Ar = q.nb * a1 * q.xk; q.K = q.nb * a1 * Math.pow(r1, 2 / 3) / q.n * q.xk; q.Qfull = q.S > 0 ? q.K * Math.sqrt(q.S) : 0; q.Vfull = q.Ar > 0 ? q.Qfull / q.Ar : 0;
    }
    for (const p of pits) { const ils = []; if (p.out >= 0) ils.push(use[p.out].usIL); for (const k of p.inn) ils.push(use[k].dsIL); p.il = ils.length ? Math.min(...ils) : (p.zs === p.zs ? p.zs - 1 : 0); }
    const indeg = pits.map(p => p.inn.length), qu = [], order = []; for (let i = 0; i < nP; i++) if (!indeg[i]) qu.push(i);
    while (qu.length) { const i = qu.shift(); order.push(i); const k = out[i]; if (k >= 0) { const d = use[k].ds; if (--indeg[d] === 0) qu.push(d); } }
    for (let i = 0; i < nP; i++) if (!order.includes(i)) order.push(i);
    const mode = o.outlets || 'auto';
    for (const p of pits) p.toSurface = p.terminal && p.cell >= 0 && (mode === 'surface' || (mode === 'auto' && (p.type === 'HW' || p.type === 'ND')));   // (auto: a headwall, and the end of a pipe with no pit recorded there, put the water back on the surface above them)
    return { pits, pipes: use, order };
  }

  /* ================================================================ flood hazard (ARR 2019 Book 6 Chapter 7, combined curves) */
  function hazClass(d, v) { const dv = d * v; if (d <= 0.3 && v <= 2 && dv <= 0.3) return 1; if (d <= 0.5 && v <= 2 && dv <= 0.6) return 2; if (d <= 1.2 && v <= 2 && dv <= 0.6) return 3; if (d <= 2 && v <= 2 && dv <= 1) return 4; if (d <= 4 && v <= 4 && dv <= 4) return 5; return 6; }

  /* ================================================================ the solver
   * Rain on grid, with the local inertial form of the shallow water equations (Bates et al. 2010, de Almeida et al. 2012) on square cells:
   * flows per metre width on the cell faces, depths at the cell centres, an adaptive time step. Water leaves at the open edges at normal depth.
   * Pits take water from their cell (weir or orifice, whichever is less, with blockage); pipes carry it on up to their full-bore capacity under the head
   * available; what will not fit comes back up at the pit. Outlets put it back on the surface or take it out of the model. */
  class Sim {
    constructor(c) {
      const W = this.W = c.W, H = this.H = c.H, N = this.N = W * H; this.dx = c.dx; this.A = c.dx * c.dx;
      this.act = c.act; this.zb = new Float32Array(N); let nA = 0; for (let k = 0; k < N; k++) { if (c.act[k]) { this.zb[k] = c.zb[k]; nA++; } else this.zb[k] = 1e30; } this.nAct = nA;
      this.h = new Float32Array(N);
      if (!c.lean) { this.h2 = new Float32Array(N); this.fixQ = new Int32Array(2 * N + 8); this.fixS = new Uint8Array(N); this.qx = new Float32Array((W + 1) * H); this.qx2 = new Float32Array((W + 1) * H); this.qy = new Float32Array(W * (H + 1)); this.qy2 = new Float32Array(W * (H + 1)); }   // (lean: the graphics card holds these)
      this.u = new Float32Array(N); this.v = new Float32Array(N); this.maxH = new Float32Array(N); this.maxV = new Float32Array(N); this.maxDV = new Float32Array(N); this.maxHz = new Uint8Array(N); this.vNow = 0; this.dvNow = 0;
      this.n = c.n > 0 ? c.n : 0.04; this.nr = null; if (c.nGrid && c.nGrid.length === N) { const r = this.nr = new Float32Array(N), n0 = this.n * this.n; let any = false; for (let k = 0; k < N; k++) { const v = c.nGrid[k] > 0 ? c.nGrid[k] : this.n; r[k] = v * v / n0; if (Math.abs(r[k] - 1) < 1e-5) r[k] = 1; else any = true; } if (!any) this.nr = null; }   // (nr: each cell's roughness, as (n / the n of the whole surface)², where the surface types set it)
      this.hmin = c.hmin > 0 ? c.hmin : 0.001; this.alpha = c.alpha > 0 ? c.alpha : 0.55; this.sgC = c.sgCell && c.sgCell.length === 4 * N ? c.sgCell : null; this.sgX = this.sgC ? c.sgFx : null; this.sgY = this.sgC ? c.sgFy : null; this.sgs = !!this.sgC; this.adv = c.swe === 'full'; this.theta = c.theta != null ? c.theta : this.adv ? 1 : 0.9; this.frMax = c.frMax > 0 ? c.frMax : this.adv ? 2 : 1;   /* (the full shallow water equations: the convective terms and eddy viscosity, flow up to Froude 2) */
      this.dtMax = c.dtMax > 0 ? c.dtMax : Math.max(0.25, Math.min(5, c.dx / 1.5)); this.bcOpen = c.bcOpen !== false; this.sqS = Math.sqrt(c.bcSlope > 0 ? c.bcSlope : 0.01);
      this.fi = Math.min(1, Math.max(0, c.fi != null ? c.fi : 0.5)); this.fiC = c.fiGrid && c.fiGrid.length === N ? c.fiGrid : null; if (this.fiC) { let t = 0; for (let k = 0; k < N; k++) if (c.act[k]) t += this.fiC[k]; this.fiSum = t; } else this.fiSum = this.fi * this.nAct;   /* (each cell's impervious fraction, from the surface types) */ this.ilP = (c.ilP != null ? c.ilP : 10) / 1000; this.clP = (c.clP != null ? c.clP : 2.5) / 1000 / 3600; this.ilI = (c.ilI != null ? c.ilI : 1) / 1000; this.remP = this.ilP; this.remI = this.ilI;
      // the storm: depth (m) in each step, and its running total
      const st = c.storm || { stepMin: 5, mm: [] }; this.rs = st.stepMin * 60; this.rain = st.mm.map(v => v / 1000); this.cum = [0]; for (const v of this.rain) this.cum.push(this.cum[this.cum.length - 1] + v);
      this.tRain = this.rs * this.rain.length; this.tEnd = c.tEnd > 0 ? c.tEnd : this.tRain + 900;
      this.t = 0; this.steps = 0; this.hmax = 0; this.dt = 0; this.done = false; this.velEvery = 3;
      this.vol = { rain: 0, loss: 0, out: 0, cap: 0, sur: 0, toSurf: 0, left: 0, clip: 0 }; this.store = 0; this.wet = 0; this.hNow = 0; this.rainI = 0; this.rainCum = 0;
      // boundary faces: where a cell with ground meets the edge of the grid or a cell without a level
      const bx = [], by = [], W1 = W + 1, a = c.act;
      for (let j = 0; j < H; j++) for (let i = 0; i <= W; i++) { const l = i > 0 && a[j * W + i - 1], r = i < W && a[j * W + i]; if (l && !r) bx.push(j * W1 + i, j * W + i - 1, 1); else if (r && !l) bx.push(j * W1 + i, j * W + i, -1); }
      for (let j = 0; j <= H; j++) for (let i = 0; i < W; i++) { const s = j > 0 && a[(j - 1) * W + i], n = j < H && a[j * W + i]; if (s && !n) by.push(j * W + i, (j - 1) * W + i, 1); else if (n && !s) by.push(j * W + i, j * W + i, -1); }
      const om = c.bcMask && c.bcMask.length === N ? c.bcMask : null; this.bcMask = om;   // (an outflow boundary on part of the edge only: the other edge faces are closed)
      const keep = L => { if (!om) return L; const o = []; for (let k = 0; k < L.length; k += 3) if (om[L[k + 1]]) o.push(L[k], L[k + 1], L[k + 2]); return o; };
      this.bx = Int32Array.from(keep(bx)); this.by = Int32Array.from(keep(by));
      // the network
      this.wx = c.wx && c.wx.length ? c.wx : null; this.wy = c.wy && c.wy.length ? c.wy : null; this.sx = c.sx || null; this.sy = c.sy || null; this.ux = c.ux || null; this.uy = c.uy || null;   // sx, sy: the crest level of a check dam on a face (far below everything where there is none)   // cell faces a wall runs across: nothing passes them
      this.net = c.net || null;
      // flow gauges: the flow across each line, every step, from the faces it crosses and the pipes that pass under it; kept as the mean flow over each interval
      this.gauges = (c.gauges || []).map(g => ({ fx: Int32Array.from(g.fx || []), sx: Float32Array.from(g.sx || []), fy: Int32Array.from(g.fy || []), sy: Float32Array.from(g.sy || []), pk: Int32Array.from(g.pipes || []), sp: Float32Array.from(g.sp || []), qs: 0, qp: 0, vs: 0, vp: 0, ls: 0, lp: 0, hi: 0, thi: 0, lo: 0, tlo: 0, t: [0], s: [0], p: [0] }));
      this.gEvery = Math.max(2, this.tEnd / 900); this.gNext = this.gEvery; this.gLast = 0; this.gq = new Float64Array(this.gauges.length);
      if (this.net) { const P = this.net.pits.length, Q = this.net.pipes.length; this.pitCap = new Float32Array(P); this.pitSur = new Float32Array(P); this.pitIn = new Float64Array(P); this.pitFull = new Uint8Array(P); this.pitHGL = new Float64Array(P).fill(-1e9); this.pkHGL = new Float64Array(P).fill(-1e9); this.pipeQ = new Float32Array(Q); this.pipeCap = new Float32Array(Q);
        this.pkPipe = new Float32Array(Q); this.pkCap = new Float32Array(P); this.pkSur = new Float32Array(P); this.vCap = new Float64Array(P); this.vSur = new Float64Array(P); this.F = 1 - Math.min(0.95, Math.max(0, (c.blockage != null ? c.blockage : 50) / 100)); this.Ku = c.ku != null ? c.ku : 1.5;  this.dyn = c.netMode === 'dynamic'; this.netVol = 0; if (this.dyn) this.dynInit(); }
    }
    rainStep(dt) {   // rainfall excess (m) over this step, after the initial and continuing losses
      const t0 = this.t, t1 = t0 + dt, cumAt = t => { if (t >= this.tRain) return this.cum[this.cum.length - 1]; const k = Math.floor(t / this.rs); return this.cum[k] + this.rain[k] * (t / this.rs - k); };
      const dP = t0 >= this.tRain ? 0 : cumAt(t1) - cumAt(t0); this.rainI = dP / dt * 3.6e6; this.exD = 0; if (!(dP > 0)) return 0; this.rainCum += dP;
      let exI = dP; if (this.remI > 0) { const u = Math.min(this.remI, exI); this.remI -= u; exI -= u; }
      let exP = dP; if (this.remP > 0) { const u = Math.min(this.remP, exP); this.remP -= u; exP -= u; } if (exP > 0) exP = Math.max(0, exP - this.clP * dt);
      this.exD = exI - exP; const ex = exP + this.fi * this.exD, tot = exP * this.nAct + this.exD * this.fiSum; this.vol.rain += dP * this.nAct * this.A; this.vol.loss += (dP * this.nAct - tot) * this.A; return this.fiC ? exP : ex;   // (with a fraction for each cell, the pervious excess, and exD more on the impervious share: see update)
    }
    // the convective terms and the eddy viscosity for one face, as a change in its flow over the step: qo its flow, qb and qf the flows of the faces behind and ahead of it along the flow's axis,
    // ql and qr those beside it, qc the mean flow across it (from the four faces round it), hf its depth. First-order upwind; Smagorinsky viscosity (coefficient 0.5) with a constant
    // 0.05 m²/s, TUFLOW's defaults, kept within what the step can carry
    advTerm(qo, qb, qf, ql, qr, qc, hf, dt, dx) {
      const u = qo / hf, v = qc / hf, da = u >= 0 ? qo - qb : qf - qo, dc = v >= 0 ? qo - ql : qr - qo, S = (Math.abs(qf - qb) + Math.abs(qr - ql)) / (2 * dx * hf);
      let k = (0.05 + 0.25 * dx * dx * S) * dt / (dx * dx); if (k > 0.2) k = 0.2;
      return -dt / dx * (u * da + v * dc) + k * (qb + qf + ql + qr - 4 * qo);
    }
    step() {
      const W = this.W, H = this.H, dx = this.dx, zb = this.zb, h = this.h, act = this.act, W1 = W + 1;
      const n2 = this.n * this.n, nr = this.nr, hmin = this.hmin, th = this.theta, thc = (1 - th) * 0.5, fr = this.frMax;
      let dt = this.alpha * dx / (Math.sqrt(G * Math.max(this.hmax, 0.005)) * (this.adv ? 1 + this.frMax : 1)); if (dt > this.dtMax) dt = this.dtMax; if (this.t + dt >= this.tEnd) { dt = this.tEnd - this.t; this.done = true; } if (!(dt > 0)) { this.done = true; return; }
      const sgs = this.sgs, sgC = this.sgC, sgX = this.sgX, sgY = this.sgY, adv = this.adv, qx = this.qx, qy = this.qy, nx = this.qx2, ny = this.qy2, gdt = G * dt / dx, gf = G * dt * n2, sx = this.sx, sy = this.sy, ux = this.ux, uy = this.uy, cf = fr * Math.sqrt(G), cf2 = cf * cf, cw = Math.min(cf, 1.7), cw2 = cw * cw;   // the most a face passes: critical flow (and over a check dam, the weir rate if that is less), as a multiple of depth^1.5
      // flows across the faces between cells: east–west …
      for (let j = 0; j < H; j++) {
        let f = j * W1 + 1, c = j * W + 1; nx[f - 1] = 0;
        for (let i = 1; i < W; i++, f++, c++) {
          const hl = h[c - 1], hr = h[c]; if (hl <= hmin && hr <= hmin) { nx[f] = 0; continue; }
          let zl = zb[c - 1], zr = zb[c], el = zl + hl, er = zr + hr, zm = zl > zr ? zl : zr, wr = false, hf, fk = 0;
          if (sgs) { el = sgEta(sgC, 4 * (c - 1), hl); er = sgEta(sgC, 4 * c, hr); hf = sgDepth(sgX, 4 * f, el > er ? el : er); fk = sgK(sgX, 4 * f, el > er ? el : er); zm = sgX[4 * f]; if (sx !== null && sx[f] > zm) { const d = (el > er ? el : er) - sx[f]; if (d < hf) { hf = d; wr = true; } } }   // sub-grid: the levels in the cells, and the depth of flow over the face's own levels
          else { if (sx !== null && sx[f] > zm) { zm = sx[f]; wr = true; } hf = (el > er ? el : er) - zm; }   // a check dam on this face: water passes only over its crest, as over a weir
          if (ux !== null && hf > ux[f] - zm) hf = ux[f] - zm;   // under a building with an undercroft the opening stops at the soffit
          if (hf > hmin) { const qo = qx[f], g2 = nr === null ? gf : gf * 0.5 * (nr[c - 1] + nr[c]); let ad = 0; if (adv) { const qs = j > 0 ? qx[f - W1] : qo, qn = j < H - 1 ? qx[f + W1] : qo; ad = this.advTerm(qo, qx[f - 1], qx[f + 1], qs, qn, 0.25 * (qy[c - 1] + qy[c - 1 + W] + qy[c] + qy[c + W]), hf, dt, dx); }
            let q = (th * qo + thc * (qx[f - 1] + qx[f + 1]) - gdt * hf * (er - el) + ad) / (1 + g2 * (qo < 0 ? -qo : qo) / (sgs && fk > 0 && !wr ? fk * fk / hf : hf * hf * Math.cbrt(hf))); const h3 = hf * hf * hf; if (q * q > (wr ? cw2 : cf2) * h3) { const qm = (wr ? cw : cf) * Math.sqrt(h3); q = q > 0 ? qm : -qm; } nx[f] = q; }
          else nx[f] = 0;
        }
        nx[f] = 0;
      }
      // … and north–south
      for (let i = 0; i < W; i++) { ny[i] = 0; ny[H * W + i] = 0; }
      for (let j = 1; j < H; j++) {
        let f = j * W;
        for (let i = 0; i < W; i++, f++) {
          const hl = h[f - W], hr = h[f]; if (hl <= hmin && hr <= hmin) { ny[f] = 0; continue; }
          let zl = zb[f - W], zr = zb[f], el = zl + hl, er = zr + hr, zm = zl > zr ? zl : zr, wr = false, hf, fk = 0;
          if (sgs) { el = sgEta(sgC, 4 * (f - W), hl); er = sgEta(sgC, 4 * f, hr); hf = sgDepth(sgY, 4 * f, el > er ? el : er); fk = sgK(sgY, 4 * f, el > er ? el : er); zm = sgY[4 * f]; if (sy !== null && sy[f] > zm) { const d = (el > er ? el : er) - sy[f]; if (d < hf) { hf = d; wr = true; } } }
          else { if (sy !== null && sy[f] > zm) { zm = sy[f]; wr = true; } hf = (el > er ? el : er) - zm; }
          if (uy !== null && hf > uy[f] - zm) hf = uy[f] - zm;
          if (hf > hmin) { const qo = qy[f], g2 = nr === null ? gf : gf * 0.5 * (nr[f - W] + nr[f]); let ad = 0; if (adv) { const fw = j * W1 + i, fs = (j - 1) * W1 + i; ad = this.advTerm(qo, qy[f - W], qy[f + W], i > 0 ? qy[f - 1] : qo, i < W - 1 ? qy[f + 1] : qo, 0.25 * (qx[fs] + qx[fs + 1] + qx[fw] + qx[fw + 1]), hf, dt, dx); }
            let q = (th * qo + thc * (qy[f - W] + qy[f + W]) - gdt * hf * (er - el) + ad) / (1 + g2 * (qo < 0 ? -qo : qo) / (sgs && fk > 0 && !wr ? fk * fk / hf : hf * hf * Math.cbrt(hf))); const h3 = hf * hf * hf; if (q * q > (wr ? cw2 : cf2) * h3) { const qm = (wr ? cw : cf) * Math.sqrt(h3); q = q > 0 ? qm : -qm; } ny[f] = q; }
          else ny[f] = 0;
        }
      }
      if (this.wx) { const w = this.wx; for (let k = 0; k < w.length; k++) nx[w[k]] = 0; } if (this.wy) { const w = this.wy; for (let k = 0; k < w.length; k++) ny[w[k]] = 0; }
      // the open edges: out at normal depth
      const bx = this.bx, by = this.by, kb = this.bcOpen ? this.sqS / this.n : 0;
      for (let k = 0; k < bx.length; k += 3) { const hc = h[bx[k + 1]]; let q = 0; if (hc > hmin && kb > 0) { const cb = Math.cbrt(hc); q = hc * cb * cb * (nr === null ? kb : kb / Math.sqrt(nr[bx[k + 1]])); } nx[bx[k]] = q * bx[k + 2]; }
      for (let k = 0; k < by.length; k += 3) { const hc = h[by[k + 1]]; let q = 0; if (hc > hmin && kb > 0) { const cb = Math.cbrt(hc); q = hc * cb * cb * (nr === null ? kb : kb / Math.sqrt(nr[by[k + 1]])); } ny[by[k]] = q * by[k + 2]; }
      // new depths; if any cell would be drained below zero, hold its outflows back to what it has and work them again
      const ex = this.rainStep(dt), k1 = dt / dx, h2 = this.h2; this.update(nx, ny, h2, k1, ex, dx / dt * 0.999);
      if (this.gauges.length) for (let g = 0; g < this.gauges.length; g++) { const G_ = this.gauges[g]; let s = 0; for (let i = 0; i < G_.fx.length; i++) s += nx[G_.fx[i]] * G_.sx[i]; for (let i = 0; i < G_.fy.length; i++) s += ny[G_.fy[i]] * G_.sy[i]; this.gq[g] = s * dx; }
      let bo = 0; for (let k = 0; k < bx.length; k += 3) bo += nx[bx[k]] * bx[k + 2]; for (let k = 0; k < by.length; k += 3) bo += ny[by[k]] * by[k + 2]; this.vol.out += bo * dx * dt;
      this.h = h2; this.h2 = h; this.qx = nx; this.qx2 = qx; this.qy = ny; this.qy2 = qy;
      if (this.net) this.netStep(dt);
      if (this.gauges.length) this.gaugeStep(dt);
      this.t += dt; this.dt = dt; this.steps++;
      if (this.steps % this.velEvery === 0) this.velocities();
      if (this.done) this.flushMax();
    }
    // new depths from the face flows. A cell that would be drained below zero has its outflows held back to what it holds, and what its neighbours
    // were to get from it is taken off them again; a neighbour left short by that is treated the same way, until none is. (Only those cells are touched.)
    update(nx, ny, h2, k1, ex, av) {
      const W = this.W, H = this.H, h = this.h, act = this.act, W1 = W + 1, mx = this.maxH, Q = this.fixQ, st = this.fixS; let hm = 0, sum = 0, wet = 0, clip = 0, nq = 0; const fc = this.fiC, ed = this.exD || 0;
      for (let j = 0; j < H; j++) { let c = j * W, fw = j * W1;
        for (let i = 0; i < W; i++, c++, fw++) {
          if (!act[c]) { h2[c] = 0; continue; }
          const h0 = h[c]; if (h0 > mx[c]) mx[c] = h0;   // (the highest depth so far: the depth this step started from)
          let hn = h0 + k1 * (nx[fw] - nx[fw + 1] + ny[c] - ny[c + W]) + (fc ? ex + fc[c] * ed : ex);
          if (hn < 0) { if (hn < -1e-7) { h2[c] = hn; st[c] = 1; Q[nq++] = c; continue; } clip -= hn; hn = 0; }
          h2[c] = hn; sum += hn; if (hn > hm) hm = hn; if (hn > 0.01) wet++;
        } }
      for (let k = 0; k < nq; k++) {   // st: 1 waiting here with what it would be left with (not yet counted), 2 held back
        const c = Q[k]; if (st[c] !== 1) continue; const i = c % W, fw = c + ((c / W) | 0), qw = nx[fw], qe = nx[fw + 1], qs = ny[c], qn = ny[c + W];
        const o = (qw < 0 ? -qw : 0) + (qe > 0 ? qe : 0) + (qs < 0 ? -qs : 0) + (qn > 0 ? qn : 0), a = h[c] * av, f = o > a ? a / o : 1, g = (1 - f) * k1; let v = h2[c]; st[c] = 2;
        if (f < 1) for (let s = 0; s < 4; s++) {
          let d, nb; if (s === 0) { if (!(qw < 0)) continue; d = -qw * g; nx[fw] = qw * f; nb = i > 0 ? c - 1 : -1; } else if (s === 1) { if (!(qe > 0)) continue; d = qe * g; nx[fw + 1] = qe * f; nb = i < W - 1 ? c + 1 : -1; }
          else if (s === 2) { if (!(qs < 0)) continue; d = -qs * g; ny[c] = qs * f; nb = c - W; } else { if (!(qn > 0)) continue; d = qn * g; ny[c + W] = qn * f; nb = c + W < h2.length ? c + W : -1; }
          v += d; if (nb < 0 || !act[nb]) continue;
          const s0 = st[nb], o0 = h2[nb]; let w = o0 - d;
          if (s0 === 1) { h2[nb] = w; continue; }   // (it is waiting its turn already)
          if (w < 0) { if (w < -1e-7 && s0 !== 2) { sum -= o0; if (o0 > 0.01) wet--; h2[nb] = w; st[nb] = 1; Q[nq++] = nb; continue; } clip -= w; w = 0; }
          h2[nb] = w; sum -= o0 - w; if (o0 > 0.01 && !(w > 0.01)) wet--; if (s0 === 0) { st[nb] = 3; Q[nq++] = nb; }
        }
        if (v < 0) { clip -= v; v = 0; } h2[c] = v; sum += v; if (v > hm) hm = v; if (v > 0.01) wet++;
      }
      for (let k = 0; k < nq; k++) st[Q[k]] = 0;
      this.hmax = hm; this.store = sum * this.A; this.wet = wet; this.vol.clip += clip * this.A; this.nFix = nq;
    }
    gaugeStep(dt) {   // (this.gq: the surface flow across each gauge this step; the pipes are added here)
      const t1 = this.t + dt, take = t1 >= this.gNext - 1e-9 || this.done;
      for (let g = 0; g < this.gauges.length; g++) { const G_ = this.gauges[g]; let qp = 0; if (this.pipeQ) for (let i = 0; i < G_.pk.length; i++) qp += this.pipeQ[G_.pk[i]] * G_.sp[i]; const qs = this.gq[g], q = qs + qp;
        G_.qs = qs; G_.qp = qp; G_.vs += qs * dt; G_.vp += qp * dt; if (q > G_.hi) { G_.hi = q; G_.thi = t1; } if (q < G_.lo) { G_.lo = q; G_.tlo = t1; }
        if (take) { const span = t1 - this.gLast; G_.t.push(t1); G_.s.push(span > 0 ? (G_.vs - G_.ls) / span : qs); G_.p.push(span > 0 ? (G_.vp - G_.lp) / span : qp); G_.ls = G_.vs; G_.lp = G_.vp; } }
      if (take) { this.gLast = t1; this.gNext = t1 + this.gEvery; }
    }
    gaugeOut() { return this.gauges.length ? this.gauges.map(G_ => ({ t: Float32Array.from(G_.t), s: Float32Array.from(G_.s), p: Float32Array.from(G_.p), qs: G_.qs, qp: G_.qp, vs: G_.vs, vp: G_.vp, hi: G_.hi, thi: G_.thi, lo: G_.lo, tlo: G_.tlo })) : null; }
    flushMax() { const h = this.h, mx = this.maxH; for (let c = 0; c < h.length; c++) if (h[c] > mx[c]) mx[c] = h[c]; }   // (the depths as they stand, into the highest so far: for a look at them between steps)
    /* ---- the pipes as ESTRY does them (TUFLOW's 1D engine, as its manual describes it): unsteady flow in every pipe, water stored in the pits and in the pipes, losses at each pit that follow
       the bend through it and the flows into it, and each pit tied to its cell both ways. Each pipe carries Q under the momentum equation (gravity on the difference in water level along it,
       friction and the pit losses, held back semi-implicitly); each pit's level H rises and falls with what flows in and out over its storage: its own plan area, and half the water surface
       of each part-full pipe at it (none once the pipe runs full: then only the pit holds it, and the pressure rises fast, as in a real network). Inlets take water from the cell above them
       (weir or orifice, the orifice on the head over the water in the pit, so a pit that has filled takes less), and a pit whose level rises over the water on its cell spills back up through
       its grate or lid; sealed lids hold, and the head in them can rise above the ground. Outlets onto the surface take the level of the water on their cell as their tailwater; ends that leave
       the model run free. The 1D steps are cut finer than the 2D step wherever a pipe needs it. */
    dynInit() {
      const N = this.net, P = N.pits, Q = N.pipes, nP = P.length; this.Hn = new Float64Array(nP); this.Vn = new Float64Array(nP); this.Ap = new Float64Array(nP); this.Kb = new Float64Array(nP); this.Qd = new Float64Array(Q.length); this.capD = new Float64Array(nP); this.surD = new Float64Array(nP); this.qIn = new Float64Array(nP); this.qLat = new Float64Array(nP);
      for (const p of P) { const pl = p.plan || [1, 1, 0], A = pl[2] ? Math.PI * pl[0] * pl[0] / 4 : pl[0] * pl[1], k = p.n || 1; this.Ap[p.i] = Math.max(0.3, Math.min(6, A)) * k; this.Hn[p.i] = p.il;
        if (p.out < 0 || !p.inn.length) { this.Kb[p.i] = p.out < 0 ? 0 : this.Ku; continue; }   // (a pit with no pipe coming in: the water drops in from the surface, the loss the Model pane sets)
        const o = Q[p.out], b = P[o.ds]; let main = p.inn[0]; for (const k of p.inn) if (Q[k].D * (Q[k].nb || 1) > Q[main].D * (Q[main].nb || 1)) main = k; const a = P[Q[main].us];
        const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y, l1 = Math.hypot(ux, uy) || 1, l2 = Math.hypot(vx, vy) || 1, cs = (ux * vx + uy * vy) / (l1 * l2);
        this.Kb[p.i] = 0.3 + 1.2 * (1 - Math.max(-1, Math.min(1, cs))); this.mainIn = this.mainIn || new Int32Array(nP).fill(-1); this.mainIn[p.i] = main; }
      if (!this.mainIn) this.mainIn = new Int32Array(nP).fill(-1);
      for (const q of Q) { q.box = (q.w || 0) > 0; q.bw = (q.w || 0) / 1000; const nb = q.nb || 1, xk = q.xk || 1; q.m = nb * xk; }
    }
    // one barrel at depth y (m): flow area, wetted perimeter, water surface width; times the barrels
    pipeGeom(q, y) { const D = q.D, m = q.m; if (y <= 0) return [0, 0, 0]; if (q.box) { const w = q.bw; if (y >= D) return [m * w * D, m * 2 * (w + D), 0]; return [m * w * y, m * (w + 2 * y), m * w]; }
      if (y >= D) return [m * Math.PI * D * D / 4, m * Math.PI * D, 0]; const t = 2 * Math.acos(1 - 2 * y / D); return [m * D * D / 8 * (t - Math.sin(t)), m * D * t / 2, m * D * Math.sin(t / 2)]; }
    // the water a pit holds at level H: its own plan area, and half of each pipe at it, filled level to H (so the pipes' storage moves with the pits' levels); and the level that holds V
    pitVol(i, H) { const p = this.net.pits[i], Q = this.net.pipes; let v = this.Ap[i] * Math.max(0, H - p.il); if (p.out >= 0) { const o = Q[p.out]; v += 0.5 * o.L * this.pipeGeom(o, Math.min(o.D, Math.max(0, H - o.usIL)))[0]; } for (const k of p.inn) { const q = Q[k]; v += 0.5 * q.L * this.pipeGeom(q, Math.min(q.D, Math.max(0, H - q.dsIL)))[0]; } return v; }
    pitLevel(i, V, H0) { const p = this.net.pits[i]; if (V <= 0) return p.il; let H = Math.max(p.il, H0), lo = p.il, hi = Infinity;
      for (let it = 0; it < 30; it++) { const f = this.pitVol(i, H) - V; if (Math.abs(f) < 1e-9 * (1 + V)) break; if (f > 0) hi = H; else lo = H; const st = this.stA[i] > 0 && it === 0 ? this.stA[i] : this.Ap[i]; let Hn = H - f / Math.max(this.Ap[i], st); if (!(Hn > lo && Hn < hi)) Hn = hi < Infinity ? 0.5 * (lo + hi) : lo + 2 * (H - lo + 0.01); H = Hn; } return H; }
    netStepDyn(dt) {
      const N = this.net, P = N.pits, Q = N.pipes, h = this.h, A = this.A, zb = this.zb, F = this.F, H = this.Hn, Qd = this.Qd, nP = P.length, nQ = Q.length, cap = this.capD, sur = this.surD, qIn = this.qIn, qLat = this.qLat;
      // the step for the pipes: fine enough for the fastest wave and for the stiffest pipe between two pits
      let d1 = dt; for (const q of Q) { const a = P[q.us], b = P[q.ds], yu = Math.min(q.D, Math.max(0, H[q.us] - q.usIL)), yd = Math.min(q.D, Math.max(0, H[q.ds] - q.dsIL)), g = this.pipeGeom(q, Math.max(yu, yd, 0.05 * q.D)), Am = g[0];
        const As = Math.min(this.Ap[q.us], b.out >= 0 || !(b.toSurface || b.cell < 0) ? this.Ap[q.ds] : 1e9), v = Am > 0 ? Math.abs(Qd[q.k]) / Am : 0, c = Math.sqrt(G * (g[2] > 0 ? Am / g[2] : q.D));
        const t1 = 0.7 * q.L / (v + c), t2 = 0.45 * Math.sqrt(q.L * As / (G * Am)); if (t1 < d1) d1 = t1; if (t2 < d1) d1 = t2; }
      const ns = Math.min(240, Math.max(1, Math.ceil(dt / Math.max(1e-3, d1)))), ds = dt / ns; cap.fill(0); sur.fill(0);
      const stA = this.stA || (this.stA = new Float64Array(nP));
      for (let s = 0; s < ns; s++) {
        // each pit's storage for this step: its plan area and half the water surface of each part-full pipe at it
        for (const p of P) { const i = p.i; let st = this.Ap[i]; if (p.out >= 0) { const o = Q[p.out]; st += 0.5 * this.pipeGeom(o, Math.min(o.D, Math.max(0, H[i] - o.usIL)))[2] * o.L; } for (const k of p.inn) { const qq = Q[k]; st += 0.5 * this.pipeGeom(qq, Math.min(qq.D, Math.max(0, H[i] - qq.dsIL)))[2] * qq.L; } stA[i] = st; }
        // the exchange with the surface: inlets take water in, pits that have filled spill back up
        for (const p of P) { const i = p.i, c = p.cell; if (c < 0 || (p.out < 0 && (p.toSurface || p.cell < 0) && !p.inlet)) continue; const zg = zb[c], d = h[c], ws = zg + d; let e = 0;
          if (p.out < 0 && p.toSurface) continue;
          if (H[i] < ws - 1e-4 && p.inlet && d > 0.002) { let de = d; if (!p.grate && p.out >= 0) { const il = Q[p.out].usIL - zg; if (il > 0) de = d - il; }
            if (de > 0.002) { const f = p.grate ? F : 1, ho = ws - Math.max(H[i], zg + (de < d ? d - de : 0)); e = ho > 0 ? f * Math.min(1.66 * p.P * de * Math.sqrt(de), 0.67 * p.A * Math.sqrt(2 * G * ho)) : 0; const lim = 0.5 * d * A / ds; if (e > lim) e = lim; } }
          else if (H[i] > ws + 1e-4 && !p.sealed) { const ao = p.inlet ? Math.max(0.05, p.A) : 0.35, room = Math.max(0, this.Vn[i] - this.pitVol(i, ws)) / ds; e = -Math.min(0.6 * ao * Math.sqrt(2 * G * (H[i] - ws)), room); }
          if (e !== 0) { h[c] = Math.max(0, h[c] - e * ds / A); if (p.out < 0) { this.vol.left += e * ds; this.netVol -= e * ds; } else { this.Vn[i] += e * ds; H[i] = this.pitLevel(i, this.Vn[i], H[i]); } if (e > 0) cap[i] += e * ds; else sur[i] -= e * ds; } }
        // each pipe: Q from the levels at its ends, friction and the pit losses (semi-implicit)
        for (const q of Q) { const k = q.k, a = P[q.us], b = P[q.ds]; let hu = Math.max(H[q.us], q.usIL), hd;
          if (b.out < 0) { const c = b.cell; hd = b.toSurface && c >= 0 ? (zb[c] <= q.dsIL ? Math.max(zb[c] + h[c], q.dsIL) : q.dsIL + h[c]) : q.dsIL; }   /* (an outlet onto the surface: the water on its cell over the invert, or over the ground where that is lower) */ else hd = Math.max(H[q.ds], q.dsIL);
          if (hd > hu && H[q.ds] <= q.dsIL && b.out >= 0) hd = hu;
          const yu = Math.min(q.D, hu - q.usIL), yd = Math.min(q.D, hd - q.dsIL), gu = this.pipeGeom(q, yu), gd = this.pipeGeom(q, yd), Am = 0.5 * (gu[0] + gd[0]), Pm = 0.5 * (gu[1] + gd[1]);
          if (Am < 1e-5) { Qd[k] = 0; continue; } const R = Am / Math.max(1e-6, Pm), q0 = Qd[k], kin = this.Kb[q.us] + (q0 > 0 && b.out < 0 ? 1 : 0), aq = Math.abs(q0);
          let qn = (q0 + ds * G * Am * (hu - hd) / q.L) / (1 + ds * G * q.n * q.n * aq / (Am * Math.pow(R, 4 / 3)) + ds * kin * aq / (2 * Am * q.L));
          const vm = 8 * Am; if (qn > vm) qn = vm; else if (qn < -vm) qn = -vm;
          if (qn > 0 && H[q.us] <= q.usIL + 1e-6) qn = 0; Qd[k] = qn; }
        // no pit gives more than it holds
        qIn.fill(0); for (const q of Q) { const v = Qd[q.k]; if (v > 0) qIn[q.ds] += v; else qIn[q.us] -= v; }
        for (const q of Q) { const v = Qd[q.k]; let i = v > 0 ? q.us : q.ds; if (v === 0) continue; const pi = P[i]; if (pi.out < 0 && (pi.toSurface || pi.cell < 0)) continue;
          const avail = this.Vn[i] / ds + qIn[i]; if (Math.abs(v) > avail) Qd[q.k] = Math.sign(v) * avail; }
        // the pits: what flows in less what flows out, over their storage; outlets hand theirs on
        for (const p of P) { const i = p.i; let net = 0; if (p.out >= 0) net -= Qd[Q[p.out].k];
          let lat = 0; for (const k of p.inn) { const v = Qd[k]; net += v; if (k !== this.mainIn[i]) lat += Math.abs(v); } qLat[i] = lat;
          if (p.out < 0) { if (p.toSurface && p.cell >= 0) { const c = p.cell; h[c] = Math.max(0, h[c] + net * ds / A); this.vol.toSurf += net * ds; H[i] = Math.max(p.il, zb[c] <= p.il ? zb[c] + h[c] : p.il + h[c]); this.netVol -= net * ds; }
            else { this.vol.left += net * ds; this.netVol -= net * ds; H[i] = p.il; } continue; }
          this.Vn[i] += net * ds; if (this.Vn[i] < 0) { this.netClip = (this.netClip || 0) - this.Vn[i]; this.Vn[i] = 0; } H[i] = this.pitLevel(i, this.Vn[i], H[i]); }
        // the loss at each pit follows its flows: more with water coming in from the side or from the surface
        for (const p of P) if (p.out >= 0 && p.inn.length) { const qo = Math.max(1e-4, Math.abs(Qd[Q[p.out].k])), b0 = this.Kb0 || (this.Kb0 = Float64Array.from(this.Kb)); this.Kb[p.i] = Math.min(6, b0[p.i] + 0.5 * qLat[p.i] / qo + 0.5 * (cap[p.i] / Math.max(1e-9, ds * (s + 1))) / qo); }
      }
      // the record, as the quick network keeps it
      for (const p of P) { const i = p.i, c = p.cell, cp = cap[i] / dt, sp = sur[i] / dt; this.pitCap[i] = cp; this.pitSur[i] = p.terminal ? 0 : sp; this.vol.cap += cap[i]; this.netVol += cap[i] - sur[i]; if (!p.terminal) this.vol.sur += sur[i]; this.vCap[i] += cap[i]; this.vSur[i] += p.terminal ? 0 : sur[i];
        if (cp > this.pkCap[i]) this.pkCap[i] = cp; if (!p.terminal && sp > this.pkSur[i]) this.pkSur[i] = sp; this.pitHGL[i] = H[i]; if (H[i] > this.pkHGL[i]) this.pkHGL[i] = H[i];
        this.pitFull[i] = p.out >= 0 && H[i] > Q[p.out].usIL + Q[p.out].D ? 1 : 0; if (c >= 0 && h[c] > this.maxH[c]) this.maxH[c] = h[c]; let qi = 0; for (const k of p.inn) if (Qd[k] > 0) qi += Qd[k]; this.pitIn[i] = qi; }
      for (const q of Q) { const v = Qd[q.k]; this.pipeQ[q.k] = v; this.pipeCap[q.k] = q.Qfull; if (Math.abs(v) > this.pkPipe[q.k]) this.pkPipe[q.k] = Math.abs(v); }
    }
    netStep(dt) {
      if (this.dyn) return this.netStepDyn(dt);
      const N = this.net, h = this.h, A = this.A, pits = N.pits, pipes = N.pipes, F = this.F, Ku = this.Ku, zb = this.zb; this.pitIn.fill(0);
      for (const i of N.order) {
        const p = pits[i], c = p.cell, d = c >= 0 ? h[c] : 0, inflow = this.pitIn[i]; let cap = 0, sur = 0;
        let pot = 0, de = d; if (p.inlet && !p.grate && p.out >= 0 && c >= 0) { const il = pipes[p.out].usIL - zb[c]; if (il > 0) de = d - il; }   // a culvert inlet takes water once it is over the pipe invert
        if (p.inlet && c >= 0 && de > 0.002) { const f = p.grate ? F : 1; pot = f * Math.min(1.66 * p.P * de * Math.sqrt(de), 0.67 * p.A * Math.sqrt(2 * G * de)); const lim = 0.5 * de * A / dt; if (pot > lim) pot = lim; }
        if (p.out >= 0) {
          const q = pipes[p.out], b = pits[q.ds], hus = (c >= 0 ? zb[c] : p.sl) + d;
          let tw = q.dsIL + q.D; if (b.sealed) { if (this.pitHGL[q.ds] > tw) tw = this.pitHGL[q.ds]; } else if (b.cell >= 0) { const wl = zb[b.cell] + h[b.cell]; if ((b.toSurface || this.pitFull[q.ds]) && wl > tw) tw = wl; }   /* (below a sealed pit, the head in it, which can stand above the ground) */
          const dH = hus - tw, Qc = dH > 0 ? Math.sqrt(dH / (q.L / (q.K * q.K) + Ku / (2 * G * q.Ar * q.Ar))) : 0; let Q;
          if (p.sealed) { Q = inflow; const rq = q.L / (q.K * q.K) + Ku / (2 * G * q.Ar * q.Ar); this.pitHGL[i] = tw + Q * Q * rq; if (this.pitHGL[i] > this.pkHGL[i]) this.pkHGL[i] = this.pitHGL[i]; this.pitFull[i] = Q > Qc ? 1 : 0; }   /* (all of it on down the pipe: the head in the pit rises to drive it) */
          else if (inflow + pot <= Qc) { Q = inflow + pot; cap = pot; this.pitFull[i] = 0; } else if (inflow <= Qc) { Q = Qc; cap = Qc - inflow; this.pitFull[i] = 1; } else { Q = Qc; sur = inflow - Qc; this.pitFull[i] = 1; }
          this.pipeQ[q.k] = Q; this.pipeCap[q.k] = Qc; if (Q > this.pkPipe[q.k]) this.pkPipe[q.k] = Q; this.pitIn[q.ds] += Q;
        } else if (p.toSurface) { sur = inflow; this.vol.toSurf += inflow * dt; }
        else { cap = pot; this.vol.left += (inflow + cap) * dt; }
        if (c >= 0) { const hn = h[c] + (sur - cap) * dt / A; h[c] = hn > 0 ? hn : 0; if (h[c] > this.maxH[c]) this.maxH[c] = h[c]; } else if (sur > 0) { this.vol.left += sur * dt; sur = 0; }
        this.pitCap[i] = cap; this.pitSur[i] = p.terminal ? 0 : sur; this.vol.cap += cap * dt; if (!p.terminal) this.vol.sur += sur * dt; this.vCap[i] += cap * dt; this.vSur[i] += (p.terminal ? 0 : sur) * dt;
        if (cap > this.pkCap[i]) this.pkCap[i] = cap; if (!p.terminal && sur > this.pkSur[i]) this.pkSur[i] = sur;
      }
    }
    velocities() {   // speeds at the cell centres (each face flow over the depth of flow at that face), and the running maxima of speed and hazard
      const W = this.W, H = this.H, h = this.h, zb = this.zb, qx = this.qx, qy = this.qy, u = this.u, v = this.v, W1 = W + 1, mv = this.maxV, mz = this.maxHz, md = this.maxDV, act = this.act, hmin = this.hmin;
      for (let j = 0; j < H; j++) { let c = j * W, fw = j * W1;
        for (let i = 0; i < W; i++, c++, fw++) {
          const hc = h[c]; if (hc < 0.003 || !act[c]) { u[c] = 0; v[c] = 0; continue; }
          if (this.sgs) { let a = 0.5 * (qx[fw] + qx[fw + 1]) / hc, b = 0.5 * (qy[c] + qy[c + W]) / hc; const s2 = a * a + b * b; if (s2 > 100) { const k = 10 / Math.sqrt(s2); a *= k; b *= k; } u[c] = a; v[c] = b; const sp = Math.sqrt(s2 > 100 ? 100 : s2); if (sp > mv[c]) mv[c] = sp; if (hc > 0.02) { const zc = hazClass(hc, sp), dv = hc * sp; if (zc > mz[c]) mz[c] = zc; if (dv > md[c]) md[c] = dv; } continue; }   // (sub-grid: the flow over the cell's mean depth)
          const z = zb[c], e = z + hc; let a = 0, b = 0, q, n, hf;
          q = qx[fw]; if (q !== 0) { if (i > 0 && act[c - 1]) { n = zb[c - 1]; hf = Math.max(e, n + h[c - 1]) - Math.max(z, n); } else hf = hc; if (hf > hmin) a += q / hf; }
          q = qx[fw + 1]; if (q !== 0) { if (i < W - 1 && act[c + 1]) { n = zb[c + 1]; hf = Math.max(e, n + h[c + 1]) - Math.max(z, n); } else hf = hc; if (hf > hmin) a += q / hf; }
          q = qy[c]; if (q !== 0) { if (j > 0 && act[c - W]) { n = zb[c - W]; hf = Math.max(e, n + h[c - W]) - Math.max(z, n); } else hf = hc; if (hf > hmin) b += q / hf; }
          q = qy[c + W]; if (q !== 0) { if (j < H - 1 && act[c + W]) { n = zb[c + W]; hf = Math.max(e, n + h[c + W]) - Math.max(z, n); } else hf = hc; if (hf > hmin) b += q / hf; }
          a *= 0.5; b *= 0.5; const s2 = a * a + b * b; if (s2 > 100) { const k = 10 / Math.sqrt(s2); a *= k; b *= k; }
          u[c] = a; v[c] = b; const sp = Math.sqrt(a * a + b * b); if (sp > mv[c]) mv[c] = sp;
          if (hc > 0.02) { const zc = hazClass(hc, sp), dv = hc * sp; if (zc > mz[c]) mz[c] = zc; if (dv > md[c]) md[c] = dv; }
        } }
    }
    frame() {   // the state packed small: depth in millimetres, velocity in millimetres a second
      this.velocities(); const N = this.N, h = this.h, u = this.u, v = this.v, H = new Uint16Array(N), U = new Int16Array(N), V = new Int16Array(N);
      let vm = 0, dm = 0;
      for (let k = 0; k < N; k++) { const hk = h[k], d = hk * 1000 + 0.5; H[k] = d > 65535 ? 65535 : d; U[k] = u[k] * 1000; V[k] = v[k] * 1000; if (hk > 0.02) { const sp = Math.sqrt(u[k] * u[k] + v[k] * v[k]); if (sp > vm) vm = sp; if (hk * sp > dm) dm = hk * sp; } }
      this.vNow = vm; this.dvNow = dm; return { h: H, u: U, v: V };
    }
    stats() {
      const v = this.vol, s = { t: this.t, tEnd: this.tEnd, tRain: this.tRain, steps: this.steps, dt: this.dt, rainMm: this.rainCum * 1000, rainI: this.t >= this.tRain ? 0 : this.rainI, store: this.store, wetArea: this.wet * this.A, hmax: this.hmax, vmax: this.vNow, dvmax: this.dvNow,
        rain: v.rain, loss: v.loss, out: v.out, cap: v.cap, sur: v.sur, toSurf: v.toSurf, left: v.left, clip: v.clip, netStore: this.netVol || 0 };
      s.err = v.rain - v.loss - v.out - v.left - s.store - s.netStore + v.clip; return s;
    }
    netState() { if (!this.net) return null; return { pipeQ: this.pipeQ.slice(), pipeCap: this.pipeCap.slice(), pitCap: this.pitCap.slice(), pitSur: this.pitSur.slice() }; }
    netPeaks() { if (!this.net) return null; return { pkPipe: this.pkPipe.slice(), pkCap: this.pkCap.slice(), pkSur: this.pkSur.slice(), vCap: Array.from(this.vCap), vSur: Array.from(this.vSur) }; }
  }

  /* ================================================================ the simulation as a service: messages in, frames out (a Web Worker, or the page itself) */

  /* ================================================================ the same solver on the graphics card (WebGL2)
   * Depths, face flows and the running maxima live in float textures; each step is three passes over the grid (the face flows; how far each cell's
   * outflows must be held back so it is not drained below zero; the new depths), then a small read-back of the deepest water (for the next time step)
   * and of the depth at each pit, so the pits and pipes are worked on the processor exactly as before. The whole state is read back only for a frame. */
  let GLX = null;
  function gpuContext() {
    if (GLX) return GLX.lost ? null : GLX;
    let cv = null; try { cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : typeof document !== 'undefined' ? document.createElement('canvas') : null; } catch (e) { cv = null; }
    if (!cv) return null; let gl = null; try { gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false }); } catch (e) { gl = null; }
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    let name = ''; try { const d = gl.getExtension('WEBGL_debug_renderer_info'); name = String(gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || ''); } catch (e) { name = ''; }
    const m = /ANGLE \(([^,]+), ([^,(]+?)(?: \(0x[0-9a-fA-F]+\))?(?: Direct3D| OpenGL| Vulkan| Metal|,|$)/.exec(name), nice = (m ? m[2] : name).replace(/\s+/g, ' ').trim().slice(0, 60);
    GLX = { gl, cv, lost: false, progs: {}, maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE) | 0, name: nice, full: name, soft: /swiftshader|llvmpipe|software|basic render/i.test(name), kind: gpuKind(name), vendor: m ? m[1].trim() : '', vao: gl.createVertexArray() };
    if (cv.addEventListener) cv.addEventListener('webglcontextlost', e => { e.preventDefault(); GLX.lost = true; });
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.DITHER); gl.pixelStorei(gl.PACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    return GLX;
  }
  // what sort of card a renderer name is: 'dedicated' (a card of its own: NVIDIA, AMD Radeon RX or Pro, Intel Arc), 'built-in' (part of the processor: Intel UHD or Iris,
  // AMD Radeon Graphics, Apple silicon, a phone's), 'software' (no card: the browser drawing on the processor), or 'unknown'
  function gpuKind(name) {
    const s = String(name || '').toLowerCase(); if (!s) return 'unknown';
    if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(s)) return 'software';
    if (/nvidia|geforce|quadro|rtx|gtx|tesla|titan/.test(s) || /intel.*\barc\b|\barc a\d/.test(s) || /radeon.*\b(rx|pro|r9|r7|vii|hd \d{4})\b|firepro|radeon \d{4}m?\b(?!.*graphics)/.test(s)) return 'dedicated';
    if (/intel|apple|mali|adreno|powervr|radeon\(tm\) graphics|radeon graphics|vega \d|radeon \d{3}m/.test(s)) return 'built-in';
    return 'unknown';
  }
  const GS_HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D;\n';
  const GS_QUAD = GS_HEAD + 'void main(){ vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); gl_Position = vec4(p, 0.0, 1.0); }';
  const GS_VEL = `
    uniform float uSgs;
    float faceDepth(ivec2 n, float e, float z, float hc) { if (uSgs > 0.5) return hc; if (n.x < 0 || n.y < 0 || n.x >= uSize.x || n.y >= uSize.y) return hc; vec4 t = texelFetch(uZ, n, 0); if (t.g < 0.5) return hc; return max(e, t.r + texelFetch(uH, n, 0).r) - max(z, t.r); }
    vec2 vel(ivec2 p, float hc, float z) {   /* the speed at a cell centre: each face flow over the depth of flow at that face, halved */
      float e = z + hc, a = 0.0, b = 0.0, hf; vec2 q = texelFetch(uQ, p, 0).rg; float qe = texelFetch(uQ, p + ivec2(1, 0), 0).r, qn = texelFetch(uQ, p + ivec2(0, 1), 0).g;
      if (q.r != 0.0) { hf = faceDepth(p - ivec2(1, 0), e, z, hc); if (hf > uHmin) a += q.r / hf; }
      if (qe != 0.0) { hf = p.x < uSize.x - 1 ? faceDepth(p + ivec2(1, 0), e, z, hc) : hc; if (hf > uHmin) a += qe / hf; }
      if (q.g != 0.0) { hf = faceDepth(p - ivec2(0, 1), e, z, hc); if (hf > uHmin) b += q.g / hf; }
      if (qn != 0.0) { hf = p.y < uSize.y - 1 ? faceDepth(p + ivec2(0, 1), e, z, hc) : hc; if (hf > uHmin) b += qn / hf; }
      a *= 0.5; b *= 0.5; float s2 = a * a + b * b; if (s2 > 100.0) { float k = 10.0 / sqrt(s2); a *= k; b *= k; } return vec2(a, b); }`;
  const GS = {
    // the flow across the west and the south face of each cell (the edge of the grid has a column and a row of faces to itself)
    flux: fs => GS_HEAD + (fs ? '#define FACES\n' : '') + `uniform sampler2D uH, uZ, uQ, uS, uCq, uFq, uGq; uniform ivec2 uSize; uniform float uGdt, uGf, uTh, uThc, uHmin, uCf, uCw, uKb, uAdv, uDtdx, uDt, uDx, uSgs; out vec4 o;
    float sgEta(vec4 q, float h) { if (!(h > 0.0)) return q.x; float e = 4.0 * h + q.x; if (e <= q.y) return e; e = (4.0 * h + q.x + q.y) / 2.0; if (e <= q.z) return e; e = (4.0 * h + q.x + q.y + q.z) / 3.0; if (e <= q.w) return e; return (4.0 * h + q.x + q.y + q.z + q.w) / 4.0; }
    float sgD(vec4 p, float e) { return 0.25 * (max(e - p.x, 0.0) + max(e - p.y, 0.0) + max(e - p.z, 0.0) + max(e - p.w, 0.0)); }
    float sgK(vec4 p, float e) { vec4 d = max(vec4(e) - p, vec4(0.0)); return 0.25 * dot(d * pow(d, vec4(0.6666667)), vec4(1.0)); }
    float advT(float qo, float qb, float qf, float ql, float qr, float qc, float hf) { float u = qo / hf, v = qc / hf, da = u >= 0.0 ? qo - qb : qf - qo, dc = v >= 0.0 ? qo - ql : qr - qo, S = (abs(qf - qb) + abs(qr - ql)) / (2.0 * uDx * hf); float k = min(0.2, (0.05 + 0.25 * uDx * uDx * S) * uDt / (uDx * uDx)); return -uDtdx * (u * da + v * dc) + k * (qb + qf + ql + qr - 4.0 * qo); }
    vec2 QQ(ivec2 s) { ivec2 n = textureSize(uQ, 0); return s.x < 0 || s.y < 0 || s.x >= n.x || s.y >= n.y ? vec2(0.0) : texelFetch(uQ, s, 0).rg; }
    void cell(ivec2 p, out float h, out float z, out bool a, out float r) { if (p.x < 0 || p.y < 0 || p.x >= uSize.x || p.y >= uSize.y) { h = 0.0; z = 1e30; a = false; r = 1.0; return; } vec4 t = texelFetch(uZ, p, 0); z = t.r; a = t.g > 0.5; r = t.a; h = texelFetch(uH, p, 0).r; if (uSgs > 0.5 && a) z = sgEta(texelFetch(uCq, p, 0), h) - h; }
    float face(float hl, float zl, bool al, float rl, float hr, float zr, bool ar, float rr, float qo, float qn, float crest, float soff, vec4 nb, float qc, vec4 fq) {
      if (al && ar) { if (hl <= uHmin && hr <= uHmin) return 0.0;
        float el = zl + hl, er = zr + hr, zm = max(zl, zr), hf; bool wr = false;
        float fk = 0.0; if (uSgs > 0.5) { float e = max(el, er); zm = fq.x; hf = sgD(fq, e); fk = sgK(fq, e); if (crest > zm) { float d = e - crest; if (d < hf) { hf = d; wr = true; } } hf = min(hf, soff - zm); }   /* sub-grid: the depth of flow over the face's own levels */
        else { if (crest > zm) { zm = crest; wr = true; } hf = min(max(el, er) - zm, soff - zm); }   /* a check dam (or a wall, a crest out of reach) on the face */
        if (!(hf > uHmin)) return 0.0;   /* under an undercroft the opening stops at the soffit */
        float ad = uAdv > 0.5 ? advT(qo, nb.x, nb.y, nb.z, nb.w, qc, hf) : 0.0;
        float q = (uTh * qo + uThc * qn - uGdt * hf * (er - el) + ad) / (1.0 + uGf * 0.5 * (abs(rl) + abs(rr)) * abs(qo) / (uSgs > 0.5 && fk > 0.0 && !wr ? fk * fk / hf : hf * hf * pow(hf, 0.33333334))), qm = (wr ? uCw : uCf) * hf * sqrt(hf); return clamp(q, -qm, qm); }
      if (!(uKb > 0.0)) return 0.0;   /* an open edge: out at normal depth */
      if (al) return hl > uHmin && rl > 0.0 ? hl * pow(hl, 0.6666667) * uKb / sqrt(rl) : 0.0; if (ar) return hr > uHmin && rr > 0.0 ? -hr * pow(hr, 0.6666667) * uKb / sqrt(rr) : 0.0; return 0.0; }
    void main() { ivec2 p = ivec2(gl_FragCoord.xy); float hc, zc, hw, zw, hs, zs, rc, rw, rs; bool ac, aw, asf; cell(p, hc, zc, ac, rc); cell(p - ivec2(1, 0), hw, zw, aw, rw); cell(p - ivec2(0, 1), hs, zs, asf, rs);
      vec2 q0 = texelFetch(uQ, p, 0).rg; float qxn = (p.x > 0 ? texelFetch(uQ, p - ivec2(1, 0), 0).r : 0.0) + (p.x < uSize.x ? texelFetch(uQ, p + ivec2(1, 0), 0).r : 0.0), qyn = (p.y > 0 ? texelFetch(uQ, p - ivec2(0, 1), 0).g : 0.0) + (p.y < uSize.y ? texelFetch(uQ, p + ivec2(0, 1), 0).g : 0.0);
      #ifdef FACES
      vec4 s = texelFetch(uS, p, 0);
      #else
      vec4 s = vec4(-1e30, -1e30, 1e30, 1e30);
      #endif
      vec4 nx4 = vec4(0.0), ny4 = vec4(0.0); float cx = 0.0, cy = 0.0;
      if (uAdv > 0.5) { ivec2 e = ivec2(1, 0), n = ivec2(0, 1); nx4 = vec4(QQ(p - e).r, QQ(p + e).r, p.y > 0 ? QQ(p - n).r : q0.r, p.y < uSize.y - 1 ? QQ(p + n).r : q0.r); cx = 0.25 * (QQ(p - e).g + QQ(p - e + n).g + q0.g + QQ(p + n).g);
        ny4 = vec4(QQ(p - n).g, QQ(p + n).g, p.x > 0 ? QQ(p - e).g : q0.g, p.x < uSize.x - 1 ? QQ(p + e).g : q0.g); cy = 0.25 * (QQ(p - n).r + QQ(p - n + e).r + q0.r + QQ(p + e).r); }
      vec4 fqx = uSgs > 0.5 ? texelFetch(uFq, p, 0) : vec4(0.0), fqy = uSgs > 0.5 ? texelFetch(uGq, p, 0) : vec4(0.0);
      o = vec4(p.y < uSize.y ? face(hw, zw, aw, rw, hc, zc, ac, rc, q0.r, qxn, s.r, s.b, nx4, cx, fqx) : 0.0, p.x < uSize.x ? face(hs, zs, asf, rs, hc, zc, ac, rc, q0.g, qyn, s.g, s.a, ny4, cy, fqy) : 0.0, 0.0, 1.0); }`,
    // how far a cell's outflows are held back: to what it holds, so no cell is drained below zero whatever its neighbours send it
    hold: GS_HEAD + `uniform sampler2D uH, uZ, uQ; uniform ivec2 uSize; uniform float uAv; out vec4 o;
    void main() { ivec2 p = ivec2(gl_FragCoord.xy); if (p.x >= uSize.x || p.y >= uSize.y || texelFetch(uZ, p, 0).g < 0.5) { o = vec4(1.0); return; }
      vec2 q = texelFetch(uQ, p, 0).rg; float qe = texelFetch(uQ, p + ivec2(1, 0), 0).r, qn = texelFetch(uQ, p + ivec2(0, 1), 0).g, w = max(-q.r, 0.0) + max(qe, 0.0) + max(-q.g, 0.0) + max(qn, 0.0), a = texelFetch(uH, p, 0).r * uAv; o = vec4(w > a ? a / w : 1.0); }`,
    // the new depths, the face flows as held back, the highest depth so far and what has left at the edges
    update: GS_HEAD + `uniform sampler2D uH, uZ, uQ, uG, uM; uniform ivec2 uSize; uniform float uK1, uEx, uExD, uKeep; layout(location=0) out vec4 oH; layout(location=1) out vec4 oQ; layout(location=2) out vec4 oM;
    float hold(ivec2 p) { return p.x < 0 || p.y < 0 ? 1.0 : texelFetch(uG, p, 0).r; }
    void main() { ivec2 p = ivec2(gl_FragCoord.xy); vec2 q = texelFetch(uQ, p, 0).rg; float g = hold(p), qw = q.r * (q.r > 0.0 ? hold(p - ivec2(1, 0)) : g), qs = q.g * (q.g > 0.0 ? hold(p - ivec2(0, 1)) : g); oQ = vec4(qw, qs, 0.0, 1.0);
      vec4 z = texelFetch(uZ, p, 0); if (z.g < 0.5) { oH = vec4(0.0); oM = vec4(0.0); return; }
      float qe = texelFetch(uQ, p + ivec2(1, 0), 0).r, qn = texelFetch(uQ, p + ivec2(0, 1), 0).g; qe *= qe > 0.0 ? g : hold(p + ivec2(1, 0)); qn *= qn > 0.0 ? g : hold(p + ivec2(0, 1));
      float h0 = texelFetch(uH, p, 0).r; vec2 m = texelFetch(uM, p, 0).rg; int b = int(z.b + 0.5); float bo = 0.0; if ((b & 1) != 0) bo -= qw; if ((b & 2) != 0) bo += qe; if ((b & 4) != 0) bo -= qs; if ((b & 8) != 0) bo += qn;
      oH = vec4(max(h0 + uK1 * (qw - qe + qs - qn) + uEx + (z.g - 1.0) * uExD, 0.0)); oM = vec4(max(m.r, h0), m.g * uKeep + bo * uK1, 0.0, 1.0); }`,
    // the deepest water, block by block
    peak: GS_HEAD + `uniform sampler2D uT; uniform ivec2 uSrc; out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy) * 8; float m = 0.0; for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) { ivec2 s = p + ivec2(i, j); if (s.x < uSrc.x && s.y < uSrc.y) m = max(m, texelFetch(uT, s, 0).r); } o = vec4(m); }`,
    // the depth at each pit, a point apiece, and new depths put back at the pits
    probeV: GS_HEAD + `layout(location=0) in vec4 a; uniform vec2 uDst; flat out ivec2 vSrc; void main() { vSrc = ivec2(a.zw); gl_Position = vec4((a.xy + 0.5) / uDst * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = 1.0; }`,
    probeF: GS_HEAD + `uniform sampler2D uH; flat in ivec2 vSrc; out vec4 o; void main() { o = vec4(texelFetch(uH, vSrc, 0).r); }`,
    // the flow across each face a gauge crosses, with its sense
    gaugeV: GS_HEAD + `layout(location=0) in vec4 a; layout(location=1) in float b; uniform vec2 uDst; flat out ivec2 vSrc; flat out float vB; void main() { vSrc = ivec2(a.zw); vB = b; gl_Position = vec4((a.xy + 0.5) / uDst * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = 1.0; }`,
    gaugeF: GS_HEAD + `uniform sampler2D uQ; flat in ivec2 vSrc; flat in float vB; out vec4 o; void main() { vec2 q = texelFetch(uQ, vSrc, 0).rg; o = vec4((abs(vB) < 1.5 ? q.r : q.g) * sign(vB)); }`,
    putV: GS_HEAD + `layout(location=0) in vec3 a; uniform vec2 uDst; flat out float vH; void main() { vH = a.z; gl_Position = vec4((a.xy + 0.5) / uDst * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = 1.0; }`,
    putF: GS_HEAD + `flat in float vH; out vec4 o; void main() { o = vec4(vH); }`,
    // the running maxima of speed, depth x speed and hazard
    maxv: GS_HEAD + `uniform sampler2D uH, uZ, uQ, uM; uniform ivec2 uSize; uniform float uHmin; out vec4 o;` + GS_VEL + `
    float haz(float d, float v) { float dv = d * v; if (d <= 0.3 && v <= 2.0 && dv <= 0.3) return 1.0; if (d <= 0.5 && v <= 2.0 && dv <= 0.6) return 2.0; if (d <= 1.2 && v <= 2.0 && dv <= 0.6) return 3.0; if (d <= 2.0 && v <= 2.0 && dv <= 1.0) return 4.0; if (d <= 4.0 && v <= 4.0 && dv <= 4.0) return 5.0; return 6.0; }
    void main() { ivec2 p = ivec2(gl_FragCoord.xy); vec4 m = texelFetch(uM, p, 0); if (p.x >= uSize.x || p.y >= uSize.y) { o = m; return; } vec4 z = texelFetch(uZ, p, 0); float hc = texelFetch(uH, p, 0).r; if (z.g < 0.5 || hc < 0.003) { o = m; return; }
      vec2 w = vel(p, hc, z.r); float sp = length(w); m.r = max(m.r, sp); if (hc > 0.02) { m.g = max(m.g, hc * sp); m.b = max(m.b, haz(hc, sp)); } o = m; }`,
    // a frame: depth and velocity, with what has left at the edges since it was last counted
    frame: GS_HEAD + `uniform sampler2D uH, uZ, uQ, uM; uniform ivec2 uSize; uniform float uHmin; out vec4 o;` + GS_VEL + `
    void main() { ivec2 p = ivec2(gl_FragCoord.xy); vec4 z = texelFetch(uZ, p, 0); float hc = texelFetch(uH, p, 0).r; vec2 w = (z.g < 0.5 || hc < 0.003) ? vec2(0.0) : vel(p, hc, z.r); o = vec4(hc, w, texelFetch(uM, p, 0).g); }`,
    peaks: GS_HEAD + `uniform sampler2D uH, uM, uV; out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(max(texelFetch(uM, p, 0).r, texelFetch(uH, p, 0).r), texelFetch(uV, p, 0).rgb); }`
  };
  class GpuSim extends Sim {
    constructor(c) {
      super(Object.assign({}, c, { lean: true })); const X = gpuContext(); if (!X) throw new Error('no graphics card that WebGL2 can compute on');
      const gl = this.gl = X.gl, W = this.W, H = this.H, TW = this.TW = W + 1, TH = this.TH = H + 1, N = this.N; this.X = X; this.gpu = true; this.name = X.name;
      if (TW > X.maxTex || TH > X.maxTex) throw new Error('the grid is larger than the graphics card takes (' + X.maxTex + ' cells a side)');
      const T = this.T = [], F = this.F_ = [], tex = (ifmt, fmt, data, w, h) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w || TW, h || TH, 0, fmt, gl.FLOAT, data || null); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); T.push(t); return t; };
      const fbo = (...ts) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); ts.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers(ts.map((t, i) => gl.COLOR_ATTACHMENT0 + i)); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('the graphics card cannot draw into the textures the solver needs'); F.push(f); return f; };
      // the ground (less its lowest level, to keep what a 32-bit number can hold for the water), which cells are in, and which of their faces are open edges
      let zr = Infinity; for (let k = 0; k < N; k++) if (c.act[k] && c.zb[k] < zr) zr = c.zb[k]; if (!(zr < Infinity)) zr = 0; this.zr = zr;
      const Z = new Float32Array(TW * TH * 4); for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) { const o = (j * TW + i) * 4, k = j * W + i, a = i < W && j < H && c.act[k]; Z[o] = a ? c.zb[k] - zr : 1e30; Z[o + 1] = a ? 1 + (this.fiC ? this.fiC[k] : 0) : 0; Z[o + 3] = (a && this.nr ? this.nr[k] : 1) * (a && this.bcMask && !this.bcMask[k] ? -1 : 1);   /* (negative: an edge cell whose edge is closed) */   // (alpha: the cell's roughness against the surface's)
        if (a) Z[o + 2] = (i > 0 && c.act[k - 1] ? 0 : 1) + (i < W - 1 && c.act[k + 1] ? 0 : 2) + (j > 0 && c.act[k - W] ? 0 : 4) + (j < H - 1 && c.act[k + W] ? 0 : 8); }
      this.tZ = tex(gl.RGBA32F, gl.RGBA, Z);
      if (this.sgs) { const C4 = new Float32Array(TW * TH * 4), X4 = new Float32Array(TW * TH * 4), Y4 = new Float32Array(TW * TH * 4), qc = this.sgC, qx = this.sgX, qy = this.sgY;   // the sub-grid levels: each cell's, each cell's west face, each cell's south face
        for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) { const o = (j * TW + i) * 4; for (let k = 0; k < 4; k++) { C4[o + k] = i < W && j < H ? qc[4 * (j * W + i) + k] - zr : 1e30; X4[o + k] = j < H ? qx[4 * (j * (W + 1) + i) + k] - zr : 1e30; Y4[o + k] = i < W ? qy[4 * (j * W + i) + k] - zr : 1e30; } }
        this.tCq = tex(gl.RGBA32F, gl.RGBA, C4); this.tFq = tex(gl.RGBA32F, gl.RGBA, X4); this.tGq = tex(gl.RGBA32F, gl.RGBA, Y4); }
      // what stands on the faces: a wall (a crest out of reach), a check dam's crest, the soffit of an undercroft
      this.faces = !!(this.wx || this.wy || this.sx || this.sy || this.ux || this.uy);
      if (this.faces) { const S = new Float32Array(TW * TH * 4), W1 = W + 1; for (let k = 0; k < TW * TH; k++) { S[k * 4] = -1e30; S[k * 4 + 1] = -1e30; S[k * 4 + 2] = 1e30; S[k * 4 + 3] = 1e30; }
        const xo = f => f * 4, yo = f => (((f / W) | 0) * TW + f % W) * 4;   // (an east-west face has the same number here as there; a north-south one is one a row narrower there)
        if (this.sx) for (let f = 0; f < this.sx.length; f++) if (this.sx[f] > -1e29) S[xo(f)] = this.sx[f] - zr; if (this.sy) for (let f = 0; f < this.sy.length; f++) if (this.sy[f] > -1e29) S[yo(f) + 1] = this.sy[f] - zr;
        if (this.ux) for (let f = 0; f < this.ux.length; f++) if (this.ux[f] < 1e29) S[xo(f) + 2] = this.ux[f] - zr; if (this.uy) for (let f = 0; f < this.uy.length; f++) if (this.uy[f] < 1e29) S[yo(f) + 3] = this.uy[f] - zr;
        if (this.wx) for (const f of this.wx) S[xo(f)] = 1e30; if (this.wy) for (const f of this.wy) S[yo(f) + 1] = 1e30; this.tS = tex(gl.RGBA32F, gl.RGBA, S); }
      const zero = n => new Float32Array(TW * TH * n);
      this.tH = [tex(gl.R32F, gl.RED, zero(1)), tex(gl.R32F, gl.RED, zero(1))]; this.tQ = [tex(gl.RG32F, gl.RG, zero(2)), tex(gl.RG32F, gl.RG, zero(2))]; this.tG = tex(gl.R32F, gl.RED, null);
      this.tM = [tex(gl.RG32F, gl.RG, zero(2)), tex(gl.RG32F, gl.RG, zero(2))]; this.tV = [tex(gl.RGBA32F, gl.RGBA, zero(4)), tex(gl.RGBA32F, gl.RGBA, zero(4))]; this.tP = tex(gl.RGBA32F, gl.RGBA, null);
      this.fFlux = fbo(this.tQ[1]); this.fHold = fbo(this.tG); this.fUpd = [fbo(this.tH[1], this.tQ[0], this.tM[1]), fbo(this.tH[0], this.tQ[0], this.tM[0])]; this.fH = [fbo(this.tH[0]), fbo(this.tH[1])]; this.fV = [fbo(this.tV[1]), fbo(this.tV[0])]; this.fP = fbo(this.tP);
      // the deepest water: eight by eight blocks at a time, down to a patch small enough to read; the pits have a row of that patch each… and all of it is read in one go
      const P = this.net ? this.net.pits : [], cells = [], at = new Map(); for (const p of P) if (p.cell >= 0 && !at.has(p.cell)) { at.set(p.cell, cells.length); cells.push(p.cell); } this.pitCells = cells;
      const gf = []; this.gRange = this.gauges.map(G_ => { const a = gf.length; G_.fx.forEach((f, i) => gf.push([f % (W + 1), (f / (W + 1)) | 0, G_.sx[i]])); G_.fy.forEach((f, i) => gf.push([f % W, (f / W) | 0, 2 * G_.sy[i]])); return [a, gf.length]; }); this.nG = gf.length;   // (each face: its texel, and which flow (1 east-west, 2 north-south) with its sense)
      const lv = []; let w = TW, h = TH; do { w = Math.ceil(w / 8); h = Math.ceil(h / 8); lv.push([w, h]); } while (w * h > 1600); const top = lv[lv.length - 1], PW = this.PW = Math.max(top[0], Math.min(256, Math.max(1, cells.length + gf.length))), prow = Math.ceil((cells.length + gf.length) / PW), PH = this.PH = top[1] + prow; this.top = top;
      this.lv = lv.slice(0, -1).map(s => { const t = tex(gl.R32F, gl.RED, null, s[0], s[1]); return { w: s[0], h: s[1], t, f: fbo(t) }; }); this.tB = tex(gl.RGBA32F, gl.RGBA, null, PW, PH); this.fB = fbo(this.tB); this.rbB = new Float32Array(PW * PH * 4);
      if (cells.length) { const a = new Float32Array(cells.length * 4), b = this.putData = new Float32Array(cells.length * 3); cells.forEach((cc, k) => { a[k * 4] = k % PW; a[k * 4 + 1] = top[1] + ((k / PW) | 0); a[k * 4 + 2] = b[k * 3] = cc % W; a[k * 4 + 3] = b[k * 3 + 1] = (cc / W) | 0; });
        this.vaoProbe = gl.createVertexArray(); gl.bindVertexArray(this.vaoProbe); this.bufProbe = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.bufProbe); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        this.vaoPut = gl.createVertexArray(); gl.bindVertexArray(this.vaoPut); this.bufPut = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPut); gl.bufferData(gl.ARRAY_BUFFER, b, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); }
      if (gf.length) { const a = new Float32Array(gf.length * 4), sgn = new Float32Array(gf.length); gf.forEach((q, m) => { const k = cells.length + m; a[m * 4] = k % PW; a[m * 4 + 1] = top[1] + ((k / PW) | 0); a[m * 4 + 2] = q[0]; a[m * 4 + 3] = q[1]; sgn[m] = q[2]; });
        this.vaoGauge = gl.createVertexArray(); gl.bindVertexArray(this.vaoGauge); this.bufGauge = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.bufGauge); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        this.bufGaugeS = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.bufGaugeS); gl.bufferData(gl.ARRAY_BUFFER, sgn, gl.STATIC_DRAW); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); }
      this.cur = 0; this.curV = 0; this.counted = true; this.fresh = false; this.rb = null; this.gpuMs = 0;
      this.pFlux = this.prog('flux' + (this.faces ? 'F' : ''), GS_QUAD, GS.flux(this.faces)); this.pHold = this.prog('hold', GS_QUAD, GS.hold); this.pUpd = this.prog('update', GS_QUAD, GS.update); this.pPeak = this.prog('peak', GS_QUAD, GS.peak); this.pMaxv = this.prog('maxv', GS_QUAD, GS.maxv); this.pFrame = this.prog('frame', GS_QUAD, GS.frame); this.pPeaks = this.prog('peaks', GS_QUAD, GS.peaks);
      if (cells.length) { this.pProbe = this.prog('probe', GS.probeV, GS.probeF); this.pPut = this.prog('put', GS.putV, GS.putF); }
      if (gf.length) this.pGauge = this.prog('gauge', GS.gaugeV, GS.gaugeF);
      const e = gl.getError(); if (e) throw new Error('the graphics card reported an error setting up (' + e + ')');
    }
    prog(key, vs, fs) {
      const X = this.X, gl = this.gl; if (X.progs[key]) return X.progs[key]; const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('shader ' + key + ': ' + gl.getShaderInfoLog(sh)); return sh; };
      const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('shader ' + key + ': ' + gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; u[nm] = gl.getUniformLocation(p, nm); } return (X.progs[key] = { p, u });
    }
    // one pass: the program, where it draws, and the textures it reads
    pass(P, f, w, h, texs) { const gl = this.gl; gl.useProgram(P.p); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, w, h); let k = 0; for (const nm in texs) { if (P.u[nm] == null) continue; gl.activeTexture(gl.TEXTURE0 + k); gl.bindTexture(gl.TEXTURE_2D, texs[nm]); gl.uniform1i(P.u[nm], k); k++; } if (P.u.uSize != null) gl.uniform2i(P.u.uSize, this.W, this.H); if (P.u.uSgs != null) gl.uniform1f(P.u.uSgs, this.sgs ? 1 : 0); return P.u; }
    tri() { const gl = this.gl; gl.bindVertexArray(this.X.vao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    step() {
      const gl = this.gl, X = this.X, dx = this.dx, TW = this.TW, TH = this.TH; if (X.lost) throw new Error('the graphics card dropped the work');
      let dt = this.alpha * dx / (Math.sqrt(G * Math.max(this.hmax, 0.005)) * (this.adv ? 1 + this.frMax : 1)); if (dt > this.dtMax) dt = this.dtMax; if (this.t + dt >= this.tEnd) { dt = this.tEnd - this.t; this.done = true; } if (!(dt > 0)) { this.done = true; return; }
      const a = this.cur, b = 1 - a, hA = this.tH[a], hB = this.tH[b], cf = this.frMax * Math.sqrt(G); let u;
      u = this.pass(this.pFlux, this.fFlux, TW, TH, { uH: hA, uZ: this.tZ, uQ: this.tQ[0], uS: this.tS, uCq: this.tCq || this.tZ, uFq: this.tFq || this.tZ, uGq: this.tGq || this.tZ }); gl.uniform1f(u.uGdt, G * dt / dx); gl.uniform1f(u.uGf, G * dt * this.n * this.n); gl.uniform1f(u.uTh, this.theta); gl.uniform1f(u.uAdv, this.adv ? 1 : 0); gl.uniform1f(u.uDtdx, dt / dx); gl.uniform1f(u.uDt, dt); gl.uniform1f(u.uDx, dx); gl.uniform1f(u.uThc, (1 - this.theta) * 0.5); gl.uniform1f(u.uHmin, this.hmin); gl.uniform1f(u.uCf, cf); gl.uniform1f(u.uCw, Math.min(cf, 1.7)); gl.uniform1f(u.uKb, this.bcOpen ? this.sqS / this.n : 0); this.tri();
      u = this.pass(this.pHold, this.fHold, TW, TH, { uH: hA, uZ: this.tZ, uQ: this.tQ[1] }); gl.uniform1f(u.uAv, dx / dt * 0.999); this.tri();
      const ex = this.rainStep(dt);
      u = this.pass(this.pUpd, this.fUpd[a], TW, TH, { uH: hA, uZ: this.tZ, uQ: this.tQ[1], uG: this.tG, uM: this.tM[a] }); gl.uniform1f(u.uK1, dt / dx); gl.uniform1f(u.uEx, ex); gl.uniform1f(u.uExD, this.fiC ? this.exD || 0 : 0); gl.uniform1f(u.uKeep, this.counted ? 0 : 1); this.tri(); this.counted = false; this.cur = b;
      // the deepest water and the depth at each pit, back to the processor
      let src = hB, sw = TW, sh = TH; for (const L of this.lv) { u = this.pass(this.pPeak, L.f, L.w, L.h, { uT: src }); gl.uniform2i(u.uSrc, sw, sh); this.tri(); src = L.t; sw = L.w; sh = L.h; }
      u = this.pass(this.pPeak, this.fB, this.top[0], this.top[1], { uT: src }); gl.uniform2i(u.uSrc, sw, sh); this.tri();
      const nc = this.pitCells.length; if (nc) { u = this.pass(this.pProbe, this.fB, this.PW, this.PH, { uH: hB }); gl.uniform2f(u.uDst, this.PW, this.PH); gl.bindVertexArray(this.vaoProbe); gl.drawArrays(gl.POINTS, 0, nc); }
      if (this.nG) { u = this.pass(this.pGauge, this.fB, this.PW, this.PH, { uQ: this.tQ[0] }); gl.uniform2f(u.uDst, this.PW, this.PH); gl.bindVertexArray(this.vaoGauge); gl.drawArrays(gl.POINTS, 0, this.nG); }
      const B = this.rbB; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fB); gl.readPixels(0, 0, this.PW, this.PH, gl.RGBA, gl.FLOAT, B);
      let hm = 0; for (let j = 0; j < this.top[1]; j++) for (let i = 0, o = j * this.PW * 4; i < this.top[0]; i++, o += 4) if (B[o] > hm) hm = B[o]; if (!(hm >= 0)) throw new Error('the graphics card returned a depth that is not a number'); this.hmax = hm;
      if (this.nG) { const o0 = this.top[1] * this.PW * 4 + nc * 4; this.gRange.forEach((r, g) => { let s = 0; for (let m = r[0]; m < r[1]; m++) s += B[o0 + m * 4]; this.gq[g] = s * dx; }); }
      if (this.net) { const h = this.h, cells = this.pitCells, o0 = this.top[1] * this.PW * 4, pd = this.putData; for (let k = 0; k < nc; k++) h[cells[k]] = B[o0 + k * 4]; this.netStep(dt);
        if (nc) { for (let k = 0; k < nc; k++) pd[k * 3 + 2] = h[cells[k]]; u = this.pass(this.pPut, this.fH[b], TW, TH, {}); gl.uniform2f(u.uDst, TW, TH); gl.bindVertexArray(this.vaoPut); gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPut); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pd); gl.drawArrays(gl.POINTS, 0, nc); } }
      if (this.gauges.length) this.gaugeStep(dt);
      this.t += dt; this.dt = dt; this.steps++; this.fresh = false; this.freshMax = false;
      if (this.steps % this.velEvery === 0) this.velocities();
    }
    velocities() { const c = this.curV, u = this.pass(this.pMaxv, this.fV[c], this.TW, this.TH, { uH: this.tH[this.cur], uZ: this.tZ, uQ: this.tQ[0], uM: this.tV[c] }); this.gl.uniform1f(u.uHmin, this.hmin); this.tri(); this.curV = 1 - c; }
    readAll(P, texs) { const gl = this.gl, W = this.W, H = this.H; if (!this.rb) this.rb = new Float32Array(W * H * 4); const u = this.pass(P, this.fP, this.TW, this.TH, texs); if (u.uHmin != null) gl.uniform1f(u.uHmin, this.hmin); this.tri(); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, this.rb); if (this.X.lost) throw new Error('the graphics card dropped the work'); return this.rb; }
    // the state as it stands, back on the processor: depths, velocities, how much is on the surface and how much has left at the edges
    sync() {
      if (this.fresh) return; const R = this.readAll(this.pFrame, { uH: this.tH[this.cur], uZ: this.tZ, uQ: this.tQ[0], uM: this.tM[this.cur] }), N = this.N, h = this.h, u = this.u, v = this.v; let sum = 0, out = 0, wet = 0, vm = 0, dm = 0;
      for (let k = 0, o = 0; k < N; k++, o += 4) { const hk = R[o], a = R[o + 1], b = R[o + 2]; h[k] = hk; u[k] = a; v[k] = b; sum += hk; out += R[o + 3]; if (hk > 0.01) wet++; if (hk > 0.02) { const sp = Math.sqrt(a * a + b * b); if (sp > vm) vm = sp; if (hk * sp > dm) dm = hk * sp; } }
      this.store = sum * this.A; this.wet = wet; this.vNow = vm; this.dvNow = dm; if (!this.counted) { this.vol.out += out * this.A; this.counted = true; } this.fresh = true;
    }
    frame() { this.velocities(); this.sync(); const N = this.N, h = this.h, u = this.u, v = this.v, Hh = new Uint16Array(N), U = new Int16Array(N), V = new Int16Array(N); for (let k = 0; k < N; k++) { const d = h[k] * 1000 + 0.5; Hh[k] = d > 65535 ? 65535 : d; U[k] = u[k] * 1000; V[k] = v[k] * 1000; } return { h: Hh, u: U, v: V }; }
    stats() { this.sync(); return super.stats(); }
    flushMax() { if (this.freshMax) return; const R = this.readAll(this.pPeaks, { uH: this.tH[this.cur], uM: this.tM[this.cur], uV: this.tV[this.curV] }), N = this.N, a = this.maxH, b = this.maxV, c = this.maxDV, d = this.maxHz; for (let k = 0, o = 0; k < N; k++, o += 4) { a[k] = R[o]; b[k] = R[o + 1]; c[k] = R[o + 2]; d[k] = R[o + 3]; } this.freshMax = true; }
    dispose() { const gl = this.gl; if (!gl || this.X.lost) return; for (const t of this.T) gl.deleteTexture(t); for (const f of this.F_) gl.deleteFramebuffer(f); if (this.bufProbe) { gl.deleteBuffer(this.bufProbe); gl.deleteBuffer(this.bufPut); gl.deleteVertexArray(this.vaoProbe); gl.deleteVertexArray(this.vaoPut); } if (this.bufGauge) { gl.deleteBuffer(this.bufGauge); gl.deleteBuffer(this.bufGaugeS); gl.deleteVertexArray(this.vaoGauge); } this.T = []; this.F_ = []; this.gl = null; }
  }
  // how fast this processor works a wet grid (cells x steps a second), measured once on a small one
  let CPU_RATE = 0;
  function cpuRate() {
    if (CPU_RATE) return CPU_RATE; const W = 96, H = 96, zb = new Float32Array(W * H), act = new Uint8Array(W * H).fill(1); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) zb[j * W + i] = 10 - i * 0.01 + 0.05 * Math.sin(j * 0.4);
    const s = new Sim({ W, H, dx: 1, zb, act, storm: { stepMin: 5, mm: [20, 20] }, tEnd: 600 }), now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()); s.h.fill(0.06); s.hmax = 0.06; for (let i = 0; i < 60; i++) s.step();
    const t0 = now(); let n = 0; while (n < 600 && (n < 60 || now() - t0 < 40)) { s.step(); n++; } return (CPU_RATE = n * W * H / Math.max(0.2, now() - t0) * 1000);
  }
  // the solver for a run: the graphics card where it is there and is the faster of the two (or where it is asked for), otherwise the processor
  function makeSim(cfg) {
    const mode = cfg.gpu === 'gpu' || cfg.gpu === 'cpu' || cfg.gpu === 'auto' ? cfg.gpu : 'pref', N = cfg.W * cfg.H, now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()), R = { sim: null, engine: 'cpu', why: '', name: '', gpuMs: 0, cpuMs: 0 };
    if (mode !== 'cpu') {
      let g = null;
      try {
        const X = gpuContext(); if (!X) throw new Error('this browser has no graphics card that WebGL2 can compute on'); R.name = X.name;
        if (mode !== 'gpu' && X.soft) throw new Error('the browser is drawing in software, which is slower than the processor');
        const timed = mode === 'auto' || (mode === 'pref' && X.kind !== 'dedicated'); R.kind = X.kind;   // (a card of its own is used without asking; one built into the processor is timed against it first)
        g = new GpuSim(cfg);
        if (timed) {   // a few steps of each, timed: the card's cost a step is the same wet or dry
          for (let i = 0; i < 16; i++) g.step(); g.frame(); const t0 = now(); let n = 0; while (n < 80 && (n < 12 || now() - t0 < 100)) { g.step(); n++; } g.sync(); R.gpuMs = (now() - t0) / n; R.cpuMs = N / cpuRate() * 1000;   // (the processor on a grid that is wet all over; over a whole storm it averages about half that, hence the 0.6) g.dispose(); g = null;
          if (!(R.gpuMs < R.cpuMs * 0.6)) throw new Error('on a grid this size the processor is the faster (' + R.cpuMs.toFixed(1) + ' ms a step against ' + R.gpuMs.toFixed(1) + ' ms)');
          g = new GpuSim(cfg);
        } else { for (let i = 0; i < 6; i++) g.step(); const t0 = now(); let n = 0; while (n < 30 && (n < 6 || now() - t0 < 40)) { g.step(); n++; } g.sync(); R.gpuMs = (now() - t0) / n; R.cpuMs = N / cpuRate() * 1000; g.dispose(); g = new GpuSim(cfg); }
        R.sim = g; R.engine = 'gpu'; return R;
      } catch (e) { if (g) { try { g.dispose(); } catch (e2) { /* nothing to free */ } } R.why = String(e && e.message || e); }
    }
    R.sim = new Sim(cfg); return R;
  }
  function workerMain(scope) {
    let sim = null, running = false, outDt = 60, nextOut = 0, kOut = 0, lastPrev = 0, budget = 28, gap = 0, rate = 0, wall0 = 0, sim0 = 0, token = 0;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const post = (m, tr) => scope.postMessage(m, tr || []);
    let cost = 0, busy = 0; const sendFrame = (store, final) => { const t00 = now(), f = sim.frame(), m = { type: 'frame', k: store ? kOut++ : -1, t: sim.t, h: f.h, u: f.u, v: f.v, stats: sim.stats(), net: sim.netState(), gauges: sim.gaugeOut(), final: !!final, busy };
      if (final || (store && kOut % 8 === 0)) { sim.flushMax(); m.maxH = sim.maxH.slice(); m.maxV = sim.maxV.slice(); m.maxDV = sim.maxDV.slice(); m.maxHz = sim.maxHz.slice(); m.peaks = sim.netPeaks(); }
      post(m, [f.h.buffer, f.u.buffer, f.v.buffer]); const t1 = now(); cost = cost ? cost * 0.7 + (t1 - t00) * 0.3 : t1 - t00; lastPrev = t1; };
    // a run on the graphics card that the card drops (the driver resets, the tab loses it) is handed back, to be made again on the processor
    const fail = err => { const g = !!(sim && sim.gpu); running = false; sim = null; token++; post({ type: 'error', gpu: g, msg: String(err && err.message || err) }); };
    const loop = (tk) => { try { loop1(tk); } catch (err) { fail(err); } };
    const loop1 = (tk) => {
      if (!running || !sim || tk !== token) return; const t0 = now();
      while (!sim.done && now() - t0 < budget) {
        if (rate > 0 && sim.t - sim0 > (now() - wall0) / 1000 * rate) break;
        for (let i = 0; i < 4 && !sim.done; i++) { sim.step(); if (sim.t >= nextOut && !sim.done) { sendFrame(true, false); nextOut += outDt; } }
      }
      busy += now() - t0;   // (the time spent working the model out, whatever the pace it is shown at)
      if (sim.done) { sendFrame(true, true); running = false; post({ type: 'done' }); return; }
      if (now() - lastPrev > Math.max(90, cost * 12)) sendFrame(false, false);   // (a look at the run every 90 ms, or less often on a grid so big that making the picture takes a while)
      if (gap > 0 || !yieldCh) setTimeout(() => loop(tk), gap); else { yieldTk = tk; yieldCh.port2.postMessage(0); }   // (back at once after letting messages in: a timer would idle 4 ms of every 32)
    };
    let yieldCh = null, yieldTk = 0; try { if (typeof MessageChannel !== 'undefined' && typeof WorkerGlobalScope !== 'undefined') { yieldCh = new MessageChannel(); yieldCh.port1.onmessage = () => loop(yieldTk); } } catch (e) { yieldCh = null; }
    scope.onmessage = e => {
      const m = e.data;
      if (m.type === 'init') { token++; running = false; if (sim && sim.dispose) sim.dispose(); let mk; try { mk = makeSim(m.cfg); sim = mk.sim; } catch (err) { post({ type: 'error', msg: String(err && err.message || err) }); return; } outDt = m.outDt || 60; nextOut = outDt; kOut = 0; busy = 0; budget = m.budget || 28; gap = m.gap || 0; rate = m.rate || 0;
        try { sendFrame(true, false); } catch (err) { fail(err); return; } post({ type: 'ready', engine: mk.engine, name: mk.name, kind: mk.kind || '', why: mk.why, gpuMs: mk.gpuMs, cpuMs: mk.cpuMs }); }
      else if (m.type === 'run') { if (sim && !sim.done && !running) { running = true; wall0 = now(); sim0 = sim.t; token++; const tk = token; setTimeout(() => loop(tk), 0); } }
      else if (m.type === 'pause') { running = false; if (sim) { try { sendFrame(false, false); } catch (err) { fail(err); } } }
      else if (m.type === 'rate') { rate = m.rate || 0; wall0 = now(); if (sim) sim0 = sim.t; }
      else if (m.type === 'stop') { running = false; if (sim && sim.dispose) sim.dispose(); sim = null; token++; }
      else if (m.type === 'loseGpu') { const x = GLX && GLX.gl.getExtension('WEBGL_lose_context'); if (x) { x.loseContext(); GLX.lost = true; } }   // (for testing what happens when the card drops a run)
    };
  }

  /* ================================================================ a demonstration catchment */
  function demoSite() {
    const W = 180, H = 140, c = 1, X0 = 1000, Y0 = 5000, Z = new Float32Array(W * H), sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const xc = y => y >= 62 ? 95 + 12 * Math.sin((y - 62) / 34) : 95 + 24 * sm(0, 1, (62 - y) / 62);
    const nat = (x, y) => 20 + 0.045 * y + 0.006 * (x - 90) * (x < 90 ? -1 : 0.4) - 2.3 * Math.exp(-Math.pow((x - xc(y)) / 15, 2)) * (0.6 + 0.4 * sm(0, 40, y)) + 0.22 * Math.sin(x / 13 + 1) * Math.cos(y / 17) + 0.1 * Math.sin(x / 5.3 + y / 7.1);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = i + 0.5, y = j + 0.5; let z = nat(x, y);
      // a road across the valley on an embankment, with a sag at the valley and crossfall to the upstream kerb
      const dr = Math.abs(y - 62), road = 23.05 + 0.006 * Math.abs(x - 95) + 0.025 * (62 - y); if (dr < 15) { const w = 1 - sm(4.5, 15, dr); z = z + (road - z) * w; if (dr > 4.5 && dr < 5.1) z += 0.12; }
      // a building pad cut and filled into the hill, graded to its south-east corner, with a low kerb on the two downhill sides
      const px = Math.max(0, Math.abs(x - 42) - 20), py = Math.max(0, Math.abs(y - 100) - 15), dp = Math.hypot(px, py), pad = 25.1 + 0.012 * (y - 100) - 0.012 * (x - 42); if (dp < 9) { z = z + (pad - z) * (1 - sm(0, 9, dp)); if (dp > 0 && dp < 1.6 && (x > 62 || y < 85)) z = Math.max(z, pad + 0.2); }
      // a basin dug into the bottom of the valley, held by an embankment round its downhill side with a spillway slot
      const db = Math.hypot((x - 121) / 1.25, y - 26); if (db < 20) z -= 1.3 * (1 - sm(7, 20, db));
      if (y < 30) { const dr = Math.abs(db - 22.5), ang = Math.atan2(y - 26, (x - 121) / 1.25); if (dr < 6) { const crest = 19.85 - 0.55 * Math.exp(-Math.pow((ang + 1.25) / 0.1, 2)), top = crest - Math.max(0, dr - 1.2) * 0.4, f = 1 - sm(20, 30, y); if (top > z) z = z + (top - z) * f; } }
      Z[j * W + i] = z;
    }
    const grid = gridStats({ x0: X0 + 0.5, y0: Y0 + 0.5, cx: c, cy: c, W, H, Z, epsg: null, name: 'Demonstration catchment' });
    const zAt = (x, y) => gridAt(grid, X0 + x, Y0 + y), P = (id, name, x, y, type, size) => ({ id, name, x: X0 + x, y: Y0 + y, type, size, sl: +zAt(x, y).toFixed(3) });
    const pits = [P('a1', '1/A', 60.5, 86.5, 'FIP', '900 × 900'), P('a2', '2/A', 68, 66.2, 'KIP', '2.4 m lintel'), P('a3', '3/A', 92.5, 66.2, 'KIP', '3.6 m lintel'), P('a4', '4/A', 88, 49, 'HW', ''), P('b1', '1/B', 98, 74, 'HW', ''), P('b2', '2/B', 100, 48.5, 'HW', '')];
    const pipes = [{ id: 'qa1', us: 'a1', ds: 'a2', dia: 300 }, { id: 'qa2', us: 'a2', ds: 'a3', dia: 375 }, { id: 'qa3', us: 'a3', ds: 'a4', dia: 450 }, { id: 'qb1', us: 'b1', ds: 'b2', dia: 525 }];
    const byId = Object.fromEntries(pits.map(p => [p.id, p])), il = {};
    for (const q of pipes) { const a = byId[q.us], b = byId[q.ds], D = q.dia / 1000, L = Math.hypot(b.x - a.x, b.y - a.y); let us = a.type === 'HW' ? a.sl : a.sl - 0.75 - D; if (il[q.us] != null) us = Math.min(us, il[q.us] - 0.05); let ds = b.type === 'HW' ? b.sl : b.sl - 0.75 - D; ds = Math.min(ds, us - 0.01 * L); q.usIL = +us.toFixed(3); q.dsIL = +ds.toFixed(3); q.mat = 'RCP'; il[q.ds] = il[q.ds] != null ? Math.min(il[q.ds], ds) : ds; }
    return { grid, net: normNet({ pits, pipes }) };
  }

  return { smoothRing, ringSimple, ringArea2, writeGeoTiff, prjMGA, writeShapefile, zipFiles, crc32, maskPolys, subgrid, sgEta, sgDepth, sgK, faceLevels, mergeFaces, lowEdge, G, gridStats, gridAt, surfAsciiGrid, surfXYZ, surfGeoTiff, surfLandXml, surfDxfFaces, tinToGrid, autoCell, niceCell, makeSimGrid, padSurface, roughRaster, roughCells, isoLines, simplifyLine, mergeSurfaces, gda94to20, crsConv, crsOfEpsg, crsName, crsSame, gridReproject, gridToGround, ovToGround, ovToLocal, ovSolve, ovIcp, ovClean, ovAreaS, ovCentroid, dxfRings, ringIoU, fitBoundary, tiffInfo, worldFile, flowDirs, flowAcc, upstreamOf, maskRings, simplifyRing, tmFwd, GpuSim, makeSim, gpuContext, gpuKind, cpuRate, raiseBuildings, underFaces, wallFaces, damFaces, gaugeFaces, earclip, padLevels, polyArea, applyPads, applySurface, BRIS_IFD, STD_AEPS, aepLabel, durLabel, ifdParse, ifdI, ifdDepth, arrIfdUrl, arrIfdFetch, arrGet, ARR_RAIN_LAYERS, arrRainExtras, preburstRatio, unzip, arrPatternsFromZip, tmFwd, AUS_OUTLINE, arrIfdTables, arrEnvelope, arrMedianPattern, arrIfdTable, arrIfdNote, arrIfdAt, tmInv, parseArrPatterns, arrBand, parseHyetograph, makeStorm,
    PIT_TYPES, PIPE_N, normNet, parseProject, parseLandXmlPipes, inletGeom, pitPlan, prepNet, hazClass, Sim, workerMain, demoSite };
}
if (typeof module === 'object' && module.exports) module.exports = GriddyCoreFactory;
