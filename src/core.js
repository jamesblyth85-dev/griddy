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

  /* ================================================================ rainfall */
  // BoM 2016 design rainfall depths (mm) for Brisbane CBD, 27.4698°S 153.0251°E (nearest grid cell 27.4625°S 153.0375°E)
  const BRIS_D = [[1, 2.63, 2.98, 4.06, 4.78, 5.49, 6.41, 7.10], [2, 4.37, 4.95, 6.80, 8.08, 9.33, 11.0, 12.3], [3, 6.16, 6.97, 9.55, 11.3, 13.1, 15.4, 17.1], [4, 7.83, 8.87, 12.1, 14.3, 16.5, 19.4, 21.5],
    [5, 9.38, 10.6, 14.5, 17.1, 19.6, 23.0, 25.5], [10, 15.4, 17.5, 23.7, 27.9, 32.0, 37.2, 41.2], [15, 19.6, 22.2, 30.2, 35.5, 40.7, 47.3, 52.4], [20, 22.8, 25.8, 35.1, 41.3, 47.3, 55.1, 61.0],
    [25, 25.3, 28.6, 38.9, 45.9, 52.6, 61.4, 68.1], [30, 27.3, 30.9, 42.1, 49.7, 57.0, 66.6, 74.0], [45, 31.8, 36.0, 49.3, 58.2, 67.0, 78.7, 87.6], [60, 35.0, 39.7, 54.4, 64.4, 74.4, 87.6, 97.8],
    [90, 39.7, 45.0, 61.8, 73.5, 85.1, 101, 113], [120, 43.2, 49.0, 67.4, 80.4, 93.3, 111, 125], [180, 48.6, 55.1, 76.2, 91.1, 106, 127, 143], [270, 54.9, 62.3, 86.5, 104, 121, 146, 165],
    [360, 60.1, 68.3, 95.1, 114, 134, 161, 183], [540, 68.7, 78.2, 110, 132, 156, 188, 215], [720, 75.7, 86.5, 122, 148, 174, 212, 242], [1080, 87.3, 100, 143, 174, 206, 251, 288], [1440, 96.5, 111, 160, 196, 233, 285, 328]];
  const BRIS_IFD = { src: 'BoM 2016 IFD', place: 'Brisbane CBD (27.47°S, 153.03°E)', builtIn: true, aeps: [63.2, 50, 20, 10, 5, 2, 1], durs: BRIS_D.map(r => r[0]), I: BRIS_D.map(r => r.slice(1).map(d => +(d / (r[0] / 60)).toFixed(3))) };
  const aepLabel = a => { const v = +a; if (Math.abs(v - 63.2) < 0.05) return '63.2% AEP'; return (v >= 1 ? +v.toFixed(2) : v) + '% AEP'; };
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
  const arrIfdUrl = (lat, lon, fmt) => 'https://data.arr-software.org/?lon_coord=' + (+lon).toFixed(5) + '&lat_coord=' + (+lat).toFixed(5) + '&type=' + (fmt || 'text') + '&BoMIFD=1&AllIFDDatasets=1';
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
    return /default.*(current|2030)/i.test(n) ? 'The Data Hub default for this place, scaled to 2030 (its current climate)' : /default.*historical/i.test(n) ? 'The Data Hub default on the 1961–1990 baseline (no warming added)' : /default.*native/i.test(n) ? 'The Data Hub default dataset on its own baseline, as published'
      : /\bbom\b/i.test(n) ? 'Bureau of Meteorology 2016 IFD, as on the BoM page (1961–1990 baseline)' : /qra/i.test(n) ? 'QRA south-east Queensland 2025 IFD on its own (2010 baseline)' : m.Baseline ? 'Baseline ' + m.Baseline : 'A table from the Data Hub'; };
  const arrIfdAt = (t, dur, aep) => { const i = t.durs.indexOf(dur), j = t.aeps.findIndex(a => Math.abs(a - aep) < 0.01); return i >= 0 && j >= 0 ? t.D[i][j] : null; };
  const arrIfdNote = t => { const a = arrIfdAt(t, 60, 10), b = arrIfdAt(t, 60, 1), m = t.meta || {}; return arrIfdAbout(t) + (m.Datasets ? ' · ' + m.Datasets : '') + (a != null && b != null ? ' · 1 hour: ' + a + ' mm at 10% AEP, ' + b + ' mm at 1% AEP' : ''); };
  // one of those tables as the IFD table the page works with (intensities in mm/h, from the depths)
  function arrIfdTable(t, lat, lon) {
    const m = t.meta || {}, la = t.lat != null ? t.lat : lat != null && isFinite(+lat) ? +lat : null, lo = t.lon != null ? t.lon : lon != null && isFinite(+lon) ? +lon : null;
    return { src: 'ARR Data Hub', kind: 'depth', lat: la, lon: lo, aeps: t.aeps.slice(), durs: t.durs.slice(), I: t.D.map((r, i) => r.map(v => (v == null ? null : +(v / (t.durs[i] / 60)).toFixed(3)))), label: t.name,
      hub: { table: t.name, about: arrIfdAbout(t), datasets: m.Datasets || '', baseline: m.Baseline || m['Native Baseline'] || '', version: t.version || '', at: m['Time Accessed'] || '' } };
  }
  // MGA easting, northing -> latitude, longitude in degrees (Krüger series on GRS80, as Groundwork's): the point to ask the Data Hub about
  const TM = (() => { const a = 6378137, f = 1 / 298.257222101, n = f / (2 - f), n2 = n * n, n3 = n2 * n; return { A: a / (1 + n) * (1 + n2 / 4 + n2 * n2 / 64), k0: 0.9996, be: [n / 2 - 2 * n2 / 3 + 37 * n3 / 96, n2 / 48 + n3 / 15, 17 * n3 / 480], de: [2 * n - 2 * n2 / 3 - 2 * n3, 7 * n2 / 3 - 8 * n3 / 5, 56 * n3 / 15] }; })();
  function tmInv(E, N, zone) {
    const xi = (N - 10000000) / (TM.k0 * TM.A), eta = (E - 500000) / (TM.k0 * TM.A); let xp = xi, ep = eta;
    for (let j = 1; j <= 3; j++) { xp -= TM.be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); ep -= TM.be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); }
    const chi = Math.asin(Math.sin(xp) / Math.cosh(ep)); let q = chi; for (let j = 1; j <= 3; j++) q += TM.de[j - 1] * Math.sin(2 * j * chi);
    return [q * 180 / Math.PI, zone * 6 - 183 + Math.atan(Math.sinh(ep) / Math.cos(xp)) * 180 / Math.PI];
  }

  // ARR Data Hub temporal patterns (the …_Increments.csv file): EventID, Duration, TimeStep, Region, AEP band, then the percentage in each time step
  function parseArrPatterns(text) {
    const out = []; for (const line of String(text || '').split(/\r?\n/)) { const c = line.split(',').map(s => s.trim()); if (c.length < 7 || !/^\d+$/.test(c[0]) || !isFinite(+c[1]) || !isFinite(+c[2])) continue;
      const pct = c.slice(5).filter(s => s !== '').map(Number).filter(v => isFinite(v)); if (pct.length < 2) continue; const sum = pct.reduce((a, b) => a + b, 0); if (!(sum > 50 && sum < 150)) continue;
      out.push({ id: +c[0], dur: +c[1], step: +c[2], region: c[3], band: /freq/i.test(c[4]) ? 'frequent' : /inter/i.test(c[4]) ? 'intermediate' : /rare/i.test(c[4]) ? 'rare' : c[4].toLowerCase(), pct: pct.map(v => v * 100 / sum) }); }
    return out;
  }
  const arrBand = aep => aep > 14.4 ? 'frequent' : aep >= 3.2 ? 'intermediate' : 'rare';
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
      type: PIT_TYPES[p.type] ? p.type : 'FIP', size: p.size || '', sl: fin(p.slSet) ? +p.slSet : fin(p.sl) ? +p.sl : null, as: p.as || '', what: p.what || '' }));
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
    const s = String(size || ''), lint = /([\d.]+)\s*m lintel/.exec(s), r = /(\d+)\s*[×x]\s*(\d+)/.exec(s);
    if (type === 'HW') { const D = (dOut || 375) / 1000; return { P: 2.5 * D, A: Math.PI * D * D / 4, grate: false }; }
    if (!PIT_TYPES[type] || !PIT_TYPES[type].inlet) return null;
    if (lint || type === 'KIP' || type === 'KIL') { const L = lint ? +lint[1] : 2.4; return { P: L + 1.8, A: L * 0.1 + 0.2, grate: true }; }
    const a = r ? +r[1] / 1000 : 0.6, b = r ? +r[2] / 1000 : 0.6; return { P: 2 * (a + b) - (type === 'APG' ? Math.max(a, b) : 0), A: a * b * 0.5, grate: true };
  }
  function pitPlan(type, size) {   // plan size of a pit (m) for drawing it
    const s = String(size || ''), lint = /([\d.]+)\s*m lintel/.exec(s), r = /(\d+)\s*[×x]\s*(\d+)/.exec(s), d = /(\d+)\s*dia/.exec(s);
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
      return { i, id: p.id, name: p.name, type: p.type, size: p.size, as: p.as || '', what: p.what || '', x: p.x, y: p.y, cell, zs, sl: p.sl != null ? p.sl : zs, inlet: !!g, P: g ? g.P : 0, A: g ? g.A : 0, grate: g ? g.grate : false, out: out[i], inn: into[i], terminal: !hasOut, plan: pitPlan(p.type, p.size) };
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
    for (const p of pits) p.toSurface = p.terminal && p.cell >= 0 && (mode === 'surface' || (mode === 'auto' && p.type === 'HW'));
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
      this.h = new Float32Array(N); this.h2 = new Float32Array(N); this.fixQ = new Int32Array(2 * N + 8); this.fixS = new Uint8Array(N);
      this.qx = new Float32Array((W + 1) * H); this.qx2 = new Float32Array((W + 1) * H); this.qy = new Float32Array(W * (H + 1)); this.qy2 = new Float32Array(W * (H + 1));
      this.u = new Float32Array(N); this.v = new Float32Array(N); this.maxH = new Float32Array(N); this.maxV = new Float32Array(N); this.maxDV = new Float32Array(N); this.maxHz = new Uint8Array(N); this.vNow = 0; this.dvNow = 0;
      this.n = c.n > 0 ? c.n : 0.04; this.hmin = c.hmin > 0 ? c.hmin : 0.001; this.alpha = c.alpha > 0 ? c.alpha : 0.55; this.theta = c.theta != null ? c.theta : 0.9; this.frMax = c.frMax > 0 ? c.frMax : 1;
      this.dtMax = c.dtMax > 0 ? c.dtMax : Math.max(0.25, Math.min(5, c.dx / 1.5)); this.bcOpen = c.bcOpen !== false; this.sqS = Math.sqrt(c.bcSlope > 0 ? c.bcSlope : 0.01);
      this.fi = Math.min(1, Math.max(0, c.fi != null ? c.fi : 0.5)); this.ilP = (c.ilP != null ? c.ilP : 10) / 1000; this.clP = (c.clP != null ? c.clP : 2.5) / 1000 / 3600; this.ilI = (c.ilI != null ? c.ilI : 1) / 1000; this.remP = this.ilP; this.remI = this.ilI;
      // the storm: depth (m) in each step, and its running total
      const st = c.storm || { stepMin: 5, mm: [] }; this.rs = st.stepMin * 60; this.rain = st.mm.map(v => v / 1000); this.cum = [0]; for (const v of this.rain) this.cum.push(this.cum[this.cum.length - 1] + v);
      this.tRain = this.rs * this.rain.length; this.tEnd = c.tEnd > 0 ? c.tEnd : this.tRain + 900;
      this.t = 0; this.steps = 0; this.hmax = 0; this.dt = 0; this.done = false; this.velEvery = 3;
      this.vol = { rain: 0, loss: 0, out: 0, cap: 0, sur: 0, toSurf: 0, left: 0, clip: 0 }; this.store = 0; this.wet = 0; this.hNow = 0; this.rainI = 0; this.rainCum = 0;
      // boundary faces: where a cell with ground meets the edge of the grid or a cell without a level
      const bx = [], by = [], W1 = W + 1, a = c.act;
      for (let j = 0; j < H; j++) for (let i = 0; i <= W; i++) { const l = i > 0 && a[j * W + i - 1], r = i < W && a[j * W + i]; if (l && !r) bx.push(j * W1 + i, j * W + i - 1, 1); else if (r && !l) bx.push(j * W1 + i, j * W + i, -1); }
      for (let j = 0; j <= H; j++) for (let i = 0; i < W; i++) { const s = j > 0 && a[(j - 1) * W + i], n = j < H && a[j * W + i]; if (s && !n) by.push(j * W + i, (j - 1) * W + i, 1); else if (n && !s) by.push(j * W + i, j * W + i, -1); }
      this.bx = Int32Array.from(bx); this.by = Int32Array.from(by);
      // the network
      this.wx = c.wx && c.wx.length ? c.wx : null; this.wy = c.wy && c.wy.length ? c.wy : null; this.sx = c.sx || null; this.sy = c.sy || null; this.ux = c.ux || null; this.uy = c.uy || null;   // sx, sy: the crest level of a check dam on a face (far below everything where there is none)   // cell faces a wall runs across: nothing passes them
      this.net = c.net || null;
      if (this.net) { const P = this.net.pits.length, Q = this.net.pipes.length; this.pitCap = new Float32Array(P); this.pitSur = new Float32Array(P); this.pitIn = new Float64Array(P); this.pitFull = new Uint8Array(P); this.pipeQ = new Float32Array(Q); this.pipeCap = new Float32Array(Q);
        this.pkPipe = new Float32Array(Q); this.pkCap = new Float32Array(P); this.pkSur = new Float32Array(P); this.vCap = new Float64Array(P); this.vSur = new Float64Array(P); this.F = 1 - Math.min(0.95, Math.max(0, (c.blockage != null ? c.blockage : 50) / 100)); this.Ku = c.ku != null ? c.ku : 1.5; }
    }
    rainStep(dt) {   // rainfall excess (m) over this step, after the initial and continuing losses
      const t0 = this.t, t1 = t0 + dt, cumAt = t => { if (t >= this.tRain) return this.cum[this.cum.length - 1]; const k = Math.floor(t / this.rs); return this.cum[k] + this.rain[k] * (t / this.rs - k); };
      const dP = t0 >= this.tRain ? 0 : cumAt(t1) - cumAt(t0); this.rainI = dP / dt * 3.6e6; if (!(dP > 0)) return 0; this.rainCum += dP;
      let exI = dP; if (this.remI > 0) { const u = Math.min(this.remI, exI); this.remI -= u; exI -= u; }
      let exP = dP; if (this.remP > 0) { const u = Math.min(this.remP, exP); this.remP -= u; exP -= u; } if (exP > 0) exP = Math.max(0, exP - this.clP * dt);
      const ex = this.fi * exI + (1 - this.fi) * exP; this.vol.rain += dP * this.nAct * this.A; this.vol.loss += (dP - ex) * this.nAct * this.A; return ex;
    }
    step() {
      const W = this.W, H = this.H, dx = this.dx, zb = this.zb, h = this.h, act = this.act, W1 = W + 1;
      const n2 = this.n * this.n, hmin = this.hmin, th = this.theta, thc = (1 - th) * 0.5, fr = this.frMax;
      let dt = this.alpha * dx / Math.sqrt(G * Math.max(this.hmax, 0.005)); if (dt > this.dtMax) dt = this.dtMax; if (this.t + dt >= this.tEnd) { dt = this.tEnd - this.t; this.done = true; } if (!(dt > 0)) { this.done = true; return; }
      const qx = this.qx, qy = this.qy, nx = this.qx2, ny = this.qy2, gdt = G * dt / dx, gf = G * dt * n2, sx = this.sx, sy = this.sy, ux = this.ux, uy = this.uy, cf = fr * Math.sqrt(G), cf2 = cf * cf, cw = Math.min(cf, 1.7), cw2 = cw * cw;   // the most a face passes: critical flow (and over a check dam, the weir rate if that is less), as a multiple of depth^1.5
      // flows across the faces between cells: east–west …
      for (let j = 0; j < H; j++) {
        let f = j * W1 + 1, c = j * W + 1; nx[f - 1] = 0;
        for (let i = 1; i < W; i++, f++, c++) {
          const hl = h[c - 1], hr = h[c]; if (hl <= hmin && hr <= hmin) { nx[f] = 0; continue; }
          const zl = zb[c - 1], zr = zb[c], el = zl + hl, er = zr + hr; let zm = zl > zr ? zl : zr, wr = false; if (sx !== null && sx[f] > zm) { zm = sx[f]; wr = true; }   // a check dam on this face: water passes only over its crest, as over a weir
          let hf = (el > er ? el : er) - zm; if (ux !== null && hf > ux[f] - zm) hf = ux[f] - zm;   // under a building with an undercroft the opening stops at the soffit
          if (hf > hmin) { const qo = qx[f]; let q = (th * qo + thc * (qx[f - 1] + qx[f + 1]) - gdt * hf * (er - el)) / (1 + gf * (qo < 0 ? -qo : qo) / (hf * hf * Math.cbrt(hf))); const h3 = hf * hf * hf; if (q * q > (wr ? cw2 : cf2) * h3) { const qm = (wr ? cw : cf) * Math.sqrt(h3); q = q > 0 ? qm : -qm; } nx[f] = q; }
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
          const zl = zb[f - W], zr = zb[f], el = zl + hl, er = zr + hr; let zm = zl > zr ? zl : zr, wr = false; if (sy !== null && sy[f] > zm) { zm = sy[f]; wr = true; }
          let hf = (el > er ? el : er) - zm; if (uy !== null && hf > uy[f] - zm) hf = uy[f] - zm;
          if (hf > hmin) { const qo = qy[f]; let q = (th * qo + thc * (qy[f - W] + qy[f + W]) - gdt * hf * (er - el)) / (1 + gf * (qo < 0 ? -qo : qo) / (hf * hf * Math.cbrt(hf))); const h3 = hf * hf * hf; if (q * q > (wr ? cw2 : cf2) * h3) { const qm = (wr ? cw : cf) * Math.sqrt(h3); q = q > 0 ? qm : -qm; } ny[f] = q; }
          else ny[f] = 0;
        }
      }
      if (this.wx) { const w = this.wx; for (let k = 0; k < w.length; k++) nx[w[k]] = 0; } if (this.wy) { const w = this.wy; for (let k = 0; k < w.length; k++) ny[w[k]] = 0; }
      // the open edges: out at normal depth
      const bx = this.bx, by = this.by, kb = this.bcOpen ? this.sqS / this.n : 0;
      for (let k = 0; k < bx.length; k += 3) { const hc = h[bx[k + 1]]; let q = 0; if (hc > hmin && kb > 0) { const cb = Math.cbrt(hc); q = hc * cb * cb * kb; } nx[bx[k]] = q * bx[k + 2]; }
      for (let k = 0; k < by.length; k += 3) { const hc = h[by[k + 1]]; let q = 0; if (hc > hmin && kb > 0) { const cb = Math.cbrt(hc); q = hc * cb * cb * kb; } ny[by[k]] = q * by[k + 2]; }
      // new depths; if any cell would be drained below zero, hold its outflows back to what it has and work them again
      const ex = this.rainStep(dt), k1 = dt / dx, h2 = this.h2; this.update(nx, ny, h2, k1, ex, dx / dt * 0.999);
      let bo = 0; for (let k = 0; k < bx.length; k += 3) bo += nx[bx[k]] * bx[k + 2]; for (let k = 0; k < by.length; k += 3) bo += ny[by[k]] * by[k + 2]; this.vol.out += bo * dx * dt;
      this.h = h2; this.h2 = h; this.qx = nx; this.qx2 = qx; this.qy = ny; this.qy2 = qy;
      if (this.net) this.netStep(dt);
      this.t += dt; this.dt = dt; this.steps++;
      if (this.steps % this.velEvery === 0) this.velocities();
      if (this.done) this.flushMax();
    }
    // new depths from the face flows. A cell that would be drained below zero has its outflows held back to what it holds, and what its neighbours
    // were to get from it is taken off them again; a neighbour left short by that is treated the same way, until none is. (Only those cells are touched.)
    update(nx, ny, h2, k1, ex, av) {
      const W = this.W, H = this.H, h = this.h, act = this.act, W1 = W + 1, mx = this.maxH, Q = this.fixQ, st = this.fixS; let hm = 0, sum = 0, wet = 0, clip = 0, nq = 0;
      for (let j = 0; j < H; j++) { let c = j * W, fw = j * W1;
        for (let i = 0; i < W; i++, c++, fw++) {
          if (!act[c]) { h2[c] = 0; continue; }
          const h0 = h[c]; if (h0 > mx[c]) mx[c] = h0;   // (the highest depth so far: the depth this step started from)
          let hn = h0 + k1 * (nx[fw] - nx[fw + 1] + ny[c] - ny[c + W]) + ex;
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
    flushMax() { const h = this.h, mx = this.maxH; for (let c = 0; c < h.length; c++) if (h[c] > mx[c]) mx[c] = h[c]; }   // (the depths as they stand, into the highest so far: for a look at them between steps)
    netStep(dt) {
      const N = this.net, h = this.h, A = this.A, pits = N.pits, pipes = N.pipes, F = this.F, Ku = this.Ku, zb = this.zb; this.pitIn.fill(0);
      for (const i of N.order) {
        const p = pits[i], c = p.cell, d = c >= 0 ? h[c] : 0, inflow = this.pitIn[i]; let cap = 0, sur = 0;
        let pot = 0, de = d; if (p.inlet && !p.grate && p.out >= 0 && c >= 0) { const il = pipes[p.out].usIL - zb[c]; if (il > 0) de = d - il; }   // a culvert inlet takes water once it is over the pipe invert
        if (p.inlet && c >= 0 && de > 0.002) { const f = p.grate ? F : 1; pot = f * Math.min(1.66 * p.P * de * Math.sqrt(de), 0.67 * p.A * Math.sqrt(2 * G * de)); const lim = 0.5 * de * A / dt; if (pot > lim) pot = lim; }
        if (p.out >= 0) {
          const q = pipes[p.out], b = pits[q.ds], hus = (c >= 0 ? zb[c] : p.sl) + d;
          let tw = q.dsIL + q.D; if (b.cell >= 0) { const wl = zb[b.cell] + h[b.cell]; if ((b.toSurface || this.pitFull[q.ds]) && wl > tw) tw = wl; }
          const dH = hus - tw, Qc = dH > 0 ? Math.sqrt(dH / (q.L / (q.K * q.K) + Ku / (2 * G * q.Ar * q.Ar))) : 0; let Q;
          if (inflow + pot <= Qc) { Q = inflow + pot; cap = pot; this.pitFull[i] = 0; } else if (inflow <= Qc) { Q = Qc; cap = Qc - inflow; this.pitFull[i] = 1; } else { Q = Qc; sur = inflow - Qc; this.pitFull[i] = 1; }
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
        rain: v.rain, loss: v.loss, out: v.out, cap: v.cap, sur: v.sur, toSurf: v.toSurf, left: v.left, clip: v.clip };
      s.err = v.rain - v.loss - v.out - v.left - s.store + v.clip; return s;
    }
    netState() { if (!this.net) return null; return { pipeQ: this.pipeQ.slice(), pipeCap: this.pipeCap.slice(), pitCap: this.pitCap.slice(), pitSur: this.pitSur.slice() }; }
    netPeaks() { if (!this.net) return null; return { pkPipe: this.pkPipe.slice(), pkCap: this.pkCap.slice(), pkSur: this.pkSur.slice(), vCap: Array.from(this.vCap), vSur: Array.from(this.vSur) }; }
  }

  /* ================================================================ the simulation as a service: messages in, frames out (a Web Worker, or the page itself) */
  function workerMain(scope) {
    let sim = null, running = false, outDt = 60, nextOut = 0, kOut = 0, lastPrev = 0, budget = 28, gap = 0, rate = 0, wall0 = 0, sim0 = 0, token = 0;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const post = (m, tr) => scope.postMessage(m, tr || []);
    let cost = 0, busy = 0; const sendFrame = (store, final) => { const t00 = now(), f = sim.frame(), m = { type: 'frame', k: store ? kOut++ : -1, t: sim.t, h: f.h, u: f.u, v: f.v, stats: sim.stats(), net: sim.netState(), final: !!final, busy };
      if (final || (store && kOut % 8 === 0)) { sim.flushMax(); m.maxH = sim.maxH.slice(); m.maxV = sim.maxV.slice(); m.maxDV = sim.maxDV.slice(); m.maxHz = sim.maxHz.slice(); m.peaks = sim.netPeaks(); }
      post(m, [f.h.buffer, f.u.buffer, f.v.buffer]); const t1 = now(); cost = cost ? cost * 0.7 + (t1 - t00) * 0.3 : t1 - t00; lastPrev = t1; };
    const loop = (tk) => {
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
      if (m.type === 'init') { token++; running = false; try { sim = new Sim(m.cfg); } catch (err) { post({ type: 'error', msg: String(err && err.message || err) }); return; } outDt = m.outDt || 60; nextOut = outDt; kOut = 0; busy = 0; budget = m.budget || 28; gap = m.gap || 0; rate = m.rate || 0; sendFrame(true, false); post({ type: 'ready' }); }
      else if (m.type === 'run') { if (sim && !sim.done && !running) { running = true; wall0 = now(); sim0 = sim.t; token++; const tk = token; setTimeout(() => loop(tk), 0); } }
      else if (m.type === 'pause') { running = false; if (sim) sendFrame(false, false); }
      else if (m.type === 'rate') { rate = m.rate || 0; wall0 = now(); if (sim) sim0 = sim.t; }
      else if (m.type === 'stop') { running = false; sim = null; token++; }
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

  return { G, gridStats, gridAt, surfAsciiGrid, surfXYZ, surfGeoTiff, surfLandXml, surfDxfFaces, tinToGrid, autoCell, niceCell, makeSimGrid, raiseBuildings, underFaces, wallFaces, damFaces, earclip, padLevels, polyArea, applyPads, applySurface, BRIS_IFD, aepLabel, durLabel, ifdParse, ifdI, ifdDepth, arrIfdUrl, arrIfdTables, arrIfdTable, arrIfdNote, arrIfdAt, tmInv, parseArrPatterns, arrBand, parseHyetograph, makeStorm,
    PIT_TYPES, PIPE_N, normNet, parseProject, parseLandXmlPipes, inletGeom, pitPlan, prepNet, hazClass, Sim, workerMain, demoSite };
}
if (typeof module === 'object' && module.exports) module.exports = GriddyCoreFactory;
