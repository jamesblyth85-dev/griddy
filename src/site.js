/* Griddy site search: find a Queensland address the way Groundwork does (the State's address points and land parcels), then fetch what is needed to model it:
 * the lot boundaries, the ground (the State's LiDAR ground model, or a surface built from its contours) and the aerial photo.
 * The look-up, the services and the level-between-contours method are Groundwork's own, so a site reads the same in both. */
function GriddySite(Core) {
  'use strict';
  const SVC = {
    cad: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/QSCF_LandParcelPropertyFramework/MapServer',
    cont: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Elevation/Contours/MapServer',
    img: 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/TimeSeries/AerialOrtho_AllUsers/ImageServer',
    dem: 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer'   // the State's LiDAR ground models (1 m), with the 30 m SRTM model behind them
  };
  const LYR = { address: 0, lot: 120, road: 145 }, CONTOUR_LAYER = { 1: 30, 5: 20, 10: 10 };
  const TYPES = { ST: 'Street', STREET: 'Street', RD: 'Road', ROAD: 'Road', AVE: 'Avenue', AV: 'Avenue', AVENUE: 'Avenue', TCE: 'Terrace', TERRACE: 'Terrace', DR: 'Drive', DRV: 'Drive', DRIVE: 'Drive', CT: 'Court', COURT: 'Court', PL: 'Place', PLACE: 'Place',
    CRES: 'Crescent', CR: 'Crescent', CRESCENT: 'Crescent', HWY: 'Highway', HIGHWAY: 'Highway', LN: 'Lane', LANE: 'Lane', BLVD: 'Boulevard', BVD: 'Boulevard', BOULEVARD: 'Boulevard', PDE: 'Parade', PARADE: 'Parade', CL: 'Close', CLOSE: 'Close', WAY: 'Way',
    CCT: 'Circuit', CIRCUIT: 'Circuit', ESP: 'Esplanade', ESPLANADE: 'Esplanade', GR: 'Grove', GROVE: 'Grove', PKWY: 'Parkway', PARKWAY: 'Parkway', RISE: 'Rise', TRL: 'Trail', TRAIL: 'Trail', SQ: 'Square', SQUARE: 'Square', ALY: 'Alley', ALLEY: 'Alley',
    GLADE: 'Glade', LOOP: 'Loop', VW: 'View', VIEW: 'View', WALK: 'Walk', MEWS: 'Mews', RDGE: 'Ridge', RIDGE: 'Ridge', PWY: 'Pathway', ROW: 'Row' };
  const sq = s => String(s).replace(/'/g, "''"), mgaWkid = lon => 7800 + Math.floor((lon - 108) / 6) + 49;   // GDA2020 MGA zones 49–56 = EPSG 7849–7856
  let _fetch = typeof fetch !== 'undefined' ? (...a) => fetch(...a) : null;

  /* ---------- requests */
  async function getJSON(url, params) {
    const qs = new URLSearchParams(); for (const k in params) { const v = params[k]; if (v === undefined || v === null) continue; qs.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); } qs.set('f', 'json'); let r;
    try { r = await _fetch(url + '?' + qs.toString()); } catch (e) { throw new Error('Could not reach ' + new URL(url).host + ' (' + (e.message || e) + '). Check your internet connection.'); }
    if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + new URL(url).host); const j = await r.json();
    if (j.error) throw new Error((j.error.message || 'Service error') + (j.error.details && j.error.details.length ? ' – ' + j.error.details.join('; ') : '')); return j;
  }
  async function queryAll(layerUrl, params, maxPages) {
    const out = []; let offset = 0;
    for (let i = 0; i < (maxPages || 8); i++) { const j = await getJSON(layerUrl + '/query', Object.assign({}, params, { resultOffset: offset, resultRecordCount: 2000 })), f = j.features || []; out.push(...f); if (!j.exceededTransferLimit || !f.length) break; offset += f.length; }
    return out;
  }
  const envelope = (b, wkid, pad) => ({ xmin: b[0] - (pad || 0), ymin: b[1] - (pad || 0), xmax: b[2] + (pad || 0), ymax: b[3] + (pad || 0), spatialReference: { wkid } });

  /* ---------- address search */
  function parseAddress(raw) {
    let s = String(raw || '').trim().replace(/\s+/g, ' ');
    s = s.replace(/,?\s*(australia)\s*$/i, '').replace(/,?\s*\b(QLD|Queensland)\b\s*(\d{4})?\s*$/i, '').replace(/,?\s*\b\d{4}\s*$/, '');
    const lp = s.replace(/\s|\//g, '').toUpperCase();
    if (/^(LOT)?\d+(ON)?[A-Z]{1,5}\d+$/.test(lp) && /\d/.test(lp) && !/\s[A-Za-z]{3,}/.test(s.replace(/lot|on/ig, ''))) return { lotplan: lp.replace(/^LOT/, '').replace('ON', '') };
    const parts = s.split(',').map(x => x.trim()).filter(Boolean), m = /^(?:(?:unit|u|apt|apartment|flat)?\s*(\w+)\s*\/\s*)?(\d+[A-Za-z]?)(?:\s*-\s*(\d+[A-Za-z]?))?\s+(.+)$/i.exec(parts[0] || '');
    if (!m) return { text: s };
    const unit = m[1] || null, num = m[3] ? (m[2] + '-' + m[3]) : m[2], words = m[4].split(' '); let name = null, type = null, loc = parts.slice(1).join(' ') || null, ti = -1;
    for (let i = 1; i < words.length; i++) if (TYPES[words[i].toUpperCase().replace(/\./g, '')]) { ti = i; break; }
    if (ti > 0) { name = words.slice(0, ti).join(' '); type = TYPES[words[ti].toUpperCase().replace(/\./g, '')]; if (!loc && words.length > ti + 1) loc = words.slice(ti + 1).join(' '); } else name = words.join(' ');
    return { unit, num, name, type, loc };
  }
  const FIELDS = 'address,lotplan,latitude,longitude,locality,street_number,street_name,street_type,unit_number,address_status';
  const recOf = a => ({ address: a.address, lotplan: a.lotplan, lat: a.latitude, lon: a.longitude, locality: a.locality, number: a.street_number, street: a.street_name, type: a.street_type, unit: a.unit_number, status: a.address_status });
  async function findAddresses(raw) {
    const p = parseAddress(raw), url = SVC.cad + '/' + LYR.address, base = { outFields: FIELDS, returnGeometry: false, orderByFields: 'address' };
    if (p.lotplan) return { recs: [{ address: 'Lot/Plan ' + p.lotplan, lotplan: p.lotplan, lotOnly: true }], fuzzy: false };
    if (p.text !== undefined) throw new Error('I could not read that address. Try the form "37 Glenbrae St, The Gap", or a lot on plan such as 103SP283372.');
    const clause = (useType, useLoc) => { const n = sq(p.num.toUpperCase()); let w = `(UPPER(street_number)='${n}' OR street_no_1='${n}' OR street_no_2='${n}') AND UPPER(street_name) LIKE '${sq(p.name.toUpperCase())}%'`;
      if (p.unit) w += ` AND UPPER(unit_number)='${sq(p.unit.toUpperCase())}'`; if (useType && p.type) w += ` AND UPPER(street_type)='${sq(p.type.toUpperCase())}'`; if (useLoc && p.loc) w += ` AND UPPER(locality) LIKE '${sq(p.loc.toUpperCase())}%'`; return w; };
    let feats = [], fuzzy = false;
    for (const [t, l] of [[true, true], [false, true], [true, false], [false, false]]) { if (!p.type && t) continue; if (!p.loc && l) continue; feats = await queryAll(url, Object.assign({ where: clause(t, l) }, base), 1); if (feats.length) { fuzzy = !!((p.type && !t) || (p.loc && !l)); break; } }
    const seen = new Set(), out = []; for (const f of feats) { const a = f.attributes, key = a.address + '|' + a.lotplan; if (seen.has(key)) continue; seen.add(key); out.push(recOf(a)); }
    out.sort((a, b) => (a.status === 'P' ? 0 : 1) - (b.status === 'P' ? 0 : 1)); return { recs: out, fuzzy };
  }
  // as-you-type suggestions: street number first, then the start of the street name (and optionally type / suburb)
  async function suggestAddresses(raw) {
    const m = /^(?:(?:unit|u|apt|apartment|flat)?\s*(\w+)\s*\/\s*)?(\d+[A-Za-z]?)(?:\s*-\s*(\d+[A-Za-z]?))?\s+(.+)$/i.exec(String(raw || '').trim()); if (!m) return [];
    const unit = m[1] || null, num = (m[3] ? m[2] + '-' + m[3] : m[2]).toUpperCase(), toks = m[4].split(/[\s,]+/).filter(Boolean).map(t => t.replace(/\./g, '').toUpperCase()); if (!toks.length || toks[0].length < 2) return [];
    let w = `(UPPER(street_number)='${sq(num)}' OR street_no_1='${sq(num)}' OR street_no_2='${sq(num)}') AND UPPER(street_name) LIKE '${sq(toks[0])}%'`; if (unit) w += ` AND UPPER(unit_number)='${sq(unit.toUpperCase())}'`;
    const j = await getJSON(SVC.cad + '/' + LYR.address + '/query', { where: w, outFields: FIELDS, returnGeometry: false, orderByFields: 'street_name,locality', resultRecordCount: 60 });
    const wants = toks.map(t => [t.toLowerCase(), (TYPES[t] || '').toLowerCase()]), out = [], seen = new Set();   // the remaining typed words must each begin a later word of the address, in order ("rd" also matches "Road")
    for (const f of j.features || []) { const a = f.attributes, words = String(a.address || '').toLowerCase().split(/\s+/).filter(x => !/^\d/.test(x)); let wi = 0, ok = true;
      for (const [t, ex] of wants) { while (wi < words.length && !(words[wi].replace(/^\(/, '').startsWith(t) || (ex && words[wi].startsWith(ex)))) wi++; if (wi >= words.length) { ok = false; break; } wi++; }
      const key = a.address + '|' + a.lotplan; if (!ok || seen.has(key)) continue; seen.add(key); out.push(recOf(a)); }
    out.sort((a, b) => (a.status === 'P' ? 0 : 1) - (b.status === 'P' ? 0 : 1)); return out.slice(0, 8);
  }

  /* ---------- the lot, its neighbours, the contours and the aerial */
  async function getSubject(rec) {
    const lotUrl = SVC.cad + '/' + LYR.lot, fields = 'lotplan,statedarea,tenure,locality,lga'; let lon = rec.lon, lat = rec.lat;
    if (lon == null) { const f = await queryAll(lotUrl, { where: `lotplan='${sq(rec.lotplan)}'`, outFields: 'lotplan', outSR: 4326 }, 1); if (!f.length) throw new Error('No lot found for ' + rec.lotplan); lon = f[0].geometry.rings[0][0][0]; lat = f[0].geometry.rings[0][0][1]; }
    const wkid = mgaWkid(lon); let feats = [];
    if (rec.lotplan) feats = await queryAll(lotUrl, { where: `lotplan='${sq(rec.lotplan)}'`, outFields: fields, outSR: wkid }, 1);
    if (!feats.length && lat != null) feats = await queryAll(lotUrl, { geometry: { x: lon, y: lat, spatialReference: { wkid: 4326 } }, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: fields, outSR: wkid }, 1);
    if (!feats.length) throw new Error('The address was found but no lot boundary came back for it (it may be a strata or road address).');
    const rings = []; for (const f of feats) for (const r of f.geometry.rings) rings.push(r);
    return { wkid, lon, lat, rings, lotplan: feats[0].attributes.lotplan, area: feats[0].attributes.statedarea, locality: feats[0].attributes.locality, lga: feats[0].attributes.lga };
  }
  async function getLots(box, wkid) {   // every lot that touches the window, as rings
    const feats = await queryAll(SVC.cad + '/' + LYR.lot, { where: '1=1', geometry: envelope(box, wkid, 0), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', outFields: 'lotplan', outSR: wkid }, 6);
    return feats.filter(f => f.geometry && f.geometry.rings).map(f => ({ lotplan: f.attributes.lotplan, rings: f.geometry.rings }));
  }
  // 1 m LiDAR contours where the State has them, otherwise 5 m, otherwise 10 m (and the next interval up where the window crosses too many lines to fetch).
  // The State sends each contour whole, which can be tens of kilometres of line for a few metres of it on the site: so the lines are asked for a few at a time,
  // thinned a little on the way, and only the parts near the window are kept. (pad: how far past the window to keep, so the ground at its edge has a contour both sides.)
  function clipPaths(paths, b) {
    const out = []; for (const p of paths || []) { let run = null, pin = false; for (let i = 0; i < p.length; i++) { const c = p[i], cin = c[0] >= b[0] && c[0] <= b[2] && c[1] >= b[1] && c[1] <= b[3];
      if (cin || pin) { if (!run) { run = []; if (i > 0) run.push(p[i - 1]); out.push(run); } run.push(c); } else run = null; pin = cin; } }
    return out.filter(r => r.length > 1);
  }
  async function getContours(box, wkid, pad, onProgress) {
    pad = pad == null ? 5 : pad; const keep = [box[0] - pad - 2, box[1] - pad - 2, box[2] + pad + 2, box[3] + pad + 2], MOST = { 1: 160, 5: 400, 10: 1e9 };
    for (const iv of [1, 5, 10]) {
      const url = SVC.cont + '/' + CONTOUR_LAYER[iv] + '/query', ids = (await getJSON(url, { where: '1=1', geometry: envelope(box, wkid, pad), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', returnIdsOnly: true })).objectIds || [];
      if (!ids.length || ids.length > MOST[iv]) continue;
      const feats = [], per = 3, batches = []; for (let i = 0; i < ids.length; i += per) batches.push(ids.slice(i, i + per)); let done = 0, next = 0; if (onProgress) onProgress(iv, 0, ids.length);
      const worker = async () => { while (next < batches.length) { const b = batches[next++], j = await getJSON(url, { objectIds: b.join(','), outFields: 'elevation_m', outSR: wkid, geometryPrecision: 1, maxAllowableOffset: 0.4 });
        for (const f of j.features || []) { const paths = clipPaths(f.geometry && f.geometry.paths, keep); if (paths.length) feats.push({ attributes: { elevation_m: f.attributes.elevation_m }, geometry: { paths } }); } done += b.length; if (onProgress) onProgress(iv, done, ids.length); } };
      await Promise.all([worker(), worker(), worker()]); if (feats.length) return { interval: iv, feats, lines: ids.length };
    }
    return { interval: null, feats: [] };
  }
  // the LiDAR ground model over a window: which surveys cover it (the service lays the newest LiDAR on top, and the 30 m SRTM model under everything), and the levels themselves
  async function getDemSurveys(box, wkid) {
    const j = await getJSON(SVC.dem + '/query', { geometry: envelope(box, wkid, 0), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', where: '1=1', outFields: 'objectid,name,year,title,res_value,zorder', returnGeometry: false, orderByFields: 'zorder' });
    return (j.features || []).map(f => f.attributes).filter(a => a.res_value != null).map(a => ({ id: a.objectid, name: a.name, year: a.year, res: a.res_value, title: a.title }));
  }
  const demCell = box => { const w = box[2] - box[0], h = box[3] - box[1]; for (const c of [1, 2, 3, 4, 5, 10, 20, 30]) if (w / c <= 4000 && h / c <= 2000 && w * h / (c * c) <= 2.2e6) return c; return 30; };
  async function getDem(box, wkid, cell) {   // a grid of levels, cell centred, rows south to north
    cell = cell || demCell(box); const W = Math.max(2, Math.round((box[2] - box[0]) / cell)), H = Math.max(2, Math.round((box[3] - box[1]) / cell)), b = [box[0], box[1], box[0] + W * cell, box[1] + H * cell];
    const q = new URLSearchParams({ bbox: b.join(','), bboxSR: String(wkid), imageSR: String(wkid), size: W + ',' + H, format: 'tiff', pixelType: 'F32', noData: '-9999', interpolation: 'RSP_BilinearInterpolation', f: 'image' });
    let r; try { r = await _fetch(SVC.dem + '/exportImage?' + q.toString()); } catch (e) { throw new Error('could not reach the elevation service'); } if (!r.ok) throw new Error('the elevation service answered ' + r.status);
    const buf = await r.arrayBuffer(); if (buf.byteLength < 64 || /json|html|text/.test(r.headers.get('content-type') || '')) throw new Error('the elevation service did not send levels');
    const g = await Core.surfGeoTiff(buf); if (g.W !== W || g.H !== H) throw new Error('the elevation service sent a grid of the wrong size');
    return Core.gridStats({ x0: b[0] + cell / 2, y0: b[1] + cell / 2, cx: cell, cy: cell, W, H, Z: g.Z, epsg: wkid });   // (placed by what was asked for, not by the tags in the file)
  }
  // the part of a grid inside a window, and only where inside(x, y) says so
  function cropGrid(g, box, inside) {
    const i0 = Math.max(0, Math.floor((box[0] - (g.x0 - g.cx / 2)) / g.cx)), j0 = Math.max(0, Math.floor((box[1] - (g.y0 - g.cy / 2)) / g.cy)), i1 = Math.min(g.W, Math.ceil((box[2] - (g.x0 - g.cx / 2)) / g.cx)), j1 = Math.min(g.H, Math.ceil((box[3] - (g.y0 - g.cy / 2)) / g.cy)), W = i1 - i0, H = j1 - j0;
    if (W < 2 || H < 2) throw new Error('that area is smaller than two cells of the ground model'); const Z = new Float32Array(W * H).fill(NaN);
    for (let j = 0; j < H; j++) { const y = g.y0 + (j0 + j) * g.cy; for (let i = 0; i < W; i++) { const x = g.x0 + (i0 + i) * g.cx; if (!inside || inside(x, y)) Z[j * W + i] = g.Z[(j0 + j) * g.W + i0 + i]; } }
    return Core.gridStats({ x0: g.x0 + i0 * g.cx, y0: g.y0 + j0 * g.cy, cx: g.cx, cy: g.cy, W, H, Z, epsg: g.epsg || null });
  }
  async function getEpochs(x, y, wkid) {   // the aerial surveys that cover a point, newest first
    const j = await getJSON(SVC.img + '/query', { geometry: { x, y, spatialReference: { wkid } }, geometryType: 'esriGeometryPoint', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', where: '1=1', outFields: 'objectid,name,year,capturestart,res_value', returnGeometry: false, orderByFields: 'capturestart DESC' });
    return (j.features || []).map(f => f.attributes).filter(a => a.res_value != null).map(a => ({ id: a.objectid, name: a.name, year: a.year, res: a.res_value, when: a.capturestart }));
  }
  const defaultEpoch = eps => eps.find(e => e.res <= 20) || eps[0] || null;
  // the addresses of the pictures a map of the place is made of: the aerial photo, and the State's own drawing of its contours (lines with their levels written on, see-through)
  function aerialUrl(box, wkid, epoch, w, h) {
    const q = new URLSearchParams({ bbox: box.join(','), bboxSR: String(wkid), imageSR: String(wkid), size: w + ',' + h, format: 'jpgpng', interpolation: 'RSP_BilinearInterpolation', f: 'image' });
    if (epoch && epoch.id != null) q.set('mosaicRule', JSON.stringify({ mosaicMethod: 'esriMosaicLockRaster', lockRasterIds: [epoch.id], ascending: true, mosaicOperation: 'MT_FIRST' })); return SVC.img + '/exportImage?' + q.toString();
  }
  const contourPicUrl = (box, wkid, w, h, dpi) => SVC.cont + '/export?' + new URLSearchParams({ bbox: box.join(','), bboxSR: String(wkid), imageSR: String(wkid), size: w + ',' + h, dpi: String(Math.round(dpi || 96)), format: 'png32', transparent: 'true', f: 'image' }).toString();
  async function getAerial(box, wkid, epoch, maxPx) {   // one picture of the window, north up
    const w0 = box[2] - box[0], h0 = box[3] - box[1], k = Math.min((maxPx || 2048) / Math.max(w0, h0), 12), w = Math.max(64, Math.round(w0 * k)), h = Math.max(64, Math.round(h0 * k));
    let r; try { r = await _fetch(aerialUrl(box, wkid, epoch, w, h)); } catch (e) { throw new Error('could not reach the aerial imagery service'); } if (!r.ok) throw new Error('the aerial imagery service answered ' + r.status);
    const b = await r.blob(); if (!/^image\//.test(b.type || 'image/')) throw new Error('the aerial imagery service did not send a picture'); return createImageBitmap(b);
  }

  /* ---------- a ground surface from contour lines.
   * From each point, sixteen straight lines are looked along both ways to the first contour each way. A line that finds two different levels gives a level by simple proportion, and the steepest
   * lines count most. That keeps a gully floor falling from one contour's nose to the next instead of damming it at the level of the contour either side, which is what matters for water.
   * Inside a closed contour (a hilltop, or a hollow's floor) every line finds the same level, and the ground is left flat at it: the contours say nothing more. */
  const NL = 16, DIRS = (() => { const d = new Float64Array(NL * 2); for (let k = 0; k < NL; k++) { const a = (k + 0.37) * Math.PI / NL; d[2 * k] = Math.cos(a); d[2 * k + 1] = Math.sin(a); } return d; })();
  function contourIndex(cont, box) {
    let n = 0; const feats = (cont && cont.feats) || []; for (const f of feats) { if (!f.geometry || !isFinite(+f.attributes.elevation_m)) continue; for (const p of f.geometry.paths || []) n += Math.max(0, p.length - 1); }
    const S = new Float64Array(n * 4), Z = new Float32Array(n); let m = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; if (box) { x0 = box[0]; y0 = box[1]; x1 = box[2]; y1 = box[3]; }
    for (const f of feats) { const z = +f.attributes.elevation_m; if (!f.geometry || !isFinite(z)) continue; for (const p of f.geometry.paths || []) for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i]; if (a[0] === b[0] && a[1] === b[1]) continue; S[4 * m] = a[0]; S[4 * m + 1] = a[1]; S[4 * m + 2] = b[0]; S[4 * m + 3] = b[1]; Z[m++] = z;
      if (a[0] < x0) x0 = a[0]; if (b[0] < x0) x0 = b[0]; if (a[0] > x1) x1 = a[0]; if (b[0] > x1) x1 = b[0]; if (a[1] < y0) y0 = a[1]; if (b[1] < y0) y0 = b[1]; if (a[1] > y1) y1 = a[1]; if (b[1] > y1) y1 = b[1]; } }
    n = m; if (!n) return { n: 0 }; x0 -= 1; y0 -= 1; x1 += 1; y1 += 1; let cs = 8; while ((x1 - x0) * (y1 - y0) / (cs * cs) > 500000) cs *= 2;
    const nx = Math.max(1, Math.ceil((x1 - x0) / cs)), ny = Math.max(1, Math.ceil((y1 - y0) / cs)), start = new Int32Array(nx * ny + 1), span = i => { const o = 4 * i; return [Math.floor((Math.min(S[o], S[o + 2]) - x0) / cs), Math.floor((Math.max(S[o], S[o + 2]) - x0) / cs), Math.floor((Math.min(S[o + 1], S[o + 3]) - y0) / cs), Math.floor((Math.max(S[o + 1], S[o + 3]) - y0) / cs)]; };
    for (let i = 0; i < n; i++) { const q = span(i); for (let Y = q[2]; Y <= q[3]; Y++) for (let X = q[0]; X <= q[1]; X++) start[Y * nx + X + 1]++; } for (let c = 0; c < nx * ny; c++) start[c + 1] += start[c];
    const ids = new Int32Array(start[nx * ny]), fill = start.slice(0, nx * ny); for (let i = 0; i < n; i++) { const q = span(i); for (let Y = q[2]; Y <= q[3]; Y++) for (let X = q[0]; X <= q[1]; X++) ids[fill[Y * nx + X]++] = i; }
    return { n, S, Z, x0, y0, cs, nx, ny, start, ids, iv: (cont && cont.interval) || 1, ht: 0, hz: 0 };
  }
  // the first contour met along a ray from (x, y), further off than tmin: its distance and level are left in ix.ht and ix.hz
  function cast(ix, x, y, dx, dy, tmin) {
    const cs = ix.cs, nx = ix.nx, ny = ix.ny, S = ix.S, start = ix.start, ids = ix.ids; let cx = Math.floor((x - ix.x0) / cs), cy = Math.floor((y - ix.y0) / cs); if (cx < 0 || cy < 0 || cx >= nx || cy >= ny) return false;
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, tdx = dx !== 0 ? cs / Math.abs(dx) : Infinity, tdy = dy !== 0 ? cs / Math.abs(dy) : Infinity;
    let tmx = dx !== 0 ? (dx > 0 ? ix.x0 + (cx + 1) * cs - x : x - (ix.x0 + cx * cs)) / Math.abs(dx) : Infinity, tmy = dy !== 0 ? (dy > 0 ? ix.y0 + (cy + 1) * cs - y : y - (ix.y0 + cy * cs)) / Math.abs(dy) : Infinity;
    for (;;) {
      const c = cy * nx + cx, e = start[c + 1], out = tmx < tmy ? tmx : tmy; let best = Infinity, bi = -1;
      for (let q = start[c]; q < e; q++) { const id = ids[q], o = id * 4, ax = S[o], ay = S[o + 1], ex = S[o + 2] - ax, ey = S[o + 3] - ay, den = dx * ey - dy * ex; if (den > -1e-12 && den < 1e-12) continue; const wx = ax - x, wy = ay - y, t = (wx * ey - wy * ex) / den; if (t <= tmin || t >= best) continue; const u = (wx * dy - wy * dx) / den; if (u < -1e-9 || u > 1.000000001) continue; best = t; bi = id; }
      if (best <= out + 1e-9) { ix.ht = best; ix.hz = ix.Z[bi]; return true; }
      if (tmx < tmy) { cx += sx; tmx += tdx; } else { cy += sy; tmy += tdy; } if (cx < 0 || cy < 0 || cx >= nx || cy >= ny) return false;
    }
  }
  function levelAt(ix, x, y) {
    if (!ix.n) return NaN; let sw = 0, sz = 0, flat = 0, fmin = Infinity, fmax = -Infinity, nt = Infinity, nz = NaN, ndx = 0, ndy = 0;
    for (let k = 0; k < NL; k++) { const dx = DIRS[2 * k], dy = DIRS[2 * k + 1], hp = cast(ix, x, y, dx, dy, -1e-9), tp = ix.ht, zp = ix.hz, hm = cast(ix, x, y, -dx, -dy, -1e-9), tm = ix.ht, zm = ix.hz;
      if (hp) { if (tp < 1e-6) return zp; if (tp < nt) { nt = tp; nz = zp; ndx = dx; ndy = dy; } } if (hm) { if (tm < 1e-6) return zm; if (tm < nt) { nt = tm; nz = zm; ndx = -dx; ndy = -dy; } }
      if (hp && hm) { if (zp !== zm) { const sp = tp + tm, s = Math.abs(zp - zm) / sp, w = s * s * s; sw += w; sz += w * (zm + (zp - zm) * tm / sp); } else { flat++; if (zp < fmin) fmin = zp; if (zp > fmax) fmax = zp; } } }
    if (sw > 0) return sz / sw; if (flat) return (fmin + fmax) / 2;
    if (!(nt < Infinity)) return NaN;   // nothing in sight at all
    // contours on one side only (the edge of what was fetched): carry the fall between the nearest contour and the next one behind it out to here, by no more than one interval
    let t2 = nt; for (let i = 0; i < 6; i++) { if (!cast(ix, x, y, ndx, ndy, t2 + 1e-6)) break; t2 = ix.ht; if (ix.hz !== nz) { const d = (nz - ix.hz) / (t2 - nt) * nt, lim = 0.95 * ix.iv; return nz + (d > lim ? lim : d < -lim ? -lim : d); } }
    return nz;
  }
  // the grid over a window (cell centred, rows south to north), only where inside(x, y) says so; worked in slices so the page stays alive
  async function contourGrid(cont, box, cell, inside, onProgress) {
    const ix = contourIndex(cont, box); if (!ix.n) throw new Error('there are no contour lines with levels here');
    const W = Math.max(3, Math.floor((box[2] - box[0]) / cell)), H = Math.max(3, Math.floor((box[3] - box[1]) / cell)), Z = new Float32Array(W * H).fill(NaN), x0 = box[0] + cell / 2, y0 = box[1] + cell / 2; let t0 = Date.now();
    for (let j = 0; j < H; j++) { const y = y0 + j * cell; for (let i = 0; i < W; i++) { const x = x0 + i * cell; if (inside && !inside(x, y)) continue; Z[j * W + i] = levelAt(ix, x, y); }
      if (Date.now() - t0 > 45) { if (onProgress) onProgress((j + 1) / H); await new Promise(r => setTimeout(r, 0)); t0 = Date.now(); } }
    // one light pass of smoothing takes the kinks out at the contour lines without moving them
    const S = Z.slice(); for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i, c = Z[k]; if (c !== c) continue; let s = 4 * c, w = 4; for (const o of [-1, 1, -W, W]) { const v = Z[k + o]; if (v === v) { s += v; w++; } } S[k] = s / w; }
    return Core.gridStats({ x0, y0, cx: cell, cy: cell, W, H, Z: S, epsg: null });
  }
  const inRing = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const ringArea = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };
  const bboxOf = rings => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const r of rings) for (const p of r) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } return [x0, y0, x1, y1]; };
  return { SVC, parseAddress, findAddresses, suggestAddresses, getSubject, getLots, getContours, getDemSurveys, getDem, demCell, cropGrid, clipPaths, getEpochs, defaultEpoch, getAerial, aerialUrl, contourPicUrl, contourIndex, levelAt, contourGrid, inRing, ringArea, bboxOf, mgaWkid, setFetch(f) { _fetch = f; } };
}
if (typeof module === 'object' && module.exports) module.exports = GriddySite;
