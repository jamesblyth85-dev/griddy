/* Griddy site search: find a Queensland address the way Groundwork does (the State's address points and land parcels), then fetch what is needed to model it:
 * the lot boundaries, the ground (the State's LiDAR ground model, or a surface built from its contours) and the aerial photo.
 * The look-up, the services and the level-between-contours method are Groundwork's own, so a site reads the same in both. */
function GriddySite(Core) {
  'use strict';
  const SVC = {
    cad: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/QSCF_LandParcelPropertyFramework/MapServer',
    cont: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Elevation/Contours/MapServer',
    img: 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/TimeSeries/AerialOrtho_AllUsers/ImageServer',
    dem: 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer',   // the State's LiDAR ground models (1 m), with the 30 m SRTM model behind them
    bld: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Structure/BuildingsAndSettlements/MapServer/11'   // building outlines taken from LiDAR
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

  /* ---------- the surface types, for the roughness: the State's land use mapping (QLUMP) under OpenStreetMap's roads, paths, parks, bush, water and buildings */
  const LANDUSE = 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/LandUse/MapServer/0';
  function luType(a) {   // a QLUMP land use (its primary, secondary and tertiary names, ALUM classes) as one of Griddy's surface types: the most particular name that says
    for (const v of [a.tertiary, a.secondary, a.primary_]) { const k = luName(String(v || '').toLowerCase()); if (k) return k; } return ''; }
  function luName(t) {
    if (/marsh|wetland|swamp|mangrove|saltpan|estuar|lake|reservoir|river|channel|aqueduct|water/.test(t)) return /marsh|wetland|swamp|saltpan/.test(t) ? 'scrub' : /mangrove/.test(t) ? 'bush' : 'water';
    if (/residential|farm buildings|rural living/.test(t)) return 'res';
    if (/road|railway|airport|transport|navigation/.test(t)) return /rail/.test(t) ? 'bare' : 'paved';
    if (/commercial|manufactur|industr|utilit|service|mining|mine|quarr|waste|sewage/.test(t)) return /mining|mine|quarr/.test(t) ? 'bare' : 'paved';
    if (/grazing|pasture/.test(t)) return 'pasture';
    if (/crop|horticult|orchard|vine|sugar|cotton|cereal|irrigat|plantation|nursery|tree fruit/.test(t)) return /plantation/.test(t) ? 'bush' : 'crop';
    if (/forest|conservation|nature|national park|protected|native|remnant|managed resource|minimal use|other minimal/.test(t)) return 'bush';
    if (/recreation|park|sport|cemeter|turf|grass/.test(t)) return 'grass';
    return '';
  }
  async function getLandUse(box, wkid, cell) {
    const feats = await queryAll(LANDUSE, { where: '1=1', geometry: envelope(box, wkid, 0), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', outFields: 'primary_,secondary,tertiary,alum_code', outSR: wkid, geometryPrecision: 2, maxAllowableOffset: Math.max(0.25, (cell || 1) / 2) }, 10);
    const out = []; for (const f of feats) { const a = f.attributes || {}, k = luType(a), g = ((f.geometry && f.geometry.rings) || []).filter(r => r.length >= 3); if (k && g.length) out.push({ k, src: 'lu', r: 1, t: 'poly', g, what: a.tertiary || a.secondary || a.primary_ || '' }); }
    return out;
  }
  // a Mapbox vector tile (OpenFreeMap's OpenStreetMap tiles), read: its layers, each with its features' tags and geometry in tile units
  function mvtRead(buf) {
    const b = new Uint8Array(buf), td = new TextDecoder(), layers = {}; let p = 0;
    const vi = () => { let r = 0, m = 1, x; do { x = b[p++]; r += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return r; };
    const skip = w => { if (w === 0) vi(); else if (w === 1) p += 8; else if (w === 2) { const l = vi(); p += l; } else if (w === 5) p += 4; else throw new Error('a vector tile that could not be read'); };
    const str = () => { const l = vi(), v = td.decode(b.subarray(p, p + l)); p += l; return v; }, packed = () => { const l = vi(), e = p + l, a = []; while (p < e) a.push(vi()); return a; };
    while (p < b.length) { const k = vi(); if (k >> 3 !== 3 || (k & 7) !== 2) { skip(k & 7); continue; }
      const end = p + vi(), L = { name: '', extent: 4096, keys: [], vals: [], feats: [] };
      while (p < end) { const k2 = vi(), f2 = k2 >> 3, w2 = k2 & 7;
        if (f2 === 1) L.name = str(); else if (f2 === 3) L.keys.push(str()); else if (f2 === 5) L.extent = vi();
        else if (f2 === 4) { const e = p + vi(); let v = null; while (p < e) { const k3 = vi(), f3 = k3 >> 3; if (f3 === 1) v = str(); else if (f3 === 2) { v = new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, true); p += 4; } else if (f3 === 3) { v = new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, true); p += 8; } else if (f3 === 4 || f3 === 5) v = vi(); else if (f3 === 6) { const z = vi(); v = z % 2 ? -(z + 1) / 2 : z / 2; } else if (f3 === 7) v = !!vi(); else skip(k3 & 7); } L.vals.push(v); }
        else if (f2 === 2) { const e = p + vi(), F = { type: 0, tags: [], cmd: [] }; while (p < e) { const k3 = vi(), f3 = k3 >> 3, w3 = k3 & 7; if (f3 === 2 && w3 === 2) F.tags = packed(); else if (f3 === 3) F.type = vi(); else if (f3 === 4 && w3 === 2) F.cmd = packed(); else skip(w3); } L.feats.push(F); }
        else skip(w2); }
      layers[L.name] = L; }
    return layers;
  }
  function mvtGeom(cmd) { const out = []; let x = 0, y = 0, cur = null, i = 0; const zz = v => v % 2 ? -(v + 1) / 2 : v / 2;
    while (i < cmd.length) { const c = cmd[i++], id = c & 7, n = Math.floor(c / 8); if (id === 1 || id === 2) for (let k = 0; k < n; k++) { x += zz(cmd[i++]); y += zz(cmd[i++]); if (id === 1) { cur = [[x, y]]; out.push(cur); } else if (cur) cur.push([x, y]); } } return out; }
  // OpenStreetMap's surface types: [layer, class] -> a surface type, its rank (laid over the lower) and a width for lines
  const RW = { motorway: 24, trunk: 20, primary: 16, secondary: 13, tertiary: 11, minor: 8, service: 5, raceway: 10, busway: 8, track: 3, path: 2.2 }, WW = { river: 12, canal: 8, stream: 3, ditch: 1.5, drain: 1.5 };
  function osmType(lay, tg) {
    const c = tg.class, sc = tg.subclass || '';
    if (lay === 'transportation') { if (tg.brunnel === 'tunnel' || tg.brunnel === 'bridge') return null; if (c === 'rail' || c === 'transit') return { k: 'bare', r: 5, w: 4 }; const w = RW[c]; if (!w) return null; const un = tg.surface === 'unpaved';
      return { k: c === 'path' ? (un ? 'track' : 'path') : c === 'track' || un ? 'track' : 'road', r: 5, w }; }
    if (lay === 'building') return { k: 'roof', r: 6 };
    if (lay === 'water') return tg.brunnel === 'tunnel' ? null : { k: 'water', r: 4 };
    if (lay === 'waterway') { const w = WW[c]; return w && tg.brunnel !== 'tunnel' ? { k: 'water', r: 4, w } : null; }
    if (lay === 'landcover') { if (c === 'wood') return { k: 'bush', r: 3 }; if (c === 'farmland') return { k: 'crop', r: 3 }; if (c === 'wetland') return { k: sc === 'mangrove' ? 'bush' : 'scrub', r: 3 }; if (c === 'sand' || c === 'rock') return { k: 'bare', r: 3 };
      if (c === 'grass') return { k: /scrub|heath|shrub|fell/.test(sc) ? 'scrub' : sc === 'farmland' ? 'pasture' : 'grass', r: 3 }; return null; }
    if (lay === 'landuse') { if (/^(residential|garages|suburb|neighbourhood)$/.test(c)) return { k: 'res', r: 2 }; if (/^(commercial|retail|industrial|railway)$/.test(c)) return { k: 'paved', r: 2 }; if (/^(quarry)$/.test(c)) return { k: 'bare', r: 2 };
      if (/^(cemetery|pitch|playground|stadium|zoo|theme_park)$/.test(c)) return { k: 'grass', r: 2 }; if (/^(school|university|college|hospital|kindergarten|library)$/.test(c)) return { k: 'res', r: 2 }; if (c === 'dam') return { k: 'water', r: 2 }; return null; }
    return null;
  }
  async function getOsm(box, wkid) {
    const zone = wkid >= 28300 && wkid < 28400 ? wkid - 28300 : wkid - 7800, Z = 14, n = 2 ** Z, ll = (E, N) => Core.tmInv(E, N, zone);
    const cs = [ll(box[0], box[1]), ll(box[2], box[1]), ll(box[0], box[3]), ll(box[2], box[3])], lat0 = Math.min(...cs.map(q => q[0])), lat1 = Math.max(...cs.map(q => q[0])), lon0 = Math.min(...cs.map(q => q[1])), lon1 = Math.max(...cs.map(q => q[1]));
    const tx = lon => Math.floor((lon + 180) / 360 * n), ty = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
    const X0 = tx(lon0), X1 = tx(lon1), Y0 = ty(lat1), Y1 = ty(lat0); if ((X1 - X0 + 1) * (Y1 - Y0 + 1) > 64) throw new Error('the area is too big to fetch OpenStreetMap for');
    const tj = await (await _fetch('https://tiles.openfreemap.org/planet')).json(), tpl = (tj.tiles || [])[0]; if (!tpl) throw new Error('OpenFreeMap gave no tiles');
    const out = [], tiles = []; for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) tiles.push([x, y]);
    await Promise.all(tiles.map(async ([x, y]) => { const r = await _fetch(tpl.replace('{z}', Z).replace('{x}', x).replace('{y}', y)); if (r.status === 404 || r.status === 204) return; if (!r.ok) throw new Error('OpenFreeMap tile ' + x + '/' + y + ': HTTP ' + r.status);
      const T = mvtRead(await r.arrayBuffer());
      for (const lay of ['landuse', 'landcover', 'water', 'waterway', 'transportation', 'building']) { const L = T[lay]; if (!L) continue; const ext = L.extent || 4096;
        const toM = q => { const lon = (x + q[0] / ext) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + q[1] / ext) / n))) * 180 / Math.PI, m = Core.tmFwd(lat, lon, zone); return [m[0], m[1]]; };
        for (const F of L.feats) { const tg = {}; for (let i = 0; i + 1 < F.tags.length; i += 2) tg[L.keys[F.tags[i]]] = L.vals[F.tags[i + 1]]; const ty2 = osmType(lay, tg); if (!ty2) continue;
          const isLine = F.type === 2, isPoly = F.type === 3; if (!(isLine || isPoly) || (isLine && !ty2.w) || (isPoly && ty2.w && lay !== 'water')) { if (!(isPoly && lay === 'transportation')) continue; }
          const g = mvtGeom(F.cmd).map(R => R.map(toM)).filter(R => R.length >= (isPoly ? 3 : 2)); if (!g.length) continue;
          out.push({ k: ty2.k, src: 'osm', r: ty2.r, t: isLine ? 'line' : 'poly', w: isLine ? ty2.w : 0, g }); } } }));
    return { feats: out, tiles: tiles.length };
  }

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
    const b = await r.blob(); if (!/^image\//.test(b.type || 'image/')) throw new Error('the aerial imagery service did not send a picture'); const bmp = await createImageBitmap(b); try { bmp.blob = b; } catch (e) { /* (kept to save with a project) */ } return bmp;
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
  /* ---------- buildings: the State's building outlines, taken from LiDAR (the layer Groundwork draws) */
  async function getBuildings(box, wkid) {   // the newest outline of every building that touches the window: [{ ring (the outline), rings (with any courtyards), c, area }]
    const feats = await queryAll(SVC.bld, { where: '1=1', geometry: envelope(box, wkid, 0), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', outFields: 'objectid,capturestartdate', outSR: wkid, geometryPrecision: 2, maxAllowableOffset: 0.15 }, 12);
    feats.sort((a, b) => ((b.attributes || {}).capturestartdate || 0) - ((a.attributes || {}).capturestartdate || 0));
    const out = [], cs = 40, hash = new Map(), cells = bb => { const L = []; for (let i = Math.floor(bb[0] / cs); i <= Math.floor(bb[2] / cs); i++) for (let j = Math.floor(bb[1] / cs); j <= Math.floor(bb[3] / cs); j++) L.push(i + ',' + j); return L; };
    for (const f of feats) {
      const rings = ((f.geometry && f.geometry.rings) || []).filter(r => r.length >= 4); let big = null, ba = 0; for (const r of rings) { const a = ringArea(r); if (a > ba) { ba = a; big = r; } } if (!big || ba < 5) continue;
      let cx = 0, cy = 0; for (const p of big) { cx += p[0]; cy += p[1]; } cx /= big.length; cy /= big.length; const bb = bboxOf([big]), keys = cells(bb);
      let old = false; for (const k of keys) { for (const o of hash.get(k) || []) if (inRing(o.ring, cx, cy) || inRing(big, o.c[0], o.c[1])) { old = true; break; } if (old) break; }   // the layer keeps every survey: an older outline of a building already in is left out
      if (old) continue; const b = { ring: big, rings: rings.filter(r => r === big || ringArea(r) >= 2), c: [cx, cy], area: ba, bb }; out.push(b); for (const k of keys) { let L = hash.get(k); if (!L) hash.set(k, L = []); L.push(b); }
    }
    return out;
  }

  /* ---------- council pits and pipes: the open data Groundwork draws its stormwater from, joined into a network that can carry water.
   * The councils publish lines and points, not a network: sizes, levels and inlet types are there for some assets and missing for others, and nothing says which way a pipe runs.
   * So the lines are joined at the pits they end on (and at each other where a pit is missing), the flow direction is worked out from the levels, the way the line was drawn
   * and the fall of the ground, and whatever is not recorded is filled in with the usual figures (0.6 m of cover, 0.5% grade, a 2.4 m lintel, a 375 mm gully connection).
   * Everything that was filled in is flagged, so the result can be read for what it is: a first pass at the capacity that is in the ground. */
  const GDA94_TO_2020 = [0.59, 1.39];   // approx. GDA94 -> GDA2020 shift (m) for Queensland, used where a service cannot reproject itself
  const SWB = { bcc: 'https://services2.arcgis.com/dEKgZETqwmDAh1rP/ArcGIS/rest/services/', mbc: 'https://services-ap1.arcgis.com/152ojN3Ts9H3cdtl/arcgis/rest/services/CMB_Council_Assets/FeatureServer/',
    lcc: 'https://services5.arcgis.com/ZUCWDRj8F77Xo351/arcgis/rest/services/LCC_Stormwater_Infrastructure/FeatureServer/', rd: 'https://gis.redland.qld.gov.au/arcgis/rest/services/assets/a_asset_mapping/MapServer/',
    tr: 'https://maps.tr.qld.gov.au/arcgis/rest/services/External/External_TRMaps/MapServer/', scc: 'https://geopublic.scc.qld.gov.au/arcgis/rest/services/UtilitiesCommunication/Utilities_SCRC/MapServer/',
    gc: 'https://services-ap1.arcgis.com/lnVW0dLI3fvST2hd/ArcGIS/rest/services/', noosaZip: 'https://data.gov.au/data/dataset/6876de83-14ab-44d9-9594-85c34bf7c089/resource/07b049ac-c24c-4e73-8167-1faa79871a62/download/swpipe_polyline.assetno.zip', noosaWfs: 'https://data.gov.au/geoserver/noosa-stormwater/wfs' };
  const BCC_LIVE = "RETIRED IS NULL OR RETIRED<>'YES'", SCC_LIVE = "Status LIKE 'Active%'", GC_LIVE = "(GIS_USER_STATUS IS NULL OR (GIS_USER_STATUS NOT LIKE '%ABND%' AND GIS_USER_STATUS NOT LIKE '%OTSV%'))";
  // sr 'gda94': the service is asked in GDA94 and moved onto GDA2020; noPage: split the window, the server will not page
  const SW = [
    { by: 'Brisbane City Council', lga: /BRISBANE/i, lines: [{ url: SWB.bcc + 'Stormwater_Pipe_Existing/FeatureServer/0', where: BCC_LIVE }], points: [{ url: SWB.bcc + 'Stormwater_Manhole_Existing/FeatureServer/0', where: BCC_LIVE, hint: 'MH' }, { url: SWB.bcc + 'Stormwater_Gully_Existing/FeatureServer/0', where: BCC_LIVE }] },
    { by: 'City of Moreton Bay', lga: /MORETON BAY/i, lines: [{ url: SWB.mbc + '25', where: "ASSET_STATUS='C'" }], points: [{ url: SWB.mbc + '24', where: "ASSET_STATUS='C' AND SEARCH_PATH LIKE 'Stormwater\\Stormwater Structures%'" }] },
    { by: 'Logan City Council', lga: /LOGAN/i, sr: 'gda94', lines: [{ url: SWB.lcc + '15' }], points: [{ url: SWB.lcc + '12' }] },
    { by: 'Redland City Council', lga: /REDLAND/i, sr: 'gda94', noPage: true, lines: [{ url: SWB.rd + '27' }], points: [{ url: SWB.rd + '25' }, { url: SWB.rd + '26', hint: 'HW' }] },
    { by: 'Toowoomba Regional Council', lga: /TOOWOOMBA/i, lines: [{ url: SWB.tr + '36' }], points: [{ url: SWB.tr + '33', codes: { 32401: 'PIT', 32404: 'STORMWATER MANHOLE', 32402: 'ROOFWATER INSPECTION CHAMBER', 32403: 'ROOFWATER OUTLET' } }, { url: SWB.tr + '34', hint: 'HW' }] },   // (Toowoomba names its kinds of pit by number)
    { by: 'Noosa Shire Council', lga: /NOOSA/i, lines: [{ load: loadNoosaPipes }], points: [{ load: loadNoosaPits }] },
    { by: 'Sunshine Coast Council', lga: /SUNSHINE COAST/i, lines: [{ url: SWB.scc + '8', where: SCC_LIVE }, { url: SWB.scc + '9', where: SCC_LIVE }], points: [{ url: SWB.scc + '4', where: SCC_LIVE }] },
    { by: 'City of Gold Coast', lga: /GOLD COAST/i, lines: [{ url: SWB.gc + 'Stormwater_Drainage_Pipe_View/FeatureServer/0', where: GC_LIVE }], points: [{ url: SWB.gc + 'Stormwater_Drainage_Pit_view/FeatureServer/1', where: GC_LIVE }] }
  ];
  // servers that cap results and reject paging: split the window into four and ask again until nothing is cut off
  async function queryTiled(layerUrl, params, b, wkid, pad, depth) {
    const j = await getJSON(layerUrl + '/query', Object.assign({}, params, { geometry: envelope(b, wkid, pad) })), f = j.features || []; if (!j.exceededTransferLimit || depth >= 4) return f;
    const mx = (b[0] + b[2]) / 2, my = (b[1] + b[3]) / 2, seen = new Set(), out = [];
    for (const sb of [[b[0], b[1], mx, my], [mx, b[1], b[2], my], [b[0], my, mx, b[3]], [mx, my, b[2], b[3]]]) for (const ft of await queryTiled(layerUrl, params, sb, wkid, pad, depth + 1)) { const a = ft.attributes || {}, id = a.OBJECTID != null ? a.OBJECTID : a.objectid; if (id != null) { if (seen.has(id)) continue; seen.add(id); } out.push(ft); }
    return out;
  }
  // Noosa publishes its pipes as a shapefile and its pits through a WFS (as Groundwork reads them)
  async function zipEntries(u8) {   // minimal zip reader: { name: Uint8Array } (stored or deflated entries)
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let e = u8.length - 22; while (e > 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = {};
    for (let i = 0; i < n; i++) {
      const meth = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el + cl; if (!/\.(shp|dbf)$/i.test(name)) continue;
      const lo = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), d = u8.subarray(lo, lo + csz); if (meth === 0) { out[name.toLowerCase()] = d; continue; }
      const ds = new DecompressionStream('deflate-raw'), w = ds.writable.getWriter(); w.write(d); w.close(); out[name.toLowerCase()] = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }
    return out;
  }
  function readShapefile(shp, dbf) {   // polylines + attributes -> [{ attributes, geometry: { paths }, bb }]
    const sv = new DataView(shp.buffer, shp.byteOffset, shp.byteLength), dv = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength), td = new TextDecoder('latin1');
    const nrec = dv.getUint32(4, true), hl = dv.getUint16(8, true), rl = dv.getUint16(10, true), fields = []; let q = 32, o = 1;
    for (; dbf[q] !== 0x0d; q += 32) { const nm = td.decode(dbf.subarray(q, q + 11)).replace(/\0.*/, ''), len = dbf[q + 16], type = String.fromCharCode(dbf[q + 11]); fields.push({ nm, len, type, o }); o += len; }
    const out = []; let p = 100, k = 0;
    while (p + 8 <= shp.length && k < nrec) {
      const cl = sv.getInt32(p + 4) * 2, c = p + 8; p += 8 + cl; const rec = hl + k * rl; k++; if (dbf[rec] === 0x2a || sv.getInt32(c, true) === 0) continue;
      const np = sv.getInt32(c + 36, true), npt = sv.getInt32(c + 40, true), parts = []; for (let i = 0; i < np; i++) parts.push(sv.getInt32(c + 44 + 4 * i, true));
      const pb = c + 44 + 4 * np, paths = []; for (let i = 0; i < np; i++) { const a = parts[i], b = i + 1 < np ? parts[i + 1] : npt, path = []; for (let j = a; j < b; j++) path.push([sv.getFloat64(pb + 16 * j, true), sv.getFloat64(pb + 16 * j + 8, true)]); paths.push(path); }
      const at = {}; for (const f of fields) { const t = td.decode(dbf.subarray(rec + f.o, rec + f.o + f.len)).trim(); at[f.nm] = f.type === 'N' || f.type === 'F' ? (t === '' ? null : +t) : t; }
      out.push({ attributes: at, geometry: { paths }, bb: [sv.getFloat64(c + 4, true), sv.getFloat64(c + 12, true), sv.getFloat64(c + 20, true), sv.getFloat64(c + 28, true)] });
    }
    return out;
  }
  let _noosaPipes = null;
  async function loadNoosaPipes(b, wkid) {
    if (wkid !== 7856) return [];
    if (!_noosaPipes) _noosaPipes = (async () => { let r; try { r = await _fetch(SWB.noosaZip); } catch (e) { throw new Error('Could not reach data.gov.au (' + (e.message || e) + ')'); } if (!r.ok) throw new Error('HTTP ' + r.status + ' from data.gov.au');
      const z = await zipEntries(new Uint8Array(await r.arrayBuffer())), shp = Object.keys(z).find(n => /\.shp$/.test(n)), dbf = Object.keys(z).find(n => /\.dbf$/.test(n)); return readShapefile(z[shp], z[dbf]); })().catch(e => { _noosaPipes = null; throw e; });
    return (await _noosaPipes).filter(f => f.bb[2] >= b[0] && f.bb[0] <= b[2] && f.bb[3] >= b[1] && f.bb[1] <= b[3]);
  }
  async function loadNoosaPits(b, wkid) {
    if (wkid !== 7856) return [];
    const url = SWB.noosaWfs + '?service=WFS&version=1.1.0&request=GetFeature&typeName=noosa-stormwater:ckan_6876de83_14ab_44d9_9594_85c34bf7c089&outputFormat=application/json&srsName=EPSG:7856&maxFeatures=5000&bbox=' + b.map(v => v.toFixed(1)).join(',') + ',EPSG:7856';
    let r; try { r = await _fetch(url); } catch (e) { throw new Error('Could not reach data.gov.au (' + (e.message || e) + ')'); } if (!r.ok) throw new Error('HTTP ' + r.status + ' from data.gov.au'); let j; try { j = JSON.parse(await r.text()); } catch (e) { throw new Error('the pit service on data.gov.au answers, but no longer with the pits'); }
    return (j.features || []).filter(f => f.geometry && f.geometry.type === 'Point').map(f => ({ attributes: f.properties || {}, geometry: { x: f.geometry.coordinates[0], y: f.geometry.coordinates[1] } }));
  }
  // the council of the site; when it is not known, every council whose service can be asked about a window (not Noosa, whose whole network is one download)
  const swSources = lga => { const m = SW.filter(s => s.lga.test(String(lga || ''))); return m.length ? m : (lga ? [] : SW.filter(s => !s.lines.some(L => L.load))); };
  async function lgaAt(x, y, wkid) {   // the council area a point is in, from the lots about it
    const j = await getJSON(SVC.cad + '/' + LYR.lot + '/query', { where: '1=1', geometry: envelope([x, y, x, y], wkid, 40), geometryType: 'esriGeometryEnvelope', inSR: wkid, spatialRel: 'esriSpatialRelIntersects', outFields: 'lga', returnGeometry: false, resultRecordCount: 5 });
    for (const f of j.features || []) if (f.attributes && f.attributes.lga) return String(f.attributes.lga); return '';
  }
  // the lines and points of the councils that cover a window, as they are published: { lines: [{ path, a, s }], points: [{ x, y, a, s, hint }], by, failed, cut }
  // (a: the attributes with their names in capitals; s: which council). wkid: a GDA2020 or GDA94 MGA zone.
  async function getDrainage(box, wkid, lga, say) {
    const srcs = swSources(lga), g94 = wkid >= 28300 && wkid < 28400, out = { lines: [], points: [], by: [], failed: [], cut: false, tried: srcs.map(s => s.by), lga: lga || '' }; if (!srcs.length) return out;
    const up = a => { const o = {}; for (const k in a) o[k.toUpperCase()] = a[k]; return o; };
    const layer = async (s, L, line) => {
      let feats;
      if (L.load) feats = await L.load([box[0] - 3, box[1] - 3, box[2] + 3, box[3] + 3], wkid);
      else { const gda = s.sr === 'gda94' && !g94, sh = gda ? GDA94_TO_2020 : [0, 0], qw = gda ? wkid - 7800 + 28300 : wkid, wb = [box[0] - sh[0], box[1] - sh[1], box[2] - sh[0], box[3] - sh[1]];
        const qp = { where: L.where || '1=1', geometryType: 'esriGeometryEnvelope', inSR: qw, spatialRel: 'esriSpatialRelIntersects', outFields: '*', outSR: qw };
        if (s.noPage) feats = await queryTiled(L.url, qp, wb, qw, 3, 0); else { feats = await queryAll(L.url, Object.assign({ geometry: envelope(wb, qw, 3) }, qp), 10); if (feats.length >= 20000) out.cut = true; }
        if (gda) for (const f of feats) { const g = f.geometry; if (!g) continue; if (g.x != null) { g.x += sh[0]; g.y += sh[1]; } for (const r of g.paths || []) for (const p of r) { p[0] += sh[0]; p[1] += sh[1]; } } }
      let n = 0;
      for (const f of feats) { const g = f.geometry; if (!g) continue; const a = up(f.attributes || {});
        if (line) { for (const p of g.paths || []) if (p.length >= 2) { out.lines.push({ path: p, a, s: s.by, flow: !!s.flow }); n++; } }
        else { const x = g.x != null ? g.x : (g.points && g.points[0] ? g.points[0][0] : NaN), y = g.y != null ? g.y : (g.points && g.points[0] ? g.points[0][1] : NaN); if (L.codes && L.codes[a.SUBTYPECD]) a.SUBTYPECD = L.codes[a.SUBTYPECD]; if (x === x && y === y) { out.points.push({ x, y, a, s: s.by, hint: L.hint || '' }); n++; } } }
      return n;
    };
    await Promise.all(srcs.map(async s => {
      const jobs = s.lines.map(L => [L, true]).concat(s.points.map(L => [L, false])); let bad = 0, badPts = 0, why = '';
      const got = await Promise.all(jobs.map(async ([L, line]) => { try { return await layer(s, L, line); } catch (e) { bad++; if (!line) badPts++; why = e.message || String(e); return 0; } })), n = got.reduce((a, v) => a + v, 0);
      if (n) out.by.push(s.by); if (bad) out.failed.push({ by: s.by, why, all: bad === jobs.length, pits: badPts === s.points.length }); if (say) say(s.by + ': ' + (n ? n + ' pits and pipes' : bad ? 'no answer' : 'nothing here'));
    }));
    return out;
  }
  // what the councils call things, read the same way for all of them
  const SWF = {
    dia: ['DIAMETER', 'DIAMETER_MM', 'PIPE_DIAMETER', 'NOMINALDIAMETER', 'PIPEDIAMETER_MM', 'PIPEDIA'], w: ['WIDTH', 'WIDTH_MM', 'PIPE_WIDTH', 'BOXWIDTH_MM', 'BOXWIDTH'], h: ['HEIGHT', 'HEIGHT_MM', 'PIPE_HEIGHT', 'BOXHEIGHT_MM', 'BOXHEIGHT'],
    nb: ['NOOFBARRELS', 'CELLS', 'NO_OF_CELLS', 'NUMBER_OF_CELLS', 'BARRELS'], us: ['USIL', 'US_INVERT_LEVEL_M', 'US_INVERTLEVEL_M', 'UPSTREAM_INVERT_LEVEL', 'USIL_M'], ds: ['DSIL', 'DS_INVERT_LEVEL_M', 'DOWNSTREAM_INVERT_LEVEL', 'DSIL_M'],
    mat: ['MATERIAL_ABB', 'PIPE_TYPE', 'MATERIAL', 'CIRCULAR_PIPE_MATERIAL', 'BOX_MATERIAL'], ptype: ['PIPETYPE', 'CULVERT_USE', 'SHORT_DESCR', 'GIS_DESCRIPTION'], id: ['ASSETID', 'ASSETNUMBER', 'ASSET_ID', 'CENTRAL_ASSET_ID', 'ASSETNO', 'SAPOBJECTID', 'GIS_ID'],
    sl: ['SL', 'SURFACE_LEVEL_M', 'COVER_LEVEL'], il: ['IL', 'INVERT_LEVEL_M', 'BASE_LEVEL'], dep: ['DEPTH', 'DEPTH_M'],
    ndia: ['CHAMBER_DIAMETER_MM', 'DIAMETER', 'DIAMETER_MM', 'ASSET_DIAMETER', 'DIA'], nlen: ['INLETLENGTH_MM', 'LID_LENGTH_MM', 'CHAMBER_LENGTH_MM', 'LENGTH', 'LENGTH_MM', 'ASSET_LENGTH'], nwid: ['INLETWIDTH_MM', 'LID_WIDTH_MM', 'CHAMBER_WIDTH_MM', 'WIDTH', 'WIDTH_MM', 'ASSET_WIDTH'],
    lint: ['LINTELLENGTH', 'LINTEL_LENGTH', 'LINTEL_LENGTH_M', 'LINTELLENGTH_M', 'KERB_INLET_LENGTH', 'LINTEL_SIZE'], grate: ['INLETSIZE', 'INLET_SIZE', 'GRATED_ENTRY'],
    ntype: ['SUBTYPECD', 'INLETTYPE', 'MANHOLETYPE', 'SEARCH_PATH', 'TYPEDESCRIPTION_', 'USAGE', 'INLET_TYPE', 'ASSET_SUBTYPE', 'PIT_TYPE', 'DRAINAGE_PIT_USE', 'TYPE']
  };
  const swGet = (a, names) => { for (const k of names) { const v = a[k]; if (v != null && v !== '' && !/^(unknown|unk|n\/?a|tbc|null|<null>|not applicable)$/i.test(String(v).trim())) return v; } return null; };
  const swMm = v => { let n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, '')); if (!(n > 0)) return 0; if (n < 10) n *= 1000; return n >= 50 && n < 8000 ? n : 0; };   // a size in millimetres (8888 and 9999 stand for "not known")
  const swLv = v => { const n = typeof v === 'number' ? v : parseFloat(v); return v == null || v === '' || !isFinite(n) || n === 0 || n <= -10 || n >= 900 ? null : n; };   // a level: 0, 999 and the like mean "not recorded"
  const SW_MAT = { PC: 'RCP', RC: 'RCP', RCP: 'RCP', CONC: 'RCP', CONCRETE: 'RCP', FRC: 'FRC', FC: 'FRC', AC: 'FRC', PVC: 'uPVC', UPVC: 'uPVC', 'PVC-U': 'uPVC', HDPE: 'HDPE', PE: 'HDPE', PP: 'PP', GRP: 'GRP', DICL: 'DICL', DI: 'DICL', CSP: 'CSP', CMP: 'CSP', RCBC: 'RCBC', SLBC: 'RCBC', BC: 'RCBC' };
  function swKind(t, hint) {   // the kind of pit, from the words the council uses for it
    if (/ROOF ?WATER|INSPECTION CHAMBER|\bRIC\b/.test(t)) return 'roof';
    if (/HEADWALL|END ?STRUCT|ENDWALL|OUTLET|OUTFALL|INLET STRUCTURE/.test(t)) return 'HW';
    if (/ANTI.?POND/.test(t)) return 'APG';
    if (/TRENCH GRAT|FIELD (INLET|GULLY)|SURCHARGE|SOAKAGE|MINOR INLET|BRO PIT|FLUSH GRATE/.test(t)) return 'FIP';
    if (/KERB IN ?LINE|\bKIL\b/.test(t)) return 'KIL';
    if (/LIP IN ?LINE|\bLIL\b|KERB INLET|SIDE ENTRY|BACK (ENTRY|INLET)|CATCH ?PIT|ON ROAD|LETTERBOX|GULLY|DRAINWAY|QKIS/.test(t)) return 'KIP';
    if (/GRATE|GRATING/.test(t)) return 'FIP';
    if (/MANHOLE|MAINTENANCE HOLE|ACCESS CHAMBER|JUNCTION|\bE?MH\b/.test(t)) return 'MH';
    if (/\bNODE\b/.test(t)) return 'ND';
    if (hint) return hint;
    return /\bPIT\b|INLET/.test(t) ? 'pit' : '';
  }
  // the network: raw as getDrainage gives it; o.ground(x, y): the model's ground level there (NaN off the model); o.box: the window that was asked for
  function buildDrainage(raw, o) {
    o = o || {}; const ground = o.ground || (() => NaN), box = o.box || null, COVER = 0.6, GRADE = 0.005, SNAP = 2.0, JOIN = 0.3, fin = v => v != null && v === v && isFinite(v);
    const info = { by: raw.by || [], lines: raw.lines.length, points: raw.points.length, roof: 0, notes: [], n: {} }, cnt = (k, d) => { info.n[k] = (info.n[k] || 0) + (d == null ? 1 : d); };
    // 1. the pits, read
    const nodes = [];
    for (const p of raw.points) {
      const a = p.a, txt = SWF.ntype.map(k => a[k]).filter(v => v != null && v !== '' && !/^(to be completed|tbc|unknown|unk|n\/?a|not applicable|null)$/i.test(String(v).trim())).join(' ').toUpperCase(), kind = swKind(txt, p.hint); if (kind === 'roof') { info.roof++; continue; }
      const n = { x: p.x, y: p.y, kind, txt: txt.replace(/STORMWATER\\STORMWATER STRUCTURES\\/g, '').replace(/\b(OTHER|IPWEA|COUNCIL) - /g, '').replace(/\s+/g, ' ').trim(), id: String(swGet(a, SWF.id) || ''), s: p.s, sl: swLv(swGet(a, SWF.sl)), il: swLv(swGet(a, SWF.il)), dep: null, real: true, as: [] };
      const dp = parseFloat(swGet(a, SWF.dep)); if (dp > 0.15 && dp < 15) n.dep = dp;
      n.dia = swMm(swGet(a, SWF.ndia)); n.len = swMm(swGet(a, SWF.nlen)); n.wid = swMm(swGet(a, SWF.nwid));
      const lt = swGet(a, SWF.lint), ln = parseFloat(lt); n.lint = ln > 0.5 && ln < 12 ? ln : /SMALL/i.test(lt || '') ? 2.4 : /MEDIUM/i.test(lt || '') ? 3.6 : /LARGE/i.test(lt || '') ? 4.8 : 0;
      const gm = /(\d{3,4})\s*[xX×*]\s*(\d{3,4})/.exec(String(swGet(a, SWF.grate) || '') + ' ' + txt); n.grate = gm ? [+gm[1], +gm[2]] : null;
      nodes.push(n);
    }
    // 2. the pipes, read (roof water, rising mains and sewers are left out)
    let pipes = [];
    for (const L of raw.lines) {
      const a = L.a, pt = String(swGet(a, SWF.ptype) || '').toUpperCase(); if (/ROOF ?WATER|RISING|FOUL|SEWER|SUBSOIL/.test(pt)) { info.roof++; continue; }
      let len = 0; for (let i = 1; i < L.path.length; i++) len += Math.hypot(L.path[i][0] - L.path[i - 1][0], L.path[i][1] - L.path[i - 1][1]); if (len < 0.3) continue;
      let dia = swMm(swGet(a, SWF.dia)), w = swMm(swGet(a, SWF.w)); const h = swMm(swGet(a, SWF.h)); if (w && h) dia = h; else if (w && !dia) dia = w; if (w && Math.abs(w - dia) < 1 && !/BOX|RCBC|SLBC/.test(pt + ' ' + String(a.PIPESHAPE || a.PIPE_STRUCTURE || a.MATERIAL || '').toUpperCase())) w = 0;
      const nb = Math.min(40, Math.max(1, Math.round(parseFloat(swGet(a, SWF.nb)) || 1))), m = String(swGet(a, SWF.mat) || '').toUpperCase().trim();
      pipes.push({ path: L.path, len, dia, w, nb, us: swLv(swGet(a, SWF.us)), ds: swLv(swGet(a, SWF.ds)), mat: w ? 'RCBC' : (SW_MAT[m] || SW_MAT[m.split(/[\s-]/)[0]] || 'RCP'), id: String(swGet(a, SWF.id) || ''), s: L.s, flow: !!L.flow, gc: /GULLY CONN/.test(pt), as: [] });
    }
    cnt('pipesRead', pipes.length); cnt('pitsRead', nodes.length);
    // 3. join them: each pipe end goes to the pit it sits on; ends that meet with no pit get a joint of their own
    const CS = 4, hash = new Map(), hk = (x, y) => Math.floor(x / CS) + ',' + Math.floor(y / CS), put = n => { const k = hk(n.x, n.y); let L = hash.get(k); if (!L) hash.set(k, L = []); L.push(n); };
    for (const n of nodes) put(n);
    const near = (x, y, snap) => { let best = null, bd = Infinity; const ci = Math.floor(x / CS), cj = Math.floor(y / CS); for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (const n of hash.get(i + ',' + j) || []) { const d = Math.hypot(n.x - x, n.y - y); if (d <= (n.real ? snap : JOIN) && (d < bd - 1e-9 || (d < bd + 1e-9 && n.real && !best.real))) { bd = d; best = n; } } return best; };
    // (an end that sits on the run of another pipe joins that pipe, not a pit a metre or two to the side)
    const SC = 25, sh = new Map(); pipes.forEach((q, qi) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of q.path) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } for (let i = Math.floor((x0 - 1) / SC); i <= Math.floor((x1 + 1) / SC); i++) for (let j = Math.floor((y0 - 1) / SC); j <= Math.floor((y1 + 1) / SC); j++) { const k = i + ',' + j; let L = sh.get(k); if (!L) sh.set(k, L = []); L.push(qi); } });
    const onRun = (x, y, self) => { let best = null; for (const qi of sh.get(Math.floor(x / SC) + ',' + Math.floor(y / SC)) || []) { const q = pipes[qi]; if (q === self) continue; let ch = 0;
      for (let i = 0; i + 1 < q.path.length; i++) { const A = q.path[i], B = q.path[i + 1], vx = B[0] - A[0], vy = B[1] - A[1], L2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((x - A[0]) * vx + (y - A[1]) * vy) / L2)), d = Math.hypot(x - A[0] - t * vx, y - A[1] - t * vy), sl = Math.sqrt(L2), c = ch + t * sl; if (d <= JOIN && c > 0.4 && c < q.len - 0.4 && (!best || d < best.d)) best = { d, qi, i, t, c }; ch += sl; } } return best; };
    const endNode = (pt, self) => { let n = near(pt[0], pt[1], 0.5); if (!n && !onRun(pt[0], pt[1], self)) n = near(pt[0], pt[1], SNAP); if (!n) { n = { x: pt[0], y: pt[1], kind: 'ND', txt: '', id: '', s: '', sl: null, il: null, dep: null, real: false, as: [], dia: 0, len: 0, wid: 0, lint: 0, grate: null }; nodes.push(n); put(n); } return n; };
    for (const q of pipes) { q.a = endNode(q.path[0], q); q.b = endNode(q.path[q.path.length - 1], q); }
    // 4. levels: the ground at every pit, and which recorded inverts can be believed (within reach of the ground)
    for (const n of nodes) { const g = ground(n.x, n.y); n.on = fin(g); n.g = n.on ? g : (fin(n.sl) ? n.sl : NaN); if (fin(n.il) && fin(n.g) && !(n.il < n.g - 0.15 && n.il > n.g - 15)) n.il = null; if (!fin(n.il) && fin(n.dep) && fin(n.g)) n.il = n.g - n.dep; }
    const okLv = (v, g) => fin(v) && (!fin(g) || (v > g - 15 && v < g + 0.5));
    { const by = new Map();   // a council that gives the depth to the invert in place of its level (Logan does): read as depths below the ground
      for (const q of pipes) { if (!fin(q.us) || !fin(q.ds) || !fin(q.a.g) || !fin(q.b.g)) continue; let t = by.get(q.s); if (!t) by.set(q.s, t = { lv: 0, dp: 0 }); if (okLv(q.us, q.a.g) && okLv(q.ds, q.b.g)) t.lv++; else if (q.us > 0.1 && q.us < 12 && q.ds > 0.1 && q.ds < 12) t.dp++; }
      for (const [s, t] of by) if (t.dp >= 3 && t.dp > 2 * t.lv) { for (const q of pipes) if (q.s === s) { q.dp = true; q.us = fin(q.us) && fin(q.a.g) && q.us > 0.1 && q.us < 12 ? q.a.g - q.us : null; q.ds = fin(q.ds) && fin(q.b.g) && q.ds > 0.1 && q.ds < 12 ? q.b.g - q.ds : null; } info.notes.push(s + ' gives the depth to each pipe invert, not its level: the inverts were taken that far below the ground model.'); } }
    // the "upstream" invert is not always at the end the line starts from: each pair of inverts is laid the way that agrees with the ground and with the levels of the pipes and pit at each end
    { const inc = new Map(); for (const q of pipes) for (const n of [q.a, q.b]) { let L = inc.get(n); if (!L) inc.set(n, L = []); L.push(q); }
      const deep = (v, g, D) => { if (!fin(g)) return 0; const c = g - v - D; return c < 0.2 ? (0.2 - c) * 2 : g - v > 8 ? g - v - 8 : 0; }, meet = (v, n, self) => { let m = 2; for (const p of inc.get(n)) { if (p === self) continue; if (fin(p.us)) m = Math.min(m, Math.abs(v - p.us)); if (fin(p.ds)) m = Math.min(m, Math.abs(v - p.ds)); } if (fin(n.il)) m = Math.min(m, Math.abs(v - n.il)); return m; };
      const swaps = []; for (const q of pipes) { if (q.dp || !fin(q.us) || !fin(q.ds) || Math.abs(q.us - q.ds) < 0.02) continue; const D = (q.dia || 375) / 1000, A = deep(q.us, q.a.g, D) + deep(q.ds, q.b.g, D) + meet(q.us, q.a, q) + meet(q.ds, q.b, q), B = deep(q.us, q.b.g, D) + deep(q.ds, q.a.g, D) + meet(q.us, q.b, q) + meet(q.ds, q.a, q); if (B < A - 0.1) swaps.push(q); }   // (deep: the pipe has to be in the ground at that end, its top under the surface; meet: its invert near the others there)
      for (const q of swaps) { const t = q.us; q.us = q.ds; q.ds = t; cnt('endsSwapped'); } }
    for (const q of pipes) { if (!okLv(q.us, q.a.g)) q.us = null; if (!okLv(q.ds, q.b.g)) q.ds = null; }
    // … and a pipe that ends on the run of another one joins it there (the other pipe is cut in two at the joint)
    { const deg = new Map(), own = new Map(); for (const q of pipes) { deg.set(q.a, (deg.get(q.a) || 0) + 1); deg.set(q.b, (deg.get(q.b) || 0) + 1); own.set(q.a, q); own.set(q.b, q); }
      const cuts = new Map();
      for (const n of nodes) { if (n.real || deg.get(n) !== 1) continue; const best = onRun(n.x, n.y, own.get(n)); if (best) { let L = cuts.get(best.qi); if (!L) cuts.set(best.qi, L = []); L.push({ n, i: best.i, t: best.t, c: best.c }); } }
      if (cuts.size) { const add = [];
        for (const [qi, L] of cuts) { const q = pipes[qi]; L.sort((a, b) => a.c - b.c); let from = q.a, path = [q.path[0]], seg = 0, c0 = 0; const lvl = c => fin(q.us) && fin(q.ds) ? q.us + (q.ds - q.us) * c / q.len : null, part = (to, toPt, c1) => { path.push(toPt); const r = Object.assign({}, q, { path, a: from, b: to, len: c1 - c0, us: c0 === 0 ? q.us : lvl(c0), ds: c1 >= q.len ? q.ds : lvl(c1), as: [] }); add.push(r); from = to; path = [toPt]; c0 = c1; };
          for (const cut of L) { while (seg < cut.i) { seg++; path.push(q.path[seg]); } const A = q.path[cut.i], B = q.path[cut.i + 1]; part(cut.n, [A[0] + cut.t * (B[0] - A[0]), A[1] + cut.t * (B[1] - A[1])], cut.c); }
          while (seg < q.path.length - 2) { seg++; path.push(q.path[seg]); } part(q.b, q.path[q.path.length - 1], q.len); q.dead = true; cnt('tees', L.length); }
        pipes = pipes.filter(q => !q.dead).concat(add); } }
    pipes = pipes.filter(q => q.a !== q.b);
    // two lines between the same two pits are barrels of one pipe when they are the same size; otherwise the bigger one stays and carries the other's share as well
    const conv = q => { const D = (q.dia || 375) / 1000, w = (q.w || 0) / 1000, a = w ? w * D : Math.PI * D * D / 4, r = w ? a / (2 * (w + D)) : D / 4; return q.nb * a * Math.pow(r, 2 / 3) * (q.xk || 1); };
    const fold = (keep, gone) => { keep.xk = (keep.xk || 1) * (1 + conv(gone) / conv(keep)); gone.dead = true; if (!keep.as.includes('twin')) keep.as.push('twin'); cnt('folded'); };
    { const seen = new Map(); let ix = 0; for (const n of nodes) n.ix = ix++;
      for (const q of pipes) { const k = Math.min(q.a.ix, q.b.ix) + '|' + Math.max(q.a.ix, q.b.ix), p = seen.get(k); if (!p) { seen.set(k, q); continue; } if (p.dia === q.dia && p.w === q.w) { p.nb += q.nb; q.dead = true; } else if (conv(q) > conv(p)) { fold(q, p); seen.set(k, q); } else fold(p, q); }
      pipes = pipes.filter(q => !q.dead); }
    // 5. which way each pipe runs: the recorded inverts first; then away from an inlet; then the fall of the ground, and the way the line was drawn
    const takes = n => n.real && /^(KIP|KIL|APG|FIP|pit)$/.test(n.kind);
    for (const q of pipes) { let s = 0; q.how = 'drawn'; if (fin(q.us) && fin(q.ds) && Math.abs(q.us - q.ds) > 0.03) { s += q.us > q.ds ? 3 : -3; q.how = 'levels'; }
      const ia = takes(q.a), ib = takes(q.b), ks = ia && !ib ? 2 : ib && !ia ? -2 : 0, dz = fin(q.a.g) && fin(q.b.g) ? q.a.g - q.b.g : 0, gs = Math.abs(dz) > 0.5 ? (dz > 0 ? 1 : -1) : 0; if (!s && ks) q.how = 'inlet'; else if (!s && gs < 0) q.how = 'ground';
      s += ks + gs + 0.75; q.sc = s; if (s < 0) turn(q); }
    function turn(q) { const t = q.a; q.a = q.b; q.b = t; const u = q.us; q.us = q.ds; q.ds = u; q.path = q.path.slice().reverse(); q.sc = -q.sc; q.turned = !q.turned; }
    const cap = q => q.nb * (q.w ? q.w * (q.dia || q.w) : Math.PI * (q.dia || 375) * (q.dia || 375) / 4);
    for (let pass = 0; pass < 40; pass++) {   // one pipe out of each pit: where two leave, the lesser one is turned round when its direction was no more than a guess
      const outs = new Map(); for (const q of pipes) { let L = outs.get(q.a); if (!L) outs.set(q.a, L = []); L.push(q); } let did = 0;
      for (const [n, L] of outs) { if (L.length < 2) continue; L.sort((x, y) => (Math.abs(y.sc) >= 3 ? 1 : 0) - (Math.abs(x.sc) >= 3 ? 1 : 0) || (y.fixed ? 1 : 0) - (x.fixed ? 1 : 0) || cap(y) - cap(x) || (fin(x.b.g) ? x.b.g : 1e9) - (fin(y.b.g) ? y.b.g : 1e9));
        for (let i = 1; i < L.length; i++) { const q = L[i]; if (Math.abs(q.sc) < 1.9 && !q.fixed) { turn(q); q.sc = Math.abs(q.sc); q.fixed = true; q.how = 'network'; did++; } } }
      // … and a joint or a sealed pit where pipes meet and none leaves: the likeliest of the pipes whose direction was a guess is turned to leave
      if (!did) { const ins = new Map(); for (const q of pipes) { let L = ins.get(q.b); if (!L) ins.set(q.b, L = []); L.push(q); }
        for (const [n, L] of ins) { if (L.length < 2 || outs.has(n) || takes(n) || n.kind === 'HW') continue; const C = L.filter(q => Math.abs(q.sc) < 1.9 && !q.fixed); if (!C.length) continue; C.sort((x, y) => cap(y) - cap(x) || (fin(x.a.g) ? x.a.g : 1e9) - (fin(y.a.g) ? y.a.g : 1e9)); const q = C[0]; turn(q); q.sc = Math.abs(q.sc); q.fixed = true; q.how = 'network'; did++; } }
      if (!did) break;
    }
    { const outs = new Map(), deg = new Map(); for (const q of pipes) { deg.set(q.a, (deg.get(q.a) || 0) + 1); deg.set(q.b, (deg.get(q.b) || 0) + 1); }
      // a second pipe out of a pit that goes nowhere else (it leaves the area, or simply ends) is the same way out twice: its share is added to the first. One that feeds another part of the network cannot be kept
      for (const q of pipes) { const p = outs.get(q.a); if (!p) { outs.set(q.a, q); continue; } const big = conv(q) > conv(p) ? q : p, less = big === q ? p : q; outs.set(q.a, big); if (deg.get(less.b) === 1 && !less.b.real) fold(big, less); else { less.dead = true; cnt('left'); } } pipes = pipes.filter(q => !q.dead);
      // (and no loops: a ring of pipes is opened at its least certain one)
      const st = new Map(); for (const n of nodes) { if (st.get(n)) continue; const walk = []; let c = n; while (c && !st.get(c)) { st.set(c, 1); walk.push(c); const q = outs.get(c); c = q && !q.dead ? q.b : null; } if (c && st.get(c) === 1) { let worst = null, k = c; do { const q = outs.get(k); if (!worst || Math.abs(q.sc) < Math.abs(worst.sc)) worst = q; k = q.b; } while (k !== c); worst.dead = true; cnt('left'); } for (const w of walk) st.set(w, 2); }
      pipes = pipes.filter(q => !q.dead); }
    // 6. what each pit is
    const out = new Map(), inn = new Map(); for (const q of pipes) { out.set(q.a, q); let L = inn.get(q.b); if (!L) inn.set(q.b, L = []); L.push(q); }
    const inBox = n => !box || (n.x > box[0] && n.x < box[2] && n.y > box[1] && n.y < box[3]);
    for (const n of nodes) { const qo = out.get(n), qi = inn.get(n); n.used = !!(qo || qi);
      if (!n.real) {   // an end with no pit recorded. On the model it is an outlet or a culvert mouth only where the pipe comes to the surface; otherwise the network most likely carries on unmapped
        n.kind = 'ND';
        if (!qo && qi) { const q = qi[0], D = (q.dia || 375) / 1000, ds = fin(q.ds) ? q.ds : fin(q.us) ? q.us - Math.max(GRADE * q.len, 0.02) : NaN;
          if (!n.on || !inBox(n)) cnt('leaves'); else if (fin(ds) && n.g - ds - D < 0.5) { n.kind = 'HW'; n.as.push('outlet'); cnt('outletsAssumed'); } else { n.as.push('outlet'); n.end = true; cnt('endsDischarge'); } }   // (deeper down: taken to discharge all the same, onto the surface above the end of the pipe)
        else if (qo && !qi) { const D = (qo.dia || 375) / 1000, culvert = !qo.b.real && !out.get(qo.b) && inn.get(qo.b).length === 1;
          if (!n.on || !inBox(n)) cnt('comesIn'); else if ((qo.dia >= 450 || qo.w) && ((fin(qo.us) && n.g - qo.us - D < 0.3) || culvert)) { n.kind = 'HW'; n.as.push('inlet'); cnt('mouthsAssumed'); } else cnt('startsBlind'); }
        continue; }
      if (n.kind === 'pit') n.kind = n.lint || n.len >= 1200 ? 'KIP' : 'FIP';
      if (n.kind === '') { n.kind = 'JP'; if (n.used) { n.as.push('type'); cnt('typeAssumed'); } }
      if (n.kind === 'KIP' || n.kind === 'KIL') { let L = n.lint; if (!L && n.len >= 1200 && n.len <= 6000) L = n.len / 1000; if (!L) { L = 2.4; n.as.push('lintel'); cnt('lintelAssumed'); } n.size = (+L.toFixed(1)) + ' m lintel'; }
      else if (n.kind === 'FIP' || n.kind === 'APG') { let g = n.grate; if (!g && n.len >= 300 && n.len <= 3000 && n.wid >= 300 && n.wid <= 3000) g = [n.len, n.wid]; if (!g) { g = [900, 600]; n.as.push('grate'); cnt('grateAssumed'); } n.size = Math.round(g[0]) + ' × ' + Math.round(g[1]); }
      else if (n.kind === 'MH' || n.kind === 'JP') n.size = (n.dia >= 600 && n.dia <= 4000 ? Math.round(n.dia) : 1050) + ' dia';
    }
    // unjoined manholes and the like are no use; an inlet with no pipe recorded stays (what it takes leaves the model)
    const isInlet = n => n.kind === 'KIP' || n.kind === 'KIL' || n.kind === 'FIP' || n.kind === 'APG';
    let keep = nodes.filter(n => n.used || (n.real && isInlet(n) && n.on)); cnt('loose', keep.filter(n => !n.used).length);
    // 7. sizes that are not recorded: a gully connection is taken as 375 mm; any other pipe as the biggest pipe coming into it (375 mm at least)
    const order = []; { const deg = new Map(); for (const n of keep) deg.set(n, (inn.get(n) || []).length); const qu = keep.filter(n => !deg.get(n)); while (qu.length) { const n = qu.shift(); order.push(n); const q = out.get(n); if (q) { const d = deg.get(q.b) - 1; deg.set(q.b, d); if (!d) qu.push(q.b); } } }
    for (const n of order) { const q = out.get(n); if (!q) continue;
      if (!q.dia || (!q.w && q.dia < 225 && (q.gc || (isInlet(n) && n.kind !== 'FIP')))) { let d = 375; for (const p of inn.get(n) || []) if (p.dia > d && !p.w) d = p.dia; q.dia = d; q.as.push('size'); cnt('sizeAssumed'); } }
    // 8. inverts that are not recorded: the pit's own invert where it has one, otherwise 0.6 m of cover, never above the pipes coming in, and falling at 0.5% or more
    for (const n of order) { const q = out.get(n); if (!q) continue; const D = q.dia / 1000, fall = Math.max(GRADE * q.len, 0.02), a = q.a, b = q.b; let low = Infinity; for (const p of inn.get(a) || []) if (fin(p.ds) && p.ds < low) low = p.ds;
      if (!fin(q.us)) { let v = NaN; if (fin(a.il)) v = a.il; else { if (fin(a.g)) v = a.kind === 'HW' ? a.g : a.g - COVER - D; if (low < Infinity) v = fin(v) ? Math.min(v, low) : low; } if (fin(v)) { q.us = v; q.as.push('us'); } }
      if (!fin(q.ds)) { let v = NaN; if (fin(b.il) && (!fin(q.us) || b.il < q.us - 0.005)) v = b.il; else { if (fin(b.g)) v = b.kind === 'HW' ? b.g : b.g - COVER - D; if (fin(q.us)) v = fin(v) ? Math.min(v, q.us - fall) : q.us - fall; const nx = out.get(b); if (nx && fin(nx.us) && !nx.as.includes('us') && fin(v) && v < nx.us && (!fin(q.us) || nx.us < q.us - 0.005)) v = nx.us; } if (fin(v)) { q.ds = v; q.as.push('ds'); } }   // (and not below the recorded invert of the pipe that leaves that pit)
      if (!fin(q.us) && fin(q.ds)) { q.us = q.ds + fall; q.as.push('us'); }
      if (fin(q.us) && fin(q.ds) && q.us < q.ds + 0.005 && q.as.includes('us')) q.us = q.ds + fall;
      if (!fin(q.us) || !fin(q.ds)) { q.us = q.ds = null; if (!q.as.includes('us')) q.as.push('us'); }
      if (q.as.includes('us') || q.as.includes('ds')) cnt('levelsAssumed'); if (q.how !== 'levels') { cnt(q.how === 'drawn' ? 'dirDrawn' : q.how === 'ground' ? 'dirGround' : q.how === 'inlet' ? 'dirInlet' : 'dirNetwork'); if (q.how !== 'inlet') q.as.push('direction'); } }
    // 9. leave out what has nothing to do with the model: runs of pipe with no pit on its ground
    { const comp = new Map(); let c = 0; const find = n => { while (comp.get(n) !== n) n = comp.get(n); return n; }; for (const n of keep) comp.set(n, n); for (const q of pipes) { const ra = find(q.a), rb = find(q.b); if (ra !== rb) comp.set(ra, rb); }
      const good = new Set(); for (const n of keep) if (n.on) good.add(find(n)); const before = keep.length; keep = keep.filter(n => good.has(find(n))); const ks = new Set(keep); pipes = pipes.filter(q => ks.has(q.a) && ks.has(q.b)); cnt('offModel', before - keep.length); }
    // 10. named and handed over
    const num = {}, tag = { KIP: 'G', KIL: 'G', APG: 'G', FIP: 'F', MH: 'M', JP: 'M', HW: 'H', ND: 'N' }, pits = keep.map((n, i) => { const t = tag[n.kind] || 'P'; num[t] = (num[t] || 0) + 1; n.name = t + num[t]; n.pid = 'c' + i;
      const lv = out.get(n) || (inn.get(n) || [])[0], sl = n.on ? n.g : fin(n.sl) ? n.sl : lv && fin(lv.us) ? (out.get(n) ? lv.us : lv.ds) + lv.dia / 1000 + COVER : null;
      return { id: n.pid, name: n.name, x: n.x, y: n.y, type: n.kind, size: n.size || '', sl, as: n.as.join(','), what: (n.real ? (n.txt ? n.txt.toLowerCase() : 'pit') + (n.id ? ' · ' + n.id : '') + ' · ' + n.s : n.kind === 'HW' ? 'end of a line with no pit recorded' : n.end ? 'end of a pipe with no pit recorded: taken to discharge onto the surface above it' : 'joint with no pit recorded') }; });
    const outPipes = pipes.map((q, i) => ({ id: 'cq' + i, us: q.a.pid, ds: q.b.pid, dia: q.dia, w: q.w || 0, nb: q.nb, usIL: fin(q.us) ? +q.us.toFixed(3) : null, dsIL: fin(q.ds) ? +q.ds.toFixed(3) : null, mat: q.mat, name: q.id, xk: q.xk || 1, as: q.as.join(',') }));
    const N = info.n; info.pits = pits.length; info.pipes = outPipes.length; info.inlets = keep.filter(isInlet).length; info.manholes = keep.filter(n => n.kind === 'MH' || n.kind === 'JP').length; info.headwalls = keep.filter(n => n.kind === 'HW').length; info.joints = keep.filter(n => n.kind === 'ND').length; info.onModel = keep.filter(n => n.on).length;
    cnt('deadEnd', keep.filter(n => n.real && n.on && (n.kind === 'MH' || n.kind === 'JP') && !out.get(n) && (inn.get(n) || []).length).length);
    if (N.left) info.notes.push(N.left + ' pipe' + (N.left > 1 ? 's were' : ' was') + ' left out: a second pipe out of one pit that feeds another part of the network, or the pipe that closed a loop.');
    return { net: { pits, pipes: outPipes }, info };
  }

  return { getLandUse, getOsm, mvtRead, mvtGeom, luType, osmType, SVC, SW, SWB, parseAddress, findAddresses, suggestAddresses, getSubject, getLots, getContours, getDemSurveys, getDem, demCell, cropGrid, clipPaths, getEpochs, defaultEpoch, getAerial, aerialUrl, contourPicUrl, contourIndex, levelAt, contourGrid, inRing, ringArea, bboxOf, mgaWkid, getBuildings, getDrainage, buildDrainage, lgaAt, swSources, swKind, SW, setFetch(f) { _fetch = f; } };
}
if (typeof module === 'object' && module.exports) module.exports = GriddySite;
