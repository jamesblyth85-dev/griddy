/* Griddy app: the workspace round the view – storm events, running the simulation, panels, charts, import and export. */
(function () {
  'use strict';
  const Core = GriddyCoreFactory(), Maps = GriddyMaps(), Site = GriddySite(Core), VERSION = 'v1.0', ITER = /*__ITERN__*/1;
  const $ = id => document.getElementById(id);
  const el = (tag, a, kids) => { const e = document.createElement(tag); if (a) for (const k in a) { const v = a[k]; if (v == null || v === false) continue; if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v; else if (k === 'class') e.className = v; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v); } if (kids != null) for (const c of [].concat(kids)) if (c != null) e.append(c); return e; };
  const svg = (d, o) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + ((o && o.w) || 1.7) + '" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
  const fT = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0'); };
  const fN = (v, d) => v == null || !isFinite(v) ? '–' : (+v).toLocaleString('en-AU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fVol = v => fN(v, Math.abs(v) < 10 ? 1 : 0) + ' m³', fQ = q => q >= 1 ? fN(q, 2) + ' m³/s' : fN(q * 1000, q * 1000 < 10 ? 1 : 0) + ' L/s';
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, niceUp = (v, L) => { for (const x of L) if (x >= v * 0.999) return x; return L[L.length - 1]; };
  const phone = window.matchMedia('(max-width:760px)');
  const setStatus = (msg, cls) => { const s = $('status'); s.textContent = msg; s.className = cls || ''; };
  const busy = msg => { const b = $('busy'); b.hidden = !msg; if (msg) b.textContent = msg; };
  const tickUI = () => new Promise(r => setTimeout(r, 30));

  const View = GriddyView($('gl'), Core);
  if (!View) { $('hero').querySelector('.hLead').textContent = 'This browser cannot show the 3D view (WebGL 2 is not available). Griddy needs a current version of Chrome, Edge, Firefox or Safari.'; $('heroImport').disabled = $('heroDemo').disabled = true; return; }

  /* ================================================================ state */
  const S = {
    src: null, srcName: '', surfaces: [], sg: null, cell: 'auto', exAuto: true, ex: 1, epsg: null, zone: 56, datum: '20',
    net: null, netName: '', netPrep: null, netUse: true, netInfo: null, netBusy: false, netMsg: '',
    bld: null, bldOn: true, bldH: 3, bldBusy: false, bldMsg: '', walls: [],
    pads: [], padsOn: true, padBat: 2, padSeq: 1, dsurf: null,
    ifd: Core.BRIS_IFD, ifdName: '', arr: [], arrName: '', hub: null, hubSel: '', hubErr: null, loc: null, siteFrom: 'dem',
    events: [], cur: 0,
    site: null,
    model: { n: 0.04, fi: 50, ilP: 10, clP: 2.5, ilI: 1, bcOpen: true, bcSlope: 1, runOn: 20, blockage: 50, ku: 1.5, outlets: 'auto' },
    pane: 'surface', probes: [], playSecs: 28
  };
  const O = View.V.opt; O.lots = true;   // what the view shows
  const SM = { on: false, draw: false, pts: [], hover: null, showCont: true, pics: {}, asked: {}, load: {}, lots: [], rect: { l: 0, t: 0, w: 2, h: 2 }, cx: 0, cy: 0, mpp: 1 }, OV = { lines: [] };   // the full-screen map of a searched site, and its drawing; the boundary lines laid over the 3D view
  const RUN = { ev: null, state: 'idle', queue: [], eng: null };
  const DISP = { live: true, pos: 0, playing: false, dirty: true, h: null, s: null, t: 0, stats: null, net: null, zero: null };
  const cur = () => S.events[S.cur] || null;
  const HM = { on: false, q: 'depth', pal: 'spectrum', bands: { depth: Maps.QTY.depth.bands.slice(), vel: Maps.QTY.vel.bands.slice(), dv: Maps.QTY.dv.bands.slice() }, off: new Set(), custom: [], single: -1, shade: true, net: true, dirty: true, rects: [], data: null, np: 0, cmp: false, cq: 'level' };   // the heat map sheet
  let evSeq = 0;

  /* ================================================================ storm events */
  const PATTERNS = [['nested', 'Nested burst, peak in the middle'], ['front', 'Nested burst, peak early'], ['rear', 'Nested burst, peak late'], ['uniform', 'Uniform (constant intensity)']];
  function refreshStorm(e) {
    if (e.kind === 'file') { e.name = e.fileName; e.sub = Core.durLabel(Math.round(e.storm.durMin)) + ' · ' + fN(e.storm.total, 0) + ' mm'; return; }
    const A = S.ifd.aeps; if (!A.some(a => Math.abs(a - e.aep) < 0.01)) e.aep = A.reduce((b, a) => Math.abs(Math.log(a / e.aep)) < Math.abs(Math.log(b / e.aep)) ? a : b, A[0]);
    const arr = /^arr/.test(e.pattern) ? S.arr.find(p => p.id === e.arrId && p.dur === e.dur) : null; if (/^arr/.test(e.pattern) && !arr) e.pattern = 'nested';
    e.storm = Core.makeStorm(S.ifd, { aep: e.aep, dur: e.dur, pattern: arr ? 'arr' : e.pattern === 'uniform' ? 'uniform' : 'nested', peak: e.pattern === 'front' ? 0.25 : e.pattern === 'rear' ? 0.75 : 0.5, uplift: e.uplift, arr });
    e.name = Core.aepLabel(e.aep); e.sub = Core.durLabel(e.dur) + ' · ' + fN(e.storm.total, 0) + ' mm' + (e.uplift ? ' (+' + e.uplift + '%)' : '');
  }
  function addEvent(o) { const e = Object.assign({ id: ++evSeq, kind: 'ifd', aep: 1, dur: 30, pattern: 'nested', arrId: null, uplift: 0, res: null }, o); refreshStorm(e); S.events.push(e); return e; }
  function selectEvent(i) { if (i < 0 || i >= S.events.length) return; S.cur = i; DISP.playing = false; const r = cur().res; DISP.live = !!(r && r.status !== 'done'); DISP.pos = r && r.frames.length ? r.frames.length - 1 : 0; DISP.dirty = true; uiAll(); }
  function renderEvents() {
    const box = $('evBtns'); box.textContent = '';
    S.events.forEach((e, i) => box.append(el('button', { type: 'button', class: 'wsModeB' + (i === S.cur ? ' on' : '') + (e.res && e.res.status === 'done' ? ' done' : ''), title: e.name + ', ' + e.sub + (e.res && e.res.status === 'done' ? ' – simulated' : ''), role: 'tab', 'aria-selected': i === S.cur, onclick: () => selectEvent(i) },
      [el('span', { class: 'mN', text: e.res && e.res.status === 'done' && i !== S.cur ? '✓' : String(i + 1) }), el('span', { class: 'mT' }, [el('b', null, [e.name, el('span', { class: 'sh', text: ' · ' + e.sub.split(' · ')[0] })]), el('small', { text: e.sub })])])));
    const on = box.querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const rainAt = (e, t) => { const st = e && e.storm; if (!st) return 0; const k = Math.floor(t / 60 / st.stepMin); return k >= 0 && k < st.mm.length ? st.mm[k] / st.stepMin * 60 : 0; };

  /* ================================================================ the simulation engine: a Web Worker (or, where those are not allowed, the page itself in small slices) */
  function spawnEngine(onmsg) {
    try {
      const url = URL.createObjectURL(new Blob(['const Core=(' + GriddyCoreFactory.toString() + ')();Core.workerMain(self);'], { type: 'text/javascript' })), w = new Worker(url); let ok = false;
      const E = { shim: false, post: (m) => w.postMessage(m), kill: () => { w.terminate(); URL.revokeObjectURL(url); } };
      w.onmessage = e => { ok = true; onmsg(e.data, E); }; w.onerror = () => { if (!ok && RUN.eng === E) { w.terminate(); RUN.eng = shimEngine(onmsg); if (RUN.last) { RUN.eng.post(Object.assign({}, RUN.last, { budget: 20, gap: 1 })); RUN.eng.post({ type: 'run' }); } } };
      return E;
    } catch (e) { return shimEngine(onmsg); }
  }
  function shimEngine(onmsg) { const E = { shim: true }, scope = { postMessage: m => setTimeout(() => { if (!E.dead) onmsg(m, E); }, 0), onmessage: null }; Core.workerMain(scope); E.post = m => setTimeout(() => scope.onmessage({ data: m }), 0); E.kill = () => { E.dead = true; scope.onmessage({ data: { type: 'stop' } }); }; return E; }
  const niceStep = v => niceUp(v, [5, 10, 15, 20, 30, 60, 90, 120, 180, 300, 600, 900, 1800, 3600]);
  function startRun(e, fast, pre) {   // pre: the 'before' run of a before and after, on the existing ground without the earthworks
    if (!S.sg) return setStatus('Search for a site or import a surface first (or try the demonstration catchment).', 'warn'); if (!e || !e.storm) return;
    stopRun(true); const sg = S.sg, N = sg.W * sg.H, M = S.model, tEnd = (e.storm.durMin + M.runOn) * 60, maxF = clamp(Math.floor(72e6 / (6 * N)), 30, 240), outDt = niceStep(tEnd / maxF);
    let used = 0; for (const x of S.events) if (x !== e && x.res) used += x.res.frames.length * 6 * N; for (const x of S.events) { if (used < 330e6) break; if (x !== e && x.res && x.res.frames.length > 1) { used -= (x.res.frames.length - 1) * 6 * N; x.res.frames = x.res.frames.slice(-1); x.res.trimmed = true; } }
    e.res = { status: 'running', frames: [], live: null, tEnd, outDt, maxH: null, maxV: null, maxHz: null, peaks: null, stats: null, t: 0, hold: {}, wall: performance.now(), pre: !!pre };
    const sg0 = pre && sg.pad ? Object.assign({}, sg, { zb: sg.z0 }) : null, bed = sg0 ? preBed() : (sg.zs || sg.zb), netRun = !S.netUse ? null : sg0 && S.net ? Core.prepNet(S.net, sg0, { outlets: M.outlets }) : S.netPrep; RUN.bed = pre ? bed : null;
    const cfg = { W: sg.W, H: sg.H, dx: sg.dx, zb: bed, wx: sg.wx, wy: sg.wy, act: sg.act, n: M.n, fi: M.fi / 100, ilP: M.ilP, clP: M.clP, ilI: M.ilI, bcOpen: M.bcOpen, bcSlope: M.bcSlope / 100, storm: { stepMin: e.storm.stepMin, mm: e.storm.mm }, tEnd, net: netRun, blockage: M.blockage, ku: M.ku };
    RUN.ev = e; RUN.state = 'running'; RUN.eng = spawnEngine(onEngine); RUN.last = { type: 'init', cfg, outDt, budget: RUN.eng.shim ? 20 : 28, gap: RUN.eng.shim ? 1 : 0, rate: fast ? 0 : tEnd / S.playSecs };
    RUN.eng.post(RUN.last); RUN.eng.post({ type: 'run' });
    if (e === cur()) { DISP.live = true; DISP.playing = false; } setStatus((pre ? 'Before: simulating ' : RUN.impact ? 'After: simulating ' : 'Simulating ') + e.name + ', ' + e.sub + (pre ? ' on the existing ground, ' : RUN.impact ? ' with the earthworks, ' : ' on ') + fN(sg.nAct, 0) + ' cells of ' + sg.dx + ' m…'); uiAll();
  }
  function onEngine(m, E) {
    if (E !== RUN.eng) return; const e = RUN.ev; if (!e || !e.res) return; const r = e.res;
    if (m.type === 'frame') { const f = { t: m.t, h: m.h, u: m.u, v: m.v, stats: m.stats, net: m.net }; r.live = f; r.t = m.t; r.stats = m.stats; if (m.k >= 0) r.frames.push(f); if (m.maxH) { r.maxH = m.maxH; r.maxV = m.maxV; r.maxDV = m.maxDV; r.maxHz = m.maxHz; r.peaks = m.peaks; r.rng = null; } if (HM.on && e === cur() && m.k >= 0 && m.k % 12 === 0) HM.dirty = true; if (e === cur() && (DISP.live || O.max)) DISP.dirty = true; uiRun(); if (S.pane === 'results' && e === cur() && m.k >= 0 && performance.now() - lastRes > 1200 && $('wsPanelBd').scrollTop < 40) { lastRes = performance.now(); uiPane(); } }
    else if (m.type === 'done') { r.status = 'done'; r.live = null; r.wall = (performance.now() - r.wall) / 1000; RUN.eng.kill(); RUN.eng = null; RUN.ev = null; RUN.state = 'idle';
      if (r.pre) { e.base = { maxH: r.maxH, maxV: r.maxV, maxDV: r.maxDV, maxHz: r.maxHz, stats: r.stats, bed: RUN.bed, wall: r.wall }; e.res = null; RUN.impact = true; startRun(e, true, false); uiAll(); return; }   // the 'before' is kept, and the 'after' starts
      if (RUN.impact) { RUN.impact = false; const I = impactStats(e); if (e === cur()) { DISP.live = false; DISP.pos = r.frames.length - 1; DISP.dirty = true; } HM.cmp = true; HM.single = -1; HM.dirty = true;
        setStatus('Before and after are both done. ' + (I ? (I.maxUp >= 0.01 ? 'Off the earthworks the water level rises by up to ' + fN(I.maxUp, 2) + ' m (' + haNum(I.a10) + ' rises 10 mm or more)' : 'Off the earthworks the water level rises nowhere by 10 mm') + (I.maxDown <= -0.01 ? ' and falls by up to ' + fN(-I.maxDown, 2) + ' m' : '') + '. ' : '') + 'See the before and after maps, or save the report, under Earthworks.'); uiAll(); return; }
      const s = r.stats; setStatus(e.name + ', ' + e.sub + ': done in ' + fN(r.wall, 1) + ' s (' + fN(s.steps, 0) + ' steps). Peak depth ' + fN(peakOf(r.maxH), 2) + ' m; volume balance within ' + fN(Math.abs(s.err) / Math.max(1, s.rain) * 100, 3) + '%.');
      if (e === cur()) { DISP.live = false; DISP.pos = r.frames.length - 1; DISP.dirty = true; }
      const nx = RUN.queue.shift(); if (nx) startRun(nx, true); uiAll(); }
    else if (m.type === 'error') { setStatus('The simulation stopped: ' + m.msg, 'err'); stopRun(true); uiAll(); }
  }
  let lastRes = 0;
  const peakOf = a => { let m = 0; if (a) for (let k = 0; k < a.length; k++) if (a[k] > m) m = a[k]; return m; };
  function stopRun(drop) { if (RUN.eng) { RUN.eng.kill(); RUN.eng = null; } if (RUN.ev && RUN.ev.res && RUN.ev.res.status !== 'done' && drop) RUN.ev.res = null; RUN.ev = null; RUN.state = 'idle'; }
  function pauseRun() { if (RUN.state === 'running' && RUN.eng) { RUN.eng.post({ type: 'pause' }); RUN.state = 'paused'; RUN.ev.res.status = 'paused'; uiAll(); } }
  function resumeRun() { if (RUN.state === 'paused' && RUN.eng) { RUN.eng.post({ type: 'run' }); RUN.state = 'running'; RUN.ev.res.status = 'running'; if (RUN.ev === cur()) DISP.live = true; uiAll(); } }
  // (keepBase: only the earthworks changed, so a 'before' that was run still stands)
  function clearResults(why, keepBase) { RUN.queue = []; RUN.impact = false; stopRun(true); let had = false; for (const e of S.events) { if (e.res) had = true; e.res = null; if (!keepBase) e.base = null; } DISP.live = true; DISP.pos = 0; DISP.playing = false; DISP.dirty = true; if (had && why) setStatus(why + ': the results were cleared. Run the storm again.', 'warn'); }
  function runClick() { const e = cur(); if (!e) return; if (RUN.ev === e && RUN.state === 'running') return pauseRun(); if (RUN.ev === e && RUN.state === 'paused') return resumeRun(); RUN.queue = []; startRun(e, false); }
  function runAll() { if (!S.sg) return setStatus('Import a surface first.', 'warn'); const todo = S.events.filter(e => !(e.res && e.res.status === 'done') && e !== RUN.ev); if (!todo.length) return setStatus('Every storm event already has results.'); if (RUN.ev) RUN.queue = todo; else { RUN.queue = todo.slice(1); S.cur = S.events.indexOf(todo[0]); startRun(todo[0], true); } uiAll(); }

  /* ================================================================ what is on show: the frame for the current time, as depths and colours */
  function showFrame() {
    const e = cur(), sg = S.sg; if (!sg) return; const r = e && e.res, N = sg.W * sg.H;
    if (!DISP.h || DISP.h.length !== N) { DISP.h = new Float32Array(N); DISP.s = new Float32Array(N); DISP.zero = new Int16Array(N); }
    if (!r || (!r.live && !r.frames.length)) { View.clearWater(); View.setNetState(null); View.V.rainI = 0; DISP.t = 0; DISP.stats = null; DISP.net = null; return; }
    const h = DISP.h, s = DISP.s, zb = sg.zb, ly = O.layer; let D, fv;
    if (r.status !== 'done' && DISP.live && r.live) { fv = r.live; DISP.t = fv.t; const H = fv.h; for (let k = 0; k < N; k++) h[k] = H[k] * 0.001; }
    else { const n = r.frames.length, p = clamp(DISP.pos, 0, n - 1), i0 = Math.min(n - 1, Math.floor(p)), fa = r.frames[i0], fb = r.frames[Math.min(n - 1, i0 + 1)], t = p - i0, A = fa.h, B = fb.h; fv = t < 0.5 ? fa : fb; DISP.t = fa.t + (fb.t - fa.t) * t; for (let k = 0; k < N; k++) h[k] = (A[k] + (B[k] - A[k]) * t) * 0.001; }
    DISP.stats = fv.stats; DISP.net = fv.net;
    if (O.max && r.maxH) { const mh = r.maxH; if (ly === 'depth') for (let k = 0; k < N; k++) s[k] = mh[k]; else if (ly === 'vel') s.set(r.maxV); else if (ly === 'haz') for (let k = 0; k < N; k++) s[k] = r.maxHz[k]; else for (let k = 0; k < N; k++) s[k] = sg.act[k] ? zb[k] + mh[k] : 0; h.set(mh); D = { h, u: DISP.zero, v: DISP.zero }; }
    else { const U = fv.u, Vv = fv.v; if (ly === 'depth') s.set(h); else if (ly === 'wse') for (let k = 0; k < N; k++) s[k] = sg.act[k] ? zb[k] + h[k] : 0; else for (let k = 0; k < N; k++) s[k] = Math.hypot(U[k], Vv[k]) * 0.001; D = { h, u: U, v: Vv }; }
    O.range = rangeFor(r); View.setWater(h, s, D); View.setNetState(DISP.net); View.V.rainI = O.max ? 0 : rainAt(e, DISP.t);
  }
  const D_LIST = [0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10], V_LIST = [0.25, 0.5, 1, 1.5, 2, 3, 5, 10];
  function rangeFor(r) {
    const ly = O.layer, sg = S.sg; if (ly === 'wse') return [sg.zmin, sg.zmax]; if (ly === 'haz') return [0, 6]; const sel = $('rangeSel').value; if (sel !== 'auto' && +sel > 0) return [0, +sel];
    if (!r.rng) r.rng = {}; if (r.rng[ly]) return r.rng[ly]; const src = ly === 'depth' ? r.maxH : r.maxV; let top;
    if (src) { const v = []; for (let k = 0; k < src.length; k += 3) if (src[k] > (ly === 'depth' ? 0.02 : 0.05)) v.push(src[k]); v.sort((a, b) => a - b); top = v.length ? v[Math.floor(v.length * 0.985)] : 0.3; if (r.status === 'done') { const R = [0, niceUp(top, ly === 'depth' ? D_LIST : V_LIST)]; r.rng[ly] = R; return R; } }
    else top = ly === 'depth' ? (r.stats ? r.stats.hmax * 0.6 : 0.3) : 1;
    const nu = niceUp(top, ly === 'depth' ? D_LIST : V_LIST); r.hold[ly] = Math.max(r.hold[ly] || 0, nu); return [0, r.hold[ly]];
  }

  /* ================================================================ the surface, the grid and the network */
  function setSurface(g, name, keepNet) {
    if (!(g.n > 8)) throw new Error('that surface has no levels'); if (!g.fromSite) S.site = null; S.src = g; S.srcName = name; S.epsg = g.epsg || null; S.cell = 'auto'; S.exAuto = true; S.probes = []; S.loc = null;
    if (!keepNet && S.net && (S.netInfo || !netFits(S.net, g))) { S.net = null; S.netName = ''; S.netInfo = null; }
    if (!keepNet) { S.bld = null; S.bldMsg = ''; S.netMsg = ''; S.walls = []; S.pads = []; S.dsurf = null; bldSeq++; netSeq++; S.bldBusy = S.netBusy = false; wallCancel(true); }
    rebuildGrid(); $('hero').hidden = true; setStatus(name + ': ' + fN(g.W, 0) + ' × ' + fN(g.H, 0) + ' levels at ' + +g.cx.toFixed(3) + ' m, ' + fN(g.zmin, 2) + ' to ' + fN(g.zmax, 2) + ' m. Simulation grid ' + S.sg.dx + ' m (' + fN(S.sg.nAct, 0) + ' cells).');
  }
  const netFits = (net, g) => net.pits.some(p => p.x >= g.x0 - g.cx && p.x <= g.x0 + g.W * g.cx && p.y >= g.y0 - g.cy && p.y <= g.y0 + g.H * g.cy);
  // the cell size Griddy picks: the finest that keeps a storm to a watchable run time (smaller cells also need shorter time steps)
  function autoDx(g) { const k = phone.matches ? 0.5 : 1, wid = g.W * g.cx, hei = g.H * g.cy, src = Math.min(g.cx, g.cy); for (const c of [0.25, 0.5, 1, 2, 3, 4, 5, 10, 20, 25, 50, 100]) { if (c < src * 0.999) continue; if ((wid / c) * (hei / c) <= Math.min(120000, 30000 * c) * k) return c; } return Core.niceCell(Math.sqrt(wid * hei / (120000 * k))); }
  function rebuildGrid() {
    clearResults('The grid changed'); const g = S.src; if (!g) return; let dx = S.cell === 'auto' ? autoDx(g) : +S.cell;
    while ((g.W * g.cx / dx) * (g.H * g.cy / dx) > 450000) dx = Core.niceCell(dx * 1.5);
    S.sg = Core.makeSimGrid(g, dx); const sg = S.sg, rel = Math.max(0.1, sg.zmax - sg.zmin), ext = Math.max(sg.W, sg.H) * sg.dx, ratio = rel / ext;
    if (S.exAuto) S.ex = ratio > 0.12 ? 1 : ratio > 0.06 ? 1.5 : ratio > 0.03 ? 2 : ratio > 0.012 ? 3 : 5;
    O.cint = niceUp(rel / 22, [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50]); if (S.cintSet) O.cint = S.cintSet;
    if (O.terrain === 'aerial') O.terrain = 'clay'; View.setGrid(sg, S.ex); dressGrid(); prepNetwork(); buildOverlay(); DISP.dirty = true; uiAll(); if (g.fromSite) loadAerial(true);
  }
  function prepNetwork() { S.netPrep = S.net && S.sg ? Core.prepNet(S.net, S.sg, { outlets: S.model.outlets }) : null; View.setNet(S.netPrep); labelsDirty = true; }
  function setNetwork(net, name, info) {
    if (!net || !net.pits.length) throw new Error('no pits found in that file'); S.net = net; S.netName = name; S.netInfo = info || null; S.netMsg = ''; netSeq++; S.netBusy = false; clearResults('The network changed'); dressGrid(); prepNetwork();
    const on = S.netPrep ? S.netPrep.pits.filter(p => p.cell >= 0).length : 0; setStatus(name + ': ' + net.pits.length + ' pits and ' + net.pipes.length + ' pipes' + (S.sg ? (on ? ', ' + on + ' on the surface.' : '. None of the pits is on the surface: check that both use the same coordinates.') : '. Import a surface to use it.'), S.sg && !on ? 'warn' : ''); uiAll();
  }
  /* ================================================================ what stands on the ground (buildings, walls) and what the council has under it */
  // the MGA zone of the surface, for the open data services: a searched site knows it, and an imported surface may say it in its file
  const surfWkid = () => S.site && S.src && S.src.fromSite ? S.site.subj.wkid : (S.epsg >= 7846 && S.epsg <= 7859) || (S.epsg >= 28346 && S.epsg <= 28359) ? S.epsg : 0;
  const surfBox = () => { const sg = S.sg; let i0 = sg.W, i1 = -1, j0 = sg.H, j1 = -1; for (let j = 0; j < sg.H; j++) for (let i = 0; i < sg.W; i++) if (sg.act[j * sg.W + i]) { if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; } return [sg.x0 + (i0 - 0.5) * sg.dx, sg.y0 + (j0 - 0.5) * sg.dx, sg.x0 + (i1 + 0.5) * sg.dx, sg.y0 + (j1 + 0.5) * sg.dx]; };
  const cellOf = (x, y) => { const sg = S.sg, i = Math.floor((x - (sg.x0 - sg.dx / 2)) / sg.dx), j = Math.floor((y - (sg.y0 - sg.dx / 2)) / sg.dx); return i >= 0 && j >= 0 && i < sg.W && j < sg.H && sg.act[j * sg.W + i] ? j * sg.W + i : -1; };
  const groundXY = (x, y) => { const k = cellOf(x, y); return k < 0 ? NaN : S.sg.zb[k]; };
  const wallLen = w => { let L = 0; for (let i = 1; i < w.pts.length; i++) L += Math.hypot(w.pts[i][0] - w.pts[i - 1][0], w.pts[i][1] - w.pts[i - 1][1]); return L; };
  // the grid as the solver sees it: every cell under a building lifted by the building height (not where a pit sits), and the faces the walls cross shut.
  // The ground itself (sg.zb) is left alone, so levels, pits and the look of the ground do not change.
  function dressGrid() {
    const sg = S.sg; if (!sg) return; sg.zs = null; sg.bld = null; sg.nBld = 0; sg.nBldCells = 0; if (!sg.z0) sg.z0 = new Float32Array(sg.zb);   // z0: the existing ground, kept as it came
    // the earthworks first: a design surface and the pads become the ground itself (sg.zb), so levels, pits, contours and the look of the model all follow
    let ew = null; if (S.padsOn && (S.dsurf || S.pads.length)) { let z = sg.z0, mask = null, cut = 0, fill = 0, per = [];
      if (S.dsurf) { const r = Core.applySurface(sg, z, S.dsurf.g); z = r.z; mask = r.mask; cut += r.cut; fill += r.fill; S.dsurf.n = r.n; S.dsurf.cut = r.cut; S.dsurf.fill = r.fill; }
      if (S.pads.length) { const r = Core.applyPads(sg, z, S.pads); z = r.z; cut += r.cut; fill += r.fill; per = r.per; if (mask) for (let k = 0; k < mask.length; k++) { if (r.mask[k]) mask[k] = r.mask[k]; } else mask = r.mask; }
      ew = { z, mask, cut, fill, per }; }
    if (ew || sg.pad) { sg.zb.set(ew ? ew.z : sg.z0); sg.pad = ew ? ew.mask : null; sg.ew = ew ? { cut: ew.cut, fill: ew.fill, per: ew.per } : null; sg._shade = null; sg._pre = null; let lo = Infinity, hi = -Infinity; for (let k = 0; k < sg.zb.length; k++) if (sg.act[k]) { const v = sg.zb[k]; if (v < lo) lo = v; if (v > hi) hi = v; } sg.zmin = lo; sg.zmax = hi; View.setGrid(sg, S.ex, true); }
    OV.pads = S.padsOn ? S.pads.map(p => { const P = [], step = Math.max(sg.dx, 1), n = p.pts.length; for (let i = 0; i < n; i++) { const a = p.pts[i], b = p.pts[(i + 1) % n], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); for (let j = 0; j < k; j++) P.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k, j === 0 ? i + 1 : 0]); } return P; }) : [];
    if (S.bld && S.bldOn && S.bld.list.length && S.bldH > 0) { const r = Core.raiseBuildings(sg, S.bld.list, S.bldH, pitCells()); if (r.n) { sg.zs = r.zs; sg.bld = r.mask; sg.nBld = r.nb; sg.nBldCells = r.n; } }
    const wf = Core.wallFaces(sg, S.walls); sg.wx = wf.wx; sg.wy = wf.wy; solids(); HM.dirty = true;
  }
  function solids() {   // the buildings and walls as blocks in the 3D view
    const sg = S.sg; if (!sg) return; const B = [], Wl = [], step = Math.max(sg.dx, 1);
    if (S.bld && S.bldOn && sg.bld) for (const b of S.bld.list.slice(0, 12000)) { let sum = 0, n = 0, lo = Infinity; for (const p of b.ring.concat([b.c])) { const z = groundXY(p[0], p[1]); if (z === z) { sum += z; n++; if (z < lo) lo = z; } } if (n) B.push({ ring: b.ring, z0: lo - 0.4, z1: sum / n + S.bldH }); }
    for (const w of S.walls) { const P = []; let zl = NaN;
      for (let i = 0; i + 1 < w.pts.length; i++) { const a = w.pts[i], b = w.pts[i + 1], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); for (let j = i ? 1 : 0; j <= k; j++) { const x = a[0] + (b[0] - a[0]) * j / k, y = a[1] + (b[1] - a[1]) * j / k; let z = groundXY(x, y); if (z !== z) z = zl; P.push([x, y, z]); if (z === z) zl = z; } }
      let zn = NaN; for (let i = P.length - 1; i >= 0; i--) { if (P[i][2] === P[i][2]) zn = P[i][2]; else P[i][2] = zn; } if (P.length > 1 && P.every(q => q[2] === q[2])) Wl.push({ pts: P }); }
    View.setSolids({ blds: B, walls: Wl, wallH: 1.8 });
  }
  let bldSeq = 0, netSeq = 0;
  // the State's building outlines over the model (the layer Groundwork draws)
  async function fetchBuildings(quiet) {
    const wk = surfWkid(), src = S.src; if (!S.sg) return null; if (!wk) { S.bldMsg = 'Building outlines need a surface in MGA coordinates: a searched site, or a file that says its zone.'; if (!quiet) setStatus(S.bldMsg, 'warn'); return null; }
    const seq = ++bldSeq; S.bldBusy = true; S.bldMsg = ''; if (S.pane === 'surface') uiPane();
    try { const all = await Site.getBuildings(surfBox(), wk); if (seq !== bldSeq || S.src !== src) return null;
      const list = all.filter(b => cellOf(b.c[0], b.c[1]) >= 0 || b.ring.filter(p => cellOf(p[0], p[1]) >= 0).length * 2 >= b.ring.length);
      S.bld = { list, by: 'Queensland Government building outlines (from LiDAR)' }; clearResults('The buildings changed'); dressGrid(); if (!list.length) S.bldMsg = 'The State has no building outlines over this area.';
      if (!quiet) setStatus(list.length ? bldLine() + '.' : S.bldMsg, list.length ? '' : 'warn'); return S.bld;
    } catch (e) { if (seq !== bldSeq) return null; S.bldMsg = 'The building outlines could not be fetched (' + String(e && e.message || e) + ').'; if (!quiet) setStatus(S.bldMsg, 'warn'); return null; }
    finally { if (seq === bldSeq) { S.bldBusy = false; uiAll(); } }
  }
  const bldLine = () => { const sg = S.sg; return fN(sg.nBld, 0) + ' building' + (sg.nBld === 1 ? '' : 's') + ' stand' + (sg.nBld === 1 ? 's' : '') + ' on the model as ' + (sg.nBld === 1 ? 'a block' : 'blocks') + ' ' + S.bldH + ' m high (' + haNum(sg.nBldCells * sg.dx * sg.dx) + ' the flow has to go round)'; };
  // the council's pits and pipes over the model, joined into a network (see Site.buildDrainage)
  async function fetchCouncil(quiet) {
    const wk = surfWkid(), src = S.src; if (!S.sg) return null; if (!wk) { S.netMsg = 'Council pits and pipes need a surface in MGA coordinates: a searched site, or a file that says its zone.'; if (!quiet) setStatus(S.netMsg, 'warn'); return null; }
    const seq = ++netSeq; let lga = S.site && src.fromSite ? (S.site.subj.lga || '') : ''; S.netBusy = true; S.netMsg = ''; if (S.pane === 'network') uiPane();
    const fail = (msg) => { S.netMsg = msg; if (!quiet) setStatus(msg, 'warn'); return null; };
    try { const box = surfBox(); if (!lga) { try { lga = await Site.lgaAt((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, wk); } catch (e) { lga = ''; } if (S.site && src.fromSite && lga) S.site.subj.lga = lga; }
      const raw = await Site.getDrainage(box, wk, lga); if (seq !== netSeq || S.src !== src) return null;
      if (!raw.tried.length) return fail('No council that publishes its stormwater network as open data covers this site' + (lga ? ' (' + lga + ')' : '') + '. Import a network instead.');
      if (!raw.lines.length && !raw.points.length) return fail(raw.failed.length ? raw.failed.map(f => f.by).join(', ') + ' did not answer (' + String(raw.failed[0].why).replace(/\.$/, '') + '). Try again in a minute.' : raw.tried.length > 3 ? 'None of the councils that publish their stormwater network has any pits or pipes mapped in this area.' : raw.tried.join(' and ') + (raw.tried.length > 1 ? ' have' : ' has') + ' no pits or pipes mapped in this area.');
      const r = Site.buildDrainage(raw, { ground: groundXY, box }); if (!r.info.inlets && raw.failed.length) return fail(raw.failed[0].by + ' has pipes here, but its inlet pits could not be read (' + String(raw.failed[0].why).replace(/\.$/, '').slice(0, 90) + '), so nothing would take the water in: no network was built.');
      if (!r.net.pits.length || !r.info.onModel) return fail(raw.by.join(' and ') + ' ha' + (raw.by.length > 1 ? 've' : 's') + ' pits and pipes near here, but none of them is on the model.');
      r.info.failed = raw.failed; r.info.cut = raw.cut; setNetwork(Core.normNet(r.net), r.info.by.join(' and ') + ' open data', r.info);
      if (!quiet) setStatus(netLine() + '. What the council does not record was filled in: see Network.'); return r.info;
    } catch (e) { if (seq !== netSeq) return null; return fail('The council pits and pipes could not be built (' + String(e && e.message || e) + ').'); }
    finally { if (seq === netSeq) { S.netBusy = false; uiAll(); } }
  }
  const netLine = () => { const I = S.netInfo; return 'A network of ' + fN(I.pits, 0) + ' pits (' + fN(I.inlets, 0) + ' inlets) and ' + fN(I.pipes, 0) + ' pipes was built from ' + I.by.join(' and ') + ' open data'; };
  // a searched site gets its buildings and the council's network without being asked (a network that was imported is left as it is)
  async function autoSite(lead) {
    const src = S.src; busy('Fetching the buildings and the council\'s pits and pipes…'); const [b, n] = await Promise.all([fetchBuildings(true), S.net ? null : fetchCouncil(true)]); if (S.src !== src) return; busy('');
    const bits = []; if (b && S.sg.nBld) bits.push(bldLine()); else if (S.bldMsg) bits.push(S.bldMsg.replace(/\.$/, '')); if (n) bits.push(netLine() + ' (what is not recorded was filled in: see Network)'); else if (S.netMsg) bits.push(S.netMsg.replace(/\.$/, ''));
    setStatus((lead ? lead + ' ' : '') + bits.join('. ') + '. Press Run.'); uiAll();
  }
  /* ---------- the pit or pipe under the pointer: what it is, what was assumed about it, and what it is carrying */
  const NET_AS = { type: 'kind of pit', lintel: 'lintel length', grate: 'grate size', outlet: 'that it is an outlet', inlet: 'that it is a culvert mouth', size: 'size', us: 'upstream invert', ds: 'downstream invert', direction: 'flow direction', twin: 'carries a second pipe beside it' };
  const asWords = a => a ? a.split(',').map(k => NET_AS[k] || k).join(', ') : '', pipeSize = q => (q.nb > 1 ? q.nb + ' × ' : '') + (q.w ? q.w + ' × ' + q.dia : q.dia) + ' mm' + (q.mat ? ' ' + q.mat : '') + (q.xk > 1 ? ' (with a second pipe beside it)' : '');
  const pitDoes = p => p.cell < 0 ? 'off the surface: takes nothing in' : p.inlet ? (p.type === 'HW' ? 'takes water in as a culvert mouth' : 'takes water in') : p.terminal ? (p.toSurface ? 'outlet: puts the water back on the surface' : 'what reaches it leaves the model') : 'sealed';
  // rows of [label, value] for a pit or a pipe (hit: { pit } or { pipe }); the first row is the heading
  function netRows(hit) {
    const np = S.netPrep, e = cur(), r = e && e.res, on = S.netUse && r, now = on && DISP.net, pk = on && r.peaks, R = [];
    if (hit.pit) { const p = hit.pit, T = Core.PIT_TYPES[p.type] || {}, z = p.zs === p.zs ? p.zs : p.sl;
      R.push([p.name, (p.type === 'ND' ? 'Joint' : T.name || p.type) + (p.size ? ', ' + p.size : '')]); if (z != null && z === z) R.push(['Surface level', z.toFixed(2) + ' m']); if (p.il === p.il && (p.out >= 0 || p.inn.length)) R.push(['Invert', p.il.toFixed(2) + ' m' + (z === z && z != null ? '  (' + (z - p.il).toFixed(2) + ' m deep)' : '')]);
      R.push(['In the model', pitDoes(p)]); if (p.out >= 0) R.push(['Pipe out', 'to ' + np.pits[np.pipes[p.out].ds].name + ', ' + pipeSize(np.pipes[p.out])]); if (p.inn.length) R.push(['Pipes in', p.inn.map(k => np.pits[np.pipes[k].us].name).join(', ')]);
      if (p.what) R.push(['Recorded as', p.what]); if (p.as) R.push(['Assumed', asWords(p.as)]);
      if (now && (p.inlet || p.inn.length)) R.push(['Now', (p.inlet ? 'taking ' + fQ(now.pitCap[p.i]) : 'passing ' + fQ(p.out >= 0 ? now.pipeQ[np.pipes[p.out].k] : 0)) + (now.pitSur[p.i] > 0.0005 ? ', ' + fQ(now.pitSur[p.i]) + ' coming back up' : '')]);
      if (pk) { if (p.inlet) R.push(['Over the storm', 'peak ' + fQ(pk.pkCap[p.i]) + ' in, ' + fVol(pk.vCap[p.i]) + ' in all']); if (pk.pkSur[p.i] > 0.0005) R.push(['Surcharge', 'peak ' + fQ(pk.pkSur[p.i]) + ', ' + fVol(pk.vSur[p.i]) + ' in all']); }
      if (!S.netUse) R.push(['', 'The network is switched out of the simulation']); }
    else { const q = hit.pipe, a = np.pits[q.us], b = np.pits[q.ds];
      R.push([a.name + ' → ' + b.name, pipeSize(q)]); R.push(['Length', q.L.toFixed(1) + ' m']); R.push(['Inverts', q.usIL.toFixed(2) + ' m down to ' + q.dsIL.toFixed(2) + ' m']); R.push(['Grade', (q.S * 100).toFixed(2) + '%' + (q.S > 0 ? '  (1 in ' + Math.round(1 / q.S) + ')' : '')]);
      R.push(['Full bore', fQ(q.Qfull) + (q.Vfull > 0 ? ' at ' + q.Vfull.toFixed(1) + ' m/s' : '')]); if (q.name) R.push(['Asset', q.name]); if (q.as) R.push(['Assumed', asWords(q.as)]);
      if (now) R.push(['Now', fQ(now.pipeQ[q.k]) + (now.pipeCap[q.k] > 0 ? ' of the ' + fQ(now.pipeCap[q.k]) + ' it can take under the head it has' : '')]);
      if (pk) R.push(['Peak flow', fQ(pk.pkPipe[q.k]) + (q.Qfull > 0 ? '  (' + Math.round(pk.pkPipe[q.k] / q.Qfull * 100) + '% of full bore)' : '')]);
      if (!S.netUse) R.push(['', 'The network is switched out of the simulation']); }
    if (!phone.matches) R.push(['', 'Right-click for the long section of this line']);
    return R;
  }
  // the pit (within 13 px) or, failing one, the pipe (within 7 px) drawn under a point of the 3D or plan view
  function netAt(x, y) {
    const np = S.netPrep; if (!np || !O.net || HM.on || WD.on) return null; const b = $('gl').getBoundingClientRect(), px = x - b.left, py = y - b.top, scr = (X, Y, z) => { const q = View.worldXY(X, Y); return View.projectRaw(q[0], q[1], View.wz(z)); }; let best = null, bd = 13;
    for (const p of np.pits) { const z = p.zs === p.zs ? p.zs : p.sl; if (z == null || z !== z) continue; const c = scr(p.x, p.y, z); if (!c) continue; const d = Math.hypot(c[0] - px, c[1] - py) + (p.type === 'ND' ? 5 : 0); if (d < bd) { bd = d; best = { pit: p }; } }
    if (best) return best; bd = 7;
    for (const q of np.pipes) { const a = np.pits[q.us], c = np.pits[q.ds], s0 = scr(a.x, a.y, q.usIL + q.D / 2), s1 = scr(c.x, c.y, q.dsIL + q.D / 2); if (!s0 || !s1) continue; const vx = s1[0] - s0[0], vy = s1[1] - s0[1], L2 = vx * vx + vy * vy || 1, t = clamp(((px - s0[0]) * vx + (py - s0[1]) * vy) / L2, 0, 1), d = Math.hypot(px - s0[0] - t * vx, py - s0[1] - t * vy); if (d < bd) { bd = d; best = { pipe: q }; } }
    return best;
  }
  function netTip(x, y) {
    const tip = $('netTip'), hit = x == null ? null : netAt(x, y); if (!hit) { if (!tip.hidden) tip.hidden = true; return false; }
    const R = netRows(hit); tip.textContent = ''; tip.append(el('div', { class: 'ntH' }, [el('b', { text: R[0][0] }), el('span', { text: R[0][1] })]), el('table', null, R.slice(1).map(r => el('tr', null, r[0] ? [el('td', { text: r[0] }), el('td', { text: r[1] })] : [el('td', { colspan: 2, class: 'ntN', text: r[1] })])))); tip.hidden = false;
    const w = $('gl').getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight; let lx = x - w.left + 16, ly = y - w.top + 18; if (lx + tw > w.width - 6) lx = x - w.left - tw - 14; if (ly + th > w.height - 6) ly = y - w.top - th - 14; tip.style.left = clamp(lx, 4, Math.max(4, w.width - tw - 4)) + 'px'; tip.style.top = clamp(ly, 4, Math.max(4, w.height - th - 4)) + 'px'; return true;
  }
  /* ---------- earthworks: pads drawn as in Sandpit (an outline, a level at each corner, a batter out to the ground) or brought in, and the storm run before and after them */
  const pitCells = () => { const skip = new Set(); if (S.net) for (const p of S.net.pits) { const k = cellOf(p.x, p.y); if (k >= 0) skip.add(k); } return skip; };
  // the bed of the 'before' run: the existing ground, with the buildings on it
  function preBed() { const sg = S.sg, s0 = Object.assign({}, sg, { zb: sg.z0 }); if (S.bld && S.bldOn && S.bld.list.length && S.bldH > 0) { const r = Core.raiseBuildings(s0, S.bld.list, S.bldH, pitCells()); if (r.n) return r.zs; } return sg.z0; }
  function earthChanged(why) { clearResults(why || 'The earthworks changed', true); dressGrid(); prepNetwork(); buildOverlay(); DISP.dirty = true; HM.dirty = true; uiAll(); }
  function addPad(pts, o) { const sg = S.sg, P = pts.map(q => [+q[0], +q[1]]); let cx = 0, cy = 0; for (const q of P) { cx += q[0]; cy += q[1]; } cx /= P.length; cy /= P.length; const k = cellOf(cx, cy); let z0 = k >= 0 ? sg.z0[k] : NaN;
    if (!(z0 === z0)) { const zs = P.map(q => cellOf(q[0], q[1])).filter(c => c >= 0).map(c => sg.z0[c]); z0 = zs.length ? zs.reduce((a, v) => a + v, 0) / zs.length : (sg.zmin + sg.zmax) / 2; }
    const pad = { id: S.padSeq++, name: (o && o.name) || 'Pad ' + (S.pads.length + 1), pts: P, z: o && o.z ? o.z.slice() : P.map(() => Math.round(z0 * 100) / 100), bat: (o && o.bat) || S.padBat }; S.pads.push(pad); return pad; }
  function padDrawn(pts) { const pad = addPad(pts); S.padsOn = true; S.pane = 'earth'; earthChanged('A pad was added'); const e = S.sg.ew && S.sg.ew.per[S.pads.length - 1]; setStatus(pad.name + ': ' + haNum(Core.polyArea(pad.pts)) + ', flat at ' + pad.z[0].toFixed(2) + ' m (the existing level in its middle), batters 1 in ' + pad.bat + (e ? '; ' + fN(e.cut, 0) + ' m³ of cut and ' + fN(e.fill, 0) + ' m³ of fill' : '') + '. Set its level under Earthworks.'); if (!phone.matches) document.body.classList.remove('wsNoPanel'); uiAll(); }
  function setDesign(g, name) { const sg = S.sg; if (!sg) throw new Error('search for a site or import the existing surface first'); let n = 0; for (let j = 0; j < sg.H && n < 4; j += Math.max(1, Math.floor(sg.H / 60))) for (let i = 0; i < sg.W; i += Math.max(1, Math.floor(sg.W / 60))) { if (!sg.act[j * sg.W + i]) continue; const v = Core.gridAt(g, sg.x0 + i * sg.dx, sg.y0 + j * sg.dx); if (v === v) n++; }
    if (!n) throw new Error('that design surface does not lie over the model: check that both use the same coordinates'); S.dsurf = { g, name }; S.padsOn = true; S.pane = 'earth'; earthChanged('A design surface was added'); setStatus(name + ' is laid over the ground as the design surface: ' + haNum(S.dsurf.n * sg.dx * sg.dx) + ', ' + fN(S.dsurf.cut, 0) + ' m³ of cut and ' + fN(S.dsurf.fill, 0) + ' m³ of fill.'); }
  function setPadsFrom(p, name) {   // a Sandpit or Groundwork project: its earthworks pads, or failing them its design surface
    if (!S.sg) throw new Error('search for a site or import the existing surface first'); const on = p.pads.filter(q => q.pts.some(c => cellOf(c[0], c[1]) >= 0));
    if (on.length) { on.forEach((q, i) => addPad(q.pts, { z: q.z, bat: q.bat, name: q.name || 'Pad ' + (S.pads.length + 1) })); S.padsOn = true; S.pane = 'earth'; earthChanged('Pads were added'); const E = S.sg.ew; return setStatus(name + ': ' + on.length + ' earthworks pad' + (on.length > 1 ? 's' : '') + (p.pads.length > on.length ? ' (' + (p.pads.length - on.length) + ' more ' + (p.pads.length - on.length > 1 ? 'lie' : 'lies') + ' off the model)' : '') + ', ' + fN(E.cut, 0) + ' m³ of cut and ' + fN(E.fill, 0) + ' m³ of fill. Retaining walls and feature lines do not come with the pads: for those, export the design surface from Sandpit and import that.'); }
    const d = p.surfaces.find(g => /^Design surface/.test(g.name)); if (d) return setDesign(d, name + ' – ' + d.name); throw new Error(p.pads.length ? 'the pads in that project lie off the model: check that both use the same coordinates' : 'no earthworks pads or design surface were found in that project');
  }
  function runImpact() { const e = cur(), sg = S.sg; if (!sg || !e) return; if (!sg.pad) return setStatus('Draw or import a pad first: with no earthworks there is no before and after.', 'warn'); RUN.queue = []; e.base = null; e.res = null; startRun(e, true, true); uiAll(); }
  const impactReady = e => !!(e && e.base && e.res && e.res.status === 'done' && e.res.maxH && S.sg && S.sg.pad && e.base.maxH.length === S.sg.W * S.sg.H);
  // the four things compared, each as the value before, the value after and the change, cell by cell (maxima over the storm)
  function impactFields(e, q) {
    const sg = S.sg, N = sg.W * sg.H, B = e.base, R = e.res, b0 = B.bed, b1 = sg.zs || sg.zb, pad = sg.pad, MD = Maps.MIN_D, pre = new Float32Array(N), post = new Float32Array(N), diff = new Float32Array(N), m0 = new Uint8Array(N), m1 = new Uint8Array(N); let lo = Infinity, hi = -Infinity, up = 0, dn = 0;
    for (let k = 0; k < N; k++) { if (!sg.act[k]) continue; const h0 = B.maxH[k], h1 = R.maxH[k], w0 = h0 >= MD, w1 = h1 >= MD; let a, b, d;
      if (q === 'level') { a = b0[k] + h0; b = b1[k] + h1; if (w0) { m0[k] = 1; if (a < lo) lo = a; if (a > hi) hi = a; } if (w1) { m1[k] = 1; if (b < lo) lo = b; if (b > hi) hi = b; } d = w0 || w1 ? b - a : 0; }
      else if (q === 'depth') { a = h0; b = h1; d = w0 || w1 ? b - a : 0; }
      else { const A0 = q === 'vel' ? B.maxV : B.maxDV, A1 = q === 'vel' ? R.maxV : R.maxDV; a = w0 && A0 ? A0[k] : 0; b = w1 && A1 ? A1[k] : 0; d = b - a; }
      if (pad && pad[k] && !w1) d = 0;   // (on the earthworks themselves, where no water stands afterwards, there is nothing to compare)
      pre[k] = a; post[k] = b; diff[k] = d; if (!(pad && pad[k])) { if (d > up) up = d; if (d < dn) dn = d; } }   // (the range of the change is quoted off the earthworks)
    return { pre, post, diff, m0, m1, lo, hi, up, dn };
  }
  // what the earthworks do to the flood, in a few numbers: the change in water level off the earthworks, and the ground that gets wet or dry
  function impactStats(e) {
    if (!impactReady(e)) return null; const sg = S.sg, F = impactFields(e, 'level'), A = sg.dx * sg.dx, MD = Maps.MIN_D, pad = sg.pad; let maxUp = 0, maxDown = 0, at = -1, a10 = 0, a50 = 0, a100 = 0, d10 = 0, wetNew = 0, wetGone = 0, w0 = 0, w1 = 0;
    for (let k = 0; k < F.diff.length; k++) { if (!sg.act[k]) continue; const b = e.base.maxH[k] >= MD, a = e.res.maxH[k] >= MD; if (b) w0 += A; if (a) w1 += A; if (pad[k]) continue; const d = F.diff[k]; if (d > maxUp) { maxUp = d; at = k; } if (d < maxDown) maxDown = d; if (d >= 0.01) a10 += A; if (d >= 0.05) a50 += A; if (d >= 0.1) a100 += A; if (d <= -0.01) d10 += A; if (a && !b) wetNew += A; if (b && !a) wetGone += A; }
    return { maxUp, maxDown, at: at >= 0 ? [sg.x0 + (at % sg.W) * sg.dx, sg.y0 + Math.floor(at / sg.W) * sg.dx] : null, a10, a50, a100, d10, wetNew, wetGone, w0, w1, pk0: peakOf(e.base.maxH), pk1: peakOf(e.res.maxH) };
  }
  /* ---------- the long section of a line of pipes: the ground, the pits, the pipes, the water in them and a hydraulic grade line, moving with the storm.
   * The solver carries flows, not a grade line, so the HGL drawn is worked back up the line from those flows: from the outlet (or the water standing over it), each pipe at
   * normal depth while it runs part full, at its friction slope once it runs full or is drowned from below, plus the pit loss, and no higher than the water on the surface at a pit. */
  const LS = { on: false, pipes: [], ph: 0, hot: -1 };
  function reachOf(q) { const np = S.netPrep, seen = new Set([q.k]), up = []; let a = np.pits[q.us];
    for (;;) { let best = null; for (const k of a.inn) { const p = np.pipes[k]; if (!seen.has(k) && (!best || p.Ar > best.Ar)) best = p; } if (!best) break; seen.add(best.k); up.unshift(best); a = np.pits[best.us]; }
    const dn = []; let b = np.pits[q.ds]; while (b.out >= 0 && !seen.has(b.out)) { const p = np.pipes[b.out]; seen.add(p.k); dn.push(p); b = np.pits[p.ds]; } return up.concat([q], dn); }
  const partFull = r => { const T = [[0, 0], [0.021, 0.1], [0.088, 0.2], [0.196, 0.3], [0.337, 0.4], [0.5, 0.5], [0.672, 0.6], [0.837, 0.7], [0.977, 0.8], [1, 1]]; if (!(r > 0)) return 0; if (r >= 1) return 1; for (let i = 1; i < T.length; i++) if (r <= T[i][0]) return T[i - 1][1] + (T[i][1] - T[i - 1][1]) * (r - T[i - 1][0]) / (T[i][0] - T[i - 1][0]); return 1; };   // depth over diameter of a round pipe carrying r of its full-bore flow
  // Qof(pipe): its flow; dOf(pit): the depth of water on the surface at it. Returns for each pipe { y (depth of flow), hu, hd (grade line at its ends), full } and for each pit of the line its level hp
  function hglOf(pipes, Qof, dOf) {
    const np = S.netPrep, out = pipes.map(() => null), hp = new Array(pipes.length + 1).fill(null); let hg = null;
    for (let i = pipes.length - 1; i >= 0; i--) { const q = pipes[i], a = np.pits[q.us], b = np.pits[q.ds], Q = Math.max(0, Qof(q) || 0), y = Q > 1e-5 ? q.D * partFull(q.Qfull > 0 ? Q / q.Qfull : 1) : 0, top = p => p.cell >= 0 ? p.zs + Math.max(0, dOf(p) || 0) : Infinity;
      let tw = q.dsIL + y; if (hg != null) tw = Math.max(tw, hg); else { if (b.toSurface && b.cell >= 0 && dOf(b) > 0.005) tw = Math.max(tw, top(b)); hp[i + 1] = Q > 1e-5 || tw > q.dsIL + 1e-4 ? tw : null; }
      const full = Q > 1e-5 && (y >= q.D - 1e-6 || tw >= q.dsIL + q.D - 1e-6), hu = full ? Math.max(tw + Math.pow(Q / q.K, 2) * q.L, q.usIL + y) : Math.max(q.usIL + y, Q > 1e-5 ? tw : q.usIL);
      const V = q.Ar > 0 ? Q / q.Ar : 0; let h = hu + (full ? S.model.ku * V * V / (2 * 9.81) : 0); if (h > top(a)) h = top(a); out[i] = { Q, y, hu: Math.min(hu, h), hd: tw, full }; hp[i] = Q > 1e-5 ? h : null; hg = Q > 1e-5 ? h : null; }
    return { pipes: out, pits: hp };
  }
  function openLong(q) { if (!q || !S.netPrep) return; LS.pipes = reachOf(q); LS.on = true; LS.sel = q.k; LS.ph = 0; const np = S.netPrep, P = LS.pipes, L = P.reduce((a, p) => a + p.L, 0); $('lsBox').hidden = false; $('lsTitle').textContent = 'Long section: ' + np.pits[P[0].us].name + ' to ' + np.pits[P[P.length - 1].ds].name + '  ·  ' + P.length + ' pipe' + (P.length > 1 ? 's' : '') + ', ' + fN(L, 0) + ' m'; netTip(); lsDraw(0); }
  function closeLong() { LS.on = false; $('lsBox').hidden = true; }
  function lsDraw(dt) {
    const np = S.netPrep, cv = $('lsCv'); if (!LS.on || !np || !LS.pipes.every(p => np.pipes[p.k] === p)) return closeLong(); const P = LS.pipes, box = cv.parentNode, w = Math.max(280, box.clientWidth), h = Math.max(200, box.clientHeight), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.fillStyle = '#1b1b1b'; g.fillRect(0, 0, w, h); g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
    const e = cur(), r = e && e.res, on = S.netUse && r && DISP.net && !(r.pre), pk = S.netUse && r && r.peaks, sg = S.sg, pitD = p => p.cell >= 0 && DISP.h ? DISP.h[p.cell] : 0, now = on ? hglOf(P, q => DISP.net.pipeQ[q.k], pitD) : null, env = pk ? hglOf(P, q => pk.pkPipe[q.k], p => p.cell >= 0 && r.maxH ? r.maxH[p.cell] : 0) : null;
    // chainage and levels
    const ch = [0]; for (const q of P) ch.push(ch[ch.length - 1] + q.L); const Lt = ch[ch.length - 1], pits = [np.pits[P[0].us]].concat(P.map(q => np.pits[q.ds])), gl2 = p => p.zs === p.zs ? p.zs : p.sl; let zlo = Infinity, zhi = -Infinity;
    const grd = []; P.forEach((q, i) => { const a = np.pits[q.us], b = np.pits[q.ds], n = Math.max(1, Math.ceil(q.L / Math.max(sg.dx, 1))); for (let j = i ? 1 : 0; j <= n; j++) { const f = j / n, z = groundXY(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f); grd.push([ch[i] + q.L * f, z === z ? z : null]); } });
    for (const q of P) { zlo = Math.min(zlo, q.dsIL, q.usIL); zhi = Math.max(zhi, q.usIL + q.D); } for (const p of pits) { const z = gl2(p); if (z != null && z === z) zhi = Math.max(zhi, z); } for (const q of grd) if (q[1] != null) { zhi = Math.max(zhi, q[1]); } for (const H of [now, env]) if (H) for (const v of H.pits) if (v != null) zhi = Math.max(zhi, v);
    const pad = Math.max(0.4, (zhi - zlo) * 0.12); zlo -= pad; zhi += pad * 1.6; const mL = 52, mR = 16, mT = 30, mB = 46, X = c => mL + c / Lt * (w - mL - mR), Y = z => mT + (zhi - z) / (zhi - zlo) * (h - mT - mB);
    // grid and axes
    g.font = '11px Helvetica,Arial,sans-serif'; g.fillStyle = '#9a9a9a'; g.strokeStyle = '#333'; g.lineWidth = 1; const zs = niceUp((zhi - zlo) / 6, [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20]); g.textAlign = 'right'; for (let z = Math.ceil(zlo / zs) * zs; z <= zhi; z += zs) { g.beginPath(); g.moveTo(mL, Y(z)); g.lineTo(w - mR, Y(z)); g.stroke(); g.fillText(z.toFixed(zs < 1 ? 2 : 1), mL - 6, Y(z) + 3.5); }
    g.textAlign = 'center'; const cs = niceUp(Lt / 8, [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]); for (let c = 0; c <= Lt + 1e-6; c += cs) g.fillText(c + (c === 0 ? ' m' : ''), X(c), h - 8);
    // the ground
    g.beginPath(); let pen = false; for (const q of grd) { if (q[1] == null) { pen = false; continue; } if (pen) g.lineTo(X(q[0]), Y(q[1])); else g.moveTo(X(q[0]), Y(q[1])); pen = true; } g.strokeStyle = '#b08a5a'; g.lineWidth = 2; g.stroke();
    // pipes, with the water in them and streaks that move with it
    LS.ph += Math.min(0.1, dt || 0); LS.rects = [];
    P.forEach((q, i) => { const x0 = X(ch[i]), x1 = X(ch[i + 1]), H = now && now.pipes[i], sel = q.k === LS.sel; g.beginPath(); g.moveTo(x0, Y(q.usIL + q.D)); g.lineTo(x1, Y(q.dsIL + q.D)); g.lineTo(x1, Y(q.dsIL)); g.lineTo(x0, Y(q.usIL)); g.closePath(); g.fillStyle = '#3a3d42'; g.fill();
      if (H && H.Q > 1e-5) { const yu = Math.min(q.D, Math.max(H.y, H.hu - q.usIL)), yd = Math.min(q.D, Math.max(H.y, H.hd - q.dsIL)); g.beginPath(); g.moveTo(x0, Y(q.usIL + yu)); g.lineTo(x1, Y(q.dsIL + yd)); g.lineTo(x1, Y(q.dsIL)); g.lineTo(x0, Y(q.usIL)); g.closePath(); g.fillStyle = H.full ? '#2f7fd6' : '#3d97f0'; g.fill();
        const V = q.Ar > 0 ? H.Q / q.Ar : 0, gapM = Math.max(6, Lt / 45), off = (LS.ph * Math.max(0.4, Math.min(6, V)) * Math.max(4, Lt / 60)) % gapM; g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, h); g.clip(); g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 1.6; g.lineCap = 'round';
        for (let c = off - gapM; c < q.L; c += gapM) { const f0 = Math.max(0, c) / q.L, f1 = Math.min(q.L, c + gapM * 0.4) / q.L; if (f1 <= f0) continue; const ym = f => Y(q.usIL + (q.dsIL - q.usIL) * f + (yu + (yd - yu) * f) * 0.5); g.beginPath(); g.moveTo(x0 + (x1 - x0) * f0, ym(f0)); g.lineTo(x0 + (x1 - x0) * f1, ym(f1)); g.stroke(); } g.restore(); }
      g.beginPath(); g.moveTo(x0, Y(q.usIL + q.D)); g.lineTo(x1, Y(q.dsIL + q.D)); g.moveTo(x0, Y(q.usIL)); g.lineTo(x1, Y(q.dsIL)); g.strokeStyle = sel ? '#ffb066' : '#c9ccd1'; g.lineWidth = sel ? 2 : 1.3; g.stroke();
      const lab = pipeSize(q).replace(/ \(with.*$/, '') + '  ' + (q.S * 100).toFixed(1) + '%', room = x1 - x0 - 8; g.font = '11px Helvetica,Arial,sans-serif'; g.textAlign = 'center'; if (g.measureText(lab).width < room) { g.fillStyle = '#d8d8d8'; g.fillText(lab, (x0 + x1) / 2, Y(Math.min(q.usIL, q.dsIL)) + 14); }
      if (H && H.Q > 1e-5) { const t = fQ(H.Q) + (q.Qfull > 0 ? ' (' + Math.round(H.Q / q.Qfull * 100) + '%)' : ''); if (g.measureText(t).width < room) { g.fillStyle = '#7fc0ff'; g.fillText(t, (x0 + x1) / 2, Y(Math.min(q.usIL, q.dsIL)) + 27); } }
      LS.rects.push([x0, x1, q]); });
    // pits
    pits.forEach((p, i) => { const x = X(ch[i]), z = gl2(p), pw = Math.max(5, Math.min(14, p.plan[0] / Lt * (w - mL - mR))), il = Math.min(i < P.length ? P[i].usIL : Infinity, i > 0 ? P[i - 1].dsIL : Infinity); if (z == null || z !== z) return; if (p.type !== 'ND') { g.fillStyle = '#26282c'; g.strokeStyle = '#c9ccd1'; g.lineWidth = 1.2; g.fillRect(x - pw / 2, Y(z), pw, Y(il) - Y(z)); g.strokeRect(x - pw / 2, Y(z), pw, Y(il) - Y(z)); const hv = now && now.pits[i]; if (hv != null && hv > il) { g.fillStyle = '#3d97f0'; g.fillRect(x - pw / 2 + 1, Y(Math.min(hv, z)), pw - 2, Y(il) - Y(Math.min(hv, z))); } }
      g.font = '700 11px Helvetica,Arial,sans-serif'; g.textAlign = i === 0 ? 'left' : i === pits.length - 1 ? 'right' : 'center'; g.fillStyle = on && DISP.net.pitSur[p.i] > 0.001 ? '#ff7a5c' : '#f2f2f2'; g.fillText(p.name, x, Y(z) - 6); });
    // grade lines: at the peak flows (dashed), and now
    const line = (H, col, dash, lw) => { if (!H) return; g.beginPath(); let pen2 = false; const to = (x, z) => { if (z == null) { pen2 = false; return; } if (pen2) g.lineTo(x, Y(z)); else g.moveTo(x, Y(z)); pen2 = true; }; for (let i = 0; i < P.length; i++) { const R = H.pipes[i]; if (!R || !(R.Q > 1e-5)) { pen2 = false; continue; } to(X(ch[i]), H.pits[i]); to(X(ch[i]), R.hu); to(X(ch[i + 1]), R.hd); if (i === P.length - 1) to(X(ch[i + 1]), H.pits[i + 1]); } g.setLineDash(dash); g.strokeStyle = col; g.lineWidth = lw; g.stroke(); g.setLineDash([]); };
    line(env, '#ffd24a', [6, 4], 1.4); line(now, '#59b5ff', [], 2.2);
    // the key
    g.font = '11.5px Helvetica,Arial,sans-serif'; g.textAlign = 'left'; let kx = mL; const key = (col, dash, t) => { g.setLineDash(dash); g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(kx, 14); g.lineTo(kx + 22, 14); g.stroke(); g.setLineDash([]); g.fillStyle = '#ddd'; g.fillText(t, kx + 27, 18); kx += 36 + g.measureText(t).width; };
    key('#b08a5a', [], 'ground'); if (now) key('#59b5ff', [], 'HGL at ' + fT(DISP.t)); if (env) key('#ffd24a', [6, 4], 'HGL at each pipe\'s peak flow'); if (!now && !env) { g.fillStyle = '#bbb'; g.fillText(S.netUse ? 'Run the storm to see the water and the grade line.' : 'The network is switched out of the simulation.', kx + 6, 18); }
    $('lsNote').textContent = now || env ? 'The grade line is worked back from the flows the model carries (normal depth part full, friction slope when full, the pit loss at each pit): a guide, not a pressure-flow analysis. Click a pipe for its details.' : 'Levels in metres, chainage along the pipes.';
  }
  function lsClick(ev) { const b = $('lsCv').getBoundingClientRect(), x = ev.clientX - b.left, R = (LS.rects || []).find(r => x >= r[0] && x <= r[1]); if (!R) return; LS.sel = R[2].k; const rows = netRows({ pipe: R[2] }); setStatus(rows[0][0] + ': ' + rows[0][1] + ' · ' + rows.slice(1).filter(r => /Length|Inverts|Grade|Full bore|Now|Peak flow/.test(r[0])).map(r => r[0] + ' ' + r[1]).join(' · ')); }
  /* ---------- walls: a line no water crosses, drawn on the model */
  const WD = { on: false, kind: 'wall', pts: [], hover: null };
  function wallUi() { const bar = $('wallBar'); bar.hidden = !WD.on; if (WD.on) { const n = WD.pts.length, L = n > 1 ? wallLen(WD) : 0, pad = WD.kind === 'pad'; $('wallN').textContent = pad ? (n ? 'Pad: ' + n + ' corner' + (n > 1 ? 's' : '') + (n > 2 ? ', ' + haNum(Core.polyArea(WD.pts)) : '') : 'Pad: click each corner') : n ? 'Wall: ' + n + ' point' + (n > 1 ? 's, ' + fN(L, 1) + ' m' : '') : 'Wall: click along its line'; $('wallUndo').disabled = !n; $('wallDone').disabled = n < (pad ? 3 : 2); } $('gl').classList.toggle('draw', WD.on); labelsDirty = true; }
  function padStart() { wallStart('pad'); }
  function wallStart(kind) { if (!S.sg) return; if (HM.on) hmSet(false); WD.on = true; WD.kind = kind === 'pad' ? 'pad' : 'wall'; WD.pts = []; WD.hover = null; if (phone.matches) document.body.classList.remove('drawer'); wallUi(); setStatus(WD.kind === 'pad' ? (phone.matches ? 'Tap each corner of the pad, then Finish.' : 'Click each corner of the pad. Double-click or Enter finishes it, Backspace takes the last corner back, Esc cancels.') : phone.matches ? 'Tap along the line of the wall, then Finish.' : 'Click along the line of the wall. Double-click or Enter finishes it, Backspace takes the last point back, Esc cancels.'); }
  function wallClick(x, y) { const q = View.pickXY(x, y); if (!q) return; const m = View.sceneToMap(q[0], q[1]), l = WD.pts[WD.pts.length - 1]; if (l && Math.hypot(m[0] - l[0], m[1] - l[1]) < Math.max(0.3, S.sg.dx * 0.3)) return; WD.pts.push(m); wallUi(); }
  function wallCancel(quiet) { if (!WD.on) return; WD.on = false; WD.pts = []; WD.hover = null; wallUi(); if (!quiet) setStatus(WD.kind === 'pad' ? 'No pad was added.' : 'No wall was added.'); }
  function wallFinish() { if (!WD.on) return; const pad = WD.kind === 'pad'; if (WD.pts.length < (pad ? 3 : 2)) return wallCancel(); const w = { pts: WD.pts.slice() }; WD.on = false; WD.pts = []; WD.hover = null; wallUi(); if (pad) padDrawn(w.pts); else addWall(w); }
  function addWall(w) { S.walls.push(w); const n0 = S.sg.wx.length + S.sg.wy.length; clearResults('A wall was added'); dressGrid(); const n = S.sg.wx.length + S.sg.wy.length - n0; setStatus('Wall ' + S.walls.length + ': ' + fN(wallLen(w), 1) + ' m long. No water crosses it' + (n > 0 ? '' : ' (it is too short to come between two cells at this cell size)') + '.', n > 0 ? '' : 'warn'); uiAll(); }
  function removeWall(i) { if (i == null) S.walls = []; else S.walls.splice(i, 1); clearResults('A wall was removed'); dressGrid(); uiAll(); }
  function setIfd(ifd, name, fromHub) { if (ifd !== Core.BRIS_IFD) ifd = Object.assign({}, ifd, { builtIn: false }); if (!fromHub) { S.hub = null; S.hubSel = ''; } S.hubErr = null; S.ifd = ifd; S.ifdName = name; for (const e of S.events) if (e.kind === 'ifd') { refreshStorm(e); } clearResults('The rainfall changed'); setStatus(name + ': IFD table with ' + ifd.durs.length + ' durations and ' + ifd.aeps.length + ' AEPs' + (ifd.lat ? ' at ' + ifd.lat + ', ' + ifd.lon : '') + '. The storm events now use it.'); uiAll(); }
  /* ================================================================ IFD for a location: the ARR Data Hub */
  const BNE_LL = [-27.4698, 153.0251], llOk = (la, lo) => la <= -9 && la >= -44.5 && lo >= 110 && lo <= 155, fLL = v => (+v).toFixed(4);
  const ifdLabel = () => S.ifd.builtIn ? 'Brisbane CBD – BoM 2016 IFD (built in)' : S.ifdName;
  // where the surface is, in degrees, when it is in MGA coordinates: the point the Data Hub is asked about
  function siteLL() {
    const sg = S.sg; if (!sg) return null; const x = sg.x0 + (sg.W - 1) * sg.dx / 2, y = sg.y0 + (sg.H - 1) * sg.dx / 2; if (!(x > 100000 && x < 900000 && y > 6000000 && y < 9000000)) return null;
    const zone = S.epsg >= 28348 && S.epsg <= 28358 ? S.epsg - 28300 : S.epsg >= 7846 && S.epsg <= 7859 ? S.epsg - 7800 : +S.zone, ll = Core.tmInv(x, y, zone); return llOk(ll[0], ll[1]) ? ll : null;
  }
  function locNow() {   // the place: typed in, else the middle of the surface, else where the table in use is from, else Brisbane CBD
    if (S.loc) return { lat: S.loc.lat, lon: S.loc.lon, from: 'typed' }; const ll = siteLL(); if (ll) return { lat: +ll[0].toFixed(5), lon: +ll[1].toFixed(5), from: 'surface' };
    if (!S.ifd.builtIn && S.ifd.lat != null && S.ifd.lon != null && llOk(S.ifd.lat, S.ifd.lon)) return { lat: S.ifd.lat, lon: S.ifd.lon, from: 'ifd' }; return { lat: BNE_LL[0], lon: BNE_LL[1], from: 'bne' };
  }
  function hubUse(name, quiet) {   // one of the Data Hub's tables becomes the IFD table the storms are built from
    const H = S.hub; if (!H) return; const t = H.tables.find(x => x.name === name) || H.tables[0]; S.hubSel = t.name; setIfd(Core.arrIfdTable(t, H.lat, H.lon), 'ARR Data Hub – ' + t.name, true);
    if (!quiet) setStatus('Using ' + t.name + ' from the ARR Data Hub (1 hour, 1% AEP: ' + fN(Core.arrIfdAt(t, 60, 1), 1) + ' mm). The storm events now use it.');
  }
  function setHub(T, name, lat, lon, url) {
    S.hub = { tables: T, name, url: url || '', lat: T[0].lat != null ? T[0].lat : lat, lon: T[0].lon != null ? T[0].lon : lon }; S.pane = 'rain'; hubUse(T[0].name, true); const t = T[0], H = S.hub;
    setStatus(name + ': ' + T.length + ' IFD table' + (T.length > 1 ? 's' : '') + (H.lat != null ? ' at ' + fLL(H.lat) + ', ' + fLL(H.lon) : '') + '. Using ' + t.name + ' (1 hour, 1% AEP: ' + fN(Core.arrIfdAt(t, 60, 1), 1) + ' mm)' + (T.length > 1 ? '; the others are in the list under Rainfall.' : '.') + ' Check which table the council or the job asks for.');
  }
  async function hubFetch() {
    const L = locNow(); if (!llOk(L.lat, L.lon)) { setStatus('Type the latitude (-9 to -44, south is negative) and the longitude (110 to 155) of the place in decimal degrees.', 'warn'); return; }
    const url = Core.arrIfdUrl(L.lat, L.lon); let txt = null; try { txt = sessionStorage.getItem('griddy.arrifd:' + url); } catch (e) { /* no storage here */ }
    S.hubErr = null;
    if (!txt) {
      busy('Asking the ARR Data Hub for the IFD tables at ' + fLL(L.lat) + ', ' + fLL(L.lon) + '…'); await tickUI();
      try { const ac = new AbortController(), to = setTimeout(() => ac.abort(), 45000); let r; try { r = await fetch(url, { signal: ac.signal }); } finally { clearTimeout(to); } if (!r.ok) throw new Error('it answered ' + r.status); txt = await r.text(); }
      catch (e) { busy(''); S.hubErr = { url, lat: L.lat, lon: L.lon, why: e && e.name === 'AbortError' ? 'no answer in 45 seconds' : navigator.onLine === false ? 'there is no internet connection' : (e && /^it answered/.test(e.message) ? e.message : 'the browser could not get an answer from it') };
        setStatus('The ARR Data Hub could not be reached from this page (' + S.hubErr.why + '). Open its results in a new tab instead, save them and import the file: see under Rainfall.', 'warn'); S.pane = 'rain'; uiAll(); return; }
      busy('');
    }
    const T = Core.arrIfdTables(txt);
    if (!T.length) { S.hubErr = { url, lat: L.lat, lon: L.lon, why: 'it answered, but with no IFD table for that place' }; setStatus('The ARR Data Hub answered, but there was no IFD table in what it sent for ' + fLL(L.lat) + ', ' + fLL(L.lon) + '. Check the place is on land in Australia.', 'warn'); S.pane = 'rain'; uiAll(); return; }
    try { sessionStorage.setItem('griddy.arrifd:' + url, txt); } catch (e) { /* no storage here */ }
    setHub(T, 'ARR Data Hub', L.lat, L.lon, url);
  }
  function loadDemo() { const d = Core.demoSite(); S.surfaces = []; S.net = null; setSurface(d.grid, 'Demonstration catchment'); setNetwork(d.net, 'Demonstration network'); selectEvent(Math.min(1, S.events.length - 1)); setStatus('Demonstration catchment loaded: press Run to start the storm.'); }

  /* ================================================================ import */
  let importHint = null;
  function pickFiles(hint, accept) { importHint = hint; const f = $('fileIn'); f.value = ''; f.accept = accept || ''; f.click(); }
  async function handleFiles(list, hint) { for (const f of list) { busy('Reading ' + f.name + '…'); await tickUI(); try { await importFile(f, hint); } catch (e) { setStatus(f.name + ': ' + (e && e.message || e), 'err'); } } busy(''); }
  async function importFile(f, hint) {
    const name = f.name, ext = (name.split('.').pop() || '').toLowerCase();
    if (hint === 'pad') {   // for the earthworks: a project's pads, or a design surface in any form a surface is read in
      if (ext === 'tif' || ext === 'tiff') return setDesign(await Core.surfGeoTiff(new Uint8Array(await f.arrayBuffer())), name); const t = await f.text(), hd = t.slice(0, 6000);
      if (hd.trim()[0] === '{') { let obj; try { obj = JSON.parse(t); } catch (e) { throw new Error('not a readable project file'); } return setPadsFrom(Core.parseProject(obj), name); }
      if (ext === 'asc' || /^\s*ncols\s/i.test(hd)) return setDesign(Core.surfAsciiGrid(t), name); if (ext === 'dxf') return setDesign(Core.surfDxfFaces(t), name); if (ext === 'xml' || /<LandXML/i.test(hd)) return setDesign(Core.surfLandXml(t), name); return setDesign(Core.surfXYZ(t), name); }
    if (ext === 'tif' || ext === 'tiff') return setSurface(await Core.surfGeoTiff(new Uint8Array(await f.arrayBuffer())), name);
    if (/^(png|jpg|jpeg|pdf|dwg|nwd|zip|xlsx|docx)$/.test(ext)) throw new Error('that kind of file cannot be read here. Surfaces: GeoTIFF, .asc, .xyz, LandXML, DXF 3D faces. Networks: Sandpit or Groundwork project, LandXML. Rainfall: CSV.');
    const txt = await f.text(), head = txt.slice(0, 6000), h0 = head.trim();
    if (ext === 'asc' || /^\s*ncols\s/i.test(head)) return setSurface(Core.surfAsciiGrid(txt), name);
    if (ext === 'dxf') return setSurface(Core.surfDxfFaces(txt), name);
    if (ext === 'xml' || /<LandXML/i.test(head)) { let did = false; if (/<Surface\b/.test(txt) && hint !== 'net') { setSurface(Core.surfLandXml(txt), name, true); did = true; } if (/<PipeNetwork/.test(txt)) { setNetwork(Core.parseLandXmlPipes(txt), name); did = true; } if (!did) throw new Error('no surface or pipe network was found in that LandXML'); return; }
    if (h0[0] === '{') { let obj; try { obj = JSON.parse(txt); } catch (e) { throw new Error('not a readable project file'); } const T = hint !== 'surface' && hint !== 'net' && obj && obj.layers ? Core.arrIfdTables(obj) : []; if (T.length) return setHub(T, name);
      if (obj && obj.layers && obj.datahub_version) throw new Error('that ARR Data Hub file has no IFD tables in it: tick “Default IFD Depths” on the Data Hub'); return setProject(Core.parseProject(obj), name, hint); }
    if (hint !== 'surface' && hint !== 'net') { const T = Core.arrIfdTables(txt); if (T.length) return setHub(T, name); }
    if (/EventID\s*,\s*Duration\s*,\s*TimeStep/i.test(head)) { const P = Core.parseArrPatterns(txt); if (!P.length) throw new Error('no temporal patterns were found'); S.arr = P; S.arrName = name; setStatus(name + ': ' + P.length + ' ARR temporal patterns (' + (P[0].region || 'region not named') + '). Pick one under Pattern for a storm event.'); S.pane = 'rain'; return uiAll(); }
    if (hint !== 'surface' && /\d\s*%|AEP|\bEY\b/i.test(head)) { const r = Core.ifdParse(txt); if (!r.err) return setIfd(r, name); if (hint === 'ifd') throw new Error(r.err); }
    const rows = h0.split(/\r?\n/).filter(l => /^\s*[-+]?\d/.test(l)).slice(0, 5), nc = rows.length ? Math.min(...rows.map(l => l.trim().split(/[\s,;]+/).length)) : 0;
    if (nc >= 3 && hint !== 'rain') return setSurface(Core.surfXYZ(txt), name);
    const hy = Core.parseHyetograph(txt); if (hy.err) throw new Error(nc ? hy.err : 'the file was not recognised as a surface, a network or rainfall');
    const e = addEvent({ kind: 'file', fileName: name.replace(/\.[^.]+$/, ''), storm: { stepMin: hy.stepMin, mm: hy.mm, total: hy.total, durMin: hy.stepMin * hy.mm.length, peakI: Math.max(...hy.mm) / hy.stepMin * 60 } });
    S.cur = S.events.indexOf(e); S.pane = 'rain'; setStatus(name + ': a storm of ' + fN(hy.total, 1) + ' mm over ' + Core.durLabel(Math.round(e.storm.durMin)) + ' in ' + hy.stepMin + ' min steps (read as ' + hy.kind + '). Added as a storm event.'); DISP.dirty = true; uiAll();
  }
  function setProject(p, name, hint) {
    const what = []; S.surfaces = p.surfaces; if (p.epsg) S.zone = p.epsg >= 7846 && p.epsg <= 7859 ? p.epsg - 7800 : S.zone;
    if (p.surfaces.length && hint !== 'net') { const g = p.surfaces[0]; if (!g.epsg && p.epsg) g.epsg = p.epsg; setSurface(g, name + ' – ' + g.name, true); what.push(p.surfaces.length > 1 ? p.surfaces.length + ' surfaces (using ' + g.name + ')' : 'the surface'); }
    if (p.net) { setNetwork(p.net, name); what.push(p.net.pits.length + ' pits and ' + p.net.pipes.length + ' pipes'); }
    if (p.ifd && hint !== 'net') { setIfd(p.ifd, (p.ifd.hub && p.ifd.hub.table ? 'ARR Data Hub – ' + p.ifd.hub.table + ', from ' : '') + name + (p.address ? ' (' + p.address + ')' : '')); what.push('the site IFD table'); }
    if (!what.length) throw new Error('no surface, pit and pipe network or IFD table was found in that project' + (p.app ? ' (' + p.app + ')' : ''));
    const none = S.netPrep && !S.netPrep.pits.some(q => q.cell >= 0); setStatus(name + (p.app ? ' (' + p.app + ')' : '') + ': read ' + what.join(', ') + '.' + (none ? ' None of the pits is on the surface: check that both use the same coordinates.' : '') + (!S.sg ? ' Import a surface as well: this project does not hold one.' : ''), none || !S.sg ? 'warn' : ''); uiAll();
  }
  async function loadAerial(quiet) {
    const sg = S.sg; if (!sg) return; const site = S.src && S.src.fromSite ? S.site : null, wk = site ? site.subj.wkid : S.epsg && ((S.epsg >= 28348 && S.epsg <= 28358) || (S.epsg >= 7846 && S.epsg <= 7859)) ? S.epsg : (S.datum === '94' ? 28300 : 7800) + (+S.zone);
    const x0 = sg.x0 - sg.dx / 2, y0 = sg.y0 - sg.dx / 2, x1 = x0 + sg.W * sg.dx, y1 = y0 + sg.H * sg.dx;
    if (!(x0 > 100000 && x1 < 900000 && y0 > 6000000 && y1 < 9000000)) { if (!quiet) setStatus('The surface is not in MGA coordinates, so the Queensland aerial cannot be laid on it.', 'warn'); return; }
    if (!quiet) busy('Fetching the Queensland aerial…');
    try { const bmp = await Site.getAerial([x0, y0, x1, y1], wk, site && site.epoch, 2048); if (S.sg !== sg) return; View.setAerial(bmp); O.terrain = 'aerial'; if (site) site.aerialOk = true;
      if (!quiet) setStatus('Aerial imagery © State of Queensland (Department of Resources), CC BY. Laid on the surface as EPSG:' + wk + '.'); }
    catch (e) { if (site) site.aerialOk = false; if (!quiet) setStatus('The aerial could not be fetched (' + (e && e.message || e) + '). It needs an internet connection and a surface in Queensland MGA coordinates.', 'warn'); }
    if (!quiet) busy(''); View.V.dirty = true; if (S.pane === 'surface') uiPane();
  }

  /* ================================================================ search for a site: a full-screen map to move about on; the area to simulate is drawn on it, trimmed out, and shown in 3D */
  const haNum = a => a >= 10000 ? fN(a / 1e4, 2) + ' ha' : fN(a, 0) + ' m²';
  const siteMsg = (t, cls) => { const m = $('hSearchMsg'); if (m) { m.textContent = t; m.className = cls || ''; } };
  const SEARCH_HINT = 'Opens a full-screen map of the place, with the aerial photo, the contours and the lot boundaries. Move about on it, then draw the area to simulate.';
  // where the ground of a searched site comes from: the State's LiDAR ground model (the levels themselves, 1 m apart), or a surface built from its contours as Groundwork fetches them
  const groundName = site => site.ground === 'dem' ? (site.dem.lidar ? site.dem.cell + ' m LiDAR ground model' : site.dem.known ? '30 m SRTM ground model' : site.dem.cell + ' m ground model') : site.cont.interval + ' m contours';
  async function loadSite(rec) { siteMsg('Finding the lot for ' + rec.address + '…'); const subj = await Site.getSubject(rec); smOpen(rec, subj); }

  /* ---------- the map: pictures of the view from the State's services (the aerial, and its drawing of the contours), with the lot boundaries over them */
  const smRect = () => { const r = $('smCv').getBoundingClientRect(); return { l: r.left, t: r.top, w: Math.max(2, r.width), h: Math.max(2, r.height) }; };
  const smW2S = (E, N) => { const r = SM.rect; return [(E - SM.cx) / SM.mpp + r.w / 2, r.h / 2 - (N - SM.cy) / SM.mpp]; }, smS2W = (x, y) => { const r = SM.rect; return [SM.cx + (x - r.w / 2) * SM.mpp, SM.cy - (y - r.h / 2) * SM.mpp]; };
  const smViewBox = k => { const r = SM.rect, hw = r.w / 2 * SM.mpp * (1 + (k || 0)), hh = r.h / 2 * SM.mpp * (1 + (k || 0)); return [SM.cx - hw, SM.cy - hh, SM.cx + hw, SM.cy + hh]; };
  const smBusy = t => { const b = $('smBusy'); b.hidden = !t; if (t) b.textContent = t; };
  const smSay = (t, cls) => { const h = $('smHint'); h.textContent = t; h.className = cls || ''; };
  function smHint() {
    const n = SM.pts.length; if (!SM.draw) return smSay('Drag to move the map, scroll or pinch to zoom. When the catchment is in view, draw the area to simulate.');
    smSay(!n ? 'Click round the edge of the area to simulate. Dragging still moves the map.' : n < 3 ? n + ' point' + (n > 1 ? 's' : '') + ' so far: it takes at least three.' : n + ' points, ' + haNum(Site.ringArea(SM.pts)) + '. Click on round the edge, or Finish.');
  }
  function smUi() { const d = SM.draw; $('siteMap').classList.toggle('drawing', d); $('smDraw').hidden = d; $('smLot').hidden = d; $('smView').hidden = d; $('smUndo').hidden = !d; $('smDone').hidden = !d; $('smUndo').disabled = !SM.pts.length; $('smDone').disabled = SM.pts.length < 3; $('smBack').textContent = d ? 'Cancel' : 'Back'; $('smBack').title = d ? 'Stop drawing (Escape)' : 'Leave the map (Escape)'; document.querySelector('#smZoom [data-z=cont]').classList.toggle('off', !SM.showCont); smHint(); SM.dirty = true; }
  function smHome() { const bb = Site.bboxOf(SM.subj.rings), size = Math.max(bb[2] - bb[0], bb[3] - bb[1]), half = size / 2 + clamp(size * 1.5, 110, 320), r = SM.rect; SM.cx = (bb[0] + bb[2]) / 2; SM.cy = (bb[1] + bb[3]) / 2; SM.mpp = 2 * half / Math.max(120, Math.min(r.w, r.h)); }
  function smOpen(rec, subj, o) {
    o = o || {}; if (HM.on) hmSet(false); closeMenu(); Object.assign(SM, { on: true, rec, subj, wk: subj.wkid, draw: false, pts: [], hover: null, lots: [], lotsBox: null, lotsSeq: 0, pics: { aerial: null, cont: null }, asked: {}, load: {}, eps: o.eps || [], epoch: o.epoch || null, epAt: null, prev: o.prev || null, seq: 0, pend: 0, busyWork: false });
    $('siteMap').hidden = false; $('hero').hidden = true; $('smAddr').textContent = rec.address + (subj.lotplan && !rec.lotOnly ? '  ·  ' + subj.lotplan : ''); SM.rect = smRect();
    if (o.view) { SM.cx = o.view[0]; SM.cy = o.view[1]; SM.mpp = o.view[2]; } else smHome(); smBusy(''); smUi(); smSettle(0); $('smCv').focus({ preventScroll: true });
  }
  function smClose() { if (!SM.on) return; SM.on = false; clearTimeout(SM.timer); SM.seq++; SM.pics = { aerial: null, cont: null }; SM.lots = []; $('siteMap').hidden = true; if (!S.sg) { $('hero').hidden = false; $('heroX').hidden = true; siteMsg(SEARCH_HINT, ''); } }
  const smSettle = ms => { clearTimeout(SM.timer); SM.timer = setTimeout(smFetch, ms == null ? 260 : ms); SM.dirty = true; };
  // fetch what the view needs: a picture is asked for wider than the screen, so that a short drag needs nothing new; the one already there stays (stretched) until the new one arrives
  const smLoading = () => { if (SM.busyWork) return; const k = ['aerial', 'cont'].filter(x => SM.load[x] > 0); smBusy(k.length ? 'Loading the ' + k.map(x => x === 'cont' ? 'contours' : 'aerial photo').join(' and the ') + '…' : ''); };
  function smFetch() {
    if (!SM.on) return; SM.rect = smRect(); const my = ++SM.seq, r = SM.rect, dpr = Math.min(2, window.devicePixelRatio || 1), M = 0.3, view = smViewBox(0), box = smViewBox(M).map(v => Math.round(v * 10) / 10), wm = view[2] - view[0];
    let pw = r.w * (1 + M) * dpr, ph = r.h * (1 + M) * dpr; const sc = Math.min(1, 2048 / Math.max(pw, ph)); pw = Math.max(16, Math.round(pw * sc)); ph = Math.max(16, Math.round(ph * sc));
    const have = key => { const a = SM.asked[key]; return a && a.mpp === SM.mpp && a.ep === (key === 'aerial' && SM.epoch ? SM.epoch.id : 0) && view[0] >= a.box[0] && view[1] >= a.box[1] && view[2] <= a.box[2] && view[3] <= a.box[3]; };
    const pic = (key, url) => { if (have(key)) return; const tag = SM.asked[key] = { box, mpp: SM.mpp, ep: key === 'aerial' && SM.epoch ? SM.epoch.id : 0 }, im = new Image(); SM.pend++; SM.load[key] = (SM.load[key] || 0) + 1;
      const done = ok => { SM.pend--; SM.load[key]--; if (SM.on && SM.asked[key] === tag) { if (ok) { SM.pics[key] = { img: im, box }; SM.dirty = true; } else SM.asked[key] = null; } smLoading(); }; im.onload = () => done(true); im.onerror = () => done(false); im.src = url; smLoading(); };
    const aerial = () => pic('aerial', Site.aerialUrl(box, SM.wk, SM.epoch, pw, ph));
    // which aerial survey: the newest sharp one over the middle of the view, looked up again when the view has moved well away from where it was last asked
    if (!SM.epAt || Math.hypot(SM.cx - SM.epAt[0], SM.cy - SM.epAt[1]) > Math.max(400, wm * 0.5)) { const first = !SM.epoch; SM.epAt = [SM.cx, SM.cy];
      Site.getEpochs(SM.cx, SM.cy, SM.wk).then(eps => { if (!SM.on) return; SM.eps = eps; if (SM.epoch && eps.find(e => e.id === SM.epoch.id)) return; SM.epoch = Site.defaultEpoch(eps); smSettle(0); }).catch(() => { if (first && SM.on) { SM.epoch = SM.epoch || { id: null }; smSettle(0); } });
      if (!first) aerial(); }
    else aerial();
    if (SM.showCont) pic('cont', Site.contourPicUrl(box, SM.wk, pw, ph, 96 * pw / (r.w * (1 + M))));
    // the lot boundaries, as lines, while the view is no wider than a couple of kilometres
    if (wm <= 2600) { const L = SM.lotsBox; if (!L || view[0] < L[0] || view[1] < L[1] || view[2] > L[2] || view[3] > L[3]) { const b = smViewBox(0.45), q = ++SM.lotsSeq; Site.getLots(b, SM.wk).then(lots => { if (SM.on && q === SM.lotsSeq) { SM.lots = lots.map(l => ({ lotplan: l.lotplan, rings: l.rings, bb: Site.bboxOf(l.rings) })); SM.lotsBox = b; SM.dirty = true; } }).catch(() => {}); } }
  }
  function smPaint() {
    SM.dirty = false; const cv = $('smCv'), r = SM.rect = smRect(), dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(r.w * dpr), H = Math.round(r.h * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; smSettle(); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.fillStyle = '#3a3a3a'; c.fillRect(0, 0, r.w, r.h); c.imageSmoothingQuality = 'high';
    for (const key of ['aerial', 'cont']) { const p = SM.pics[key]; if (!p || (key === 'cont' && !SM.showCont)) continue; const a = smW2S(p.box[0], p.box[3]), b = smW2S(p.box[2], p.box[1]); try { c.drawImage(p.img, a[0], a[1], b[0] - a[0], b[1] - a[1]); } catch (e) { /* a picture that did not decode */ } }
    const v = smViewBox(0), ring = (R, close) => { for (let i = 0; i < R.length; i++) { const q = smW2S(R[i][0], R[i][1]); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); } if (close) c.closePath(); }, two = (dark, wd, light, wl, dash) => { c.lineJoin = 'round'; c.setLineDash([]); c.strokeStyle = dark; c.lineWidth = wd; c.stroke(); c.setLineDash(dash || []); c.strokeStyle = light; c.lineWidth = wl; c.stroke(); c.setLineDash([]); };
    if (SM.lots.length && v[2] - v[0] <= 2600) { c.beginPath(); for (const l of SM.lots) { if (l.bb[2] < v[0] || l.bb[0] > v[2] || l.bb[3] < v[1] || l.bb[1] > v[3]) continue; for (const R of l.rings) ring(R, true); } two('rgba(0,0,0,.55)', 2.6, '#fff', 1); }
    if (SM.prev) { c.beginPath(); ring(SM.prev, true); two('rgba(0,0,0,.6)', 4, '#f6ead2', 1.8, [7, 4]); }
    c.beginPath(); for (const R of SM.subj.rings) ring(R, true); two('rgba(0,0,0,.65)', 4.6, '#ffd400', 2.4);
    if (SM.draw && SM.pts.length) { const P = SM.hover ? SM.pts.concat([SM.hover]) : SM.pts, cl = P.length >= 3; c.beginPath(); ring(P, cl); if (cl) { c.fillStyle = 'rgba(217,137,79,.25)'; c.fill(); } two('rgba(0,0,0,.65)', 4.4, '#f6ead2', 2.2);
      SM.pts.forEach((q, i) => { const s = smW2S(q[0], q[1]); c.beginPath(); c.arc(s[0], s[1], i ? 4.5 : 7, 0, 6.2832); c.fillStyle = i ? '#f6ead2' : '#a4532c'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 1.4; c.stroke(); }); }
    const want = 110 * SM.mpp, nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].reduce((a, b) => b <= want ? b : a, 1), sb = $('smScale'); sb.firstElementChild.style.width = Math.round(nice / SM.mpp) + 'px'; sb.lastElementChild.textContent = nice >= 1000 ? nice / 1000 + ' km' : nice + ' m';
  }
  function smZoomAt(f, x, y) { const r = SM.rect; if (x == null) { x = r.w / 2; y = r.h / 2; } const w0 = smS2W(x, y); SM.mpp = clamp(SM.mpp * f, 0.03, 30); SM.cx = w0[0] - (x - r.w / 2) * SM.mpp; SM.cy = w0[1] + (y - r.h / 2) * SM.mpp; smSettle(); }
  function smClick(x, y) {   // (x, y on the canvas) a point of the area, while drawing
    if (!SM.draw) return; const n = SM.pts.length, near = (q, d) => { const s = smW2S(q[0], q[1]); return Math.hypot(s[0] - x, s[1] - y) < d; };
    if (n && near(SM.pts[n - 1], 6)) return; if (n >= 3 && near(SM.pts[0], 13)) return smFinish(); SM.pts.push(smS2W(x, y)); smUi();
  }
  function smDrawing(on) { SM.draw = on; SM.pts = []; SM.hover = null; smUi(); }
  function smFinish() { if (!SM.draw) return; if (SM.pts.length < 3) return smSay('Click at least three points round the area to simulate.', 'err'); smBuild(SM.pts.slice()); }
  async function smBuild(poly) {
    if (SM.busyWork) return; SM.busyWork = true; const r = SM.rect;
    try { await buildArea({ rec: SM.rec, subj: SM.subj, poly, eps: SM.eps, epoch: SM.epoch, lots: SM.lots, lotsBox: SM.lotsBox, view: [SM.cx, SM.cy, SM.mpp] }, t => smBusy(t)); }
    catch (e) { smBusy(''); smSay(String(e && e.message || e), 'err'); }
    SM.busyWork = false; if (SM.on && !SM.pend) smBusy('');
  }
  // the area to simulate, cut out of the ground: fetch the ground for it, trim it to the polygon, and show it in 3D
  async function buildArea(a, say) {
    say = say || busy; const P = a.poly, wk = a.subj.wkid, bb0 = Site.bboxOf([P]), area = Site.ringArea(P), w = bb0[2] - bb0[0], h = bb0[3] - bb0[1];
    if (!(area > 40)) throw new Error('That area is too small to model. Draw a bigger one.'); if (Math.max(w, h) > 6000) throw new Error('That area is ' + fN(Math.max(w, h) / 1000, 1) + ' km across. Keep it under 6 km: draw a smaller one.');
    const from = a.from || S.siteFrom || 'dem', c0 = Site.demCell(bb0), bb = [Math.floor(bb0[0]) - c0, Math.floor(bb0[1]) - c0, Math.ceil(bb0[2]) + c0, Math.ceil(bb0[3]) + c0], inside = (x, y) => Site.inRing(P, x, y); let grid = null, ground = null, dem = null, cont = null, why = '';
    if (from !== 'contours') {   // the LiDAR ground model first: it is the levels themselves, and a small download
      try { say('Fetching the ground for the area…'); const [g, sv] = await Promise.all([Site.getDem(bb, wk), Site.getDemSurveys(bb, wk).catch(() => [])]); if (!(g.n > 0.5 * g.W * g.H)) throw new Error('it has no levels over most of this area');
        const top = sv.find(v => v.res <= 2) || null; dem = { cell: g.cx, lidar: !!top, known: sv.length > 0, survey: top || sv[0] || null }; grid = Site.cropGrid(g, bb, inside); ground = 'dem'; }
      catch (e) { why = String(e && e.message || e); }
    }
    if (!grid) {   // the contours, as Groundwork fetches them
      say((why ? 'The LiDAR ground model could not be used (' + why + '). ' : '') + 'Fetching the contours…');
      const c = await Site.getContours(bb, wk, 30, (iv, n, of) => say('Fetching the ' + iv + ' m contours: ' + n + ' of ' + of + ' lines. The State sends each line whole, so this is a big download.'));
      if (!c.feats.length) throw new Error('The State has no ' + (why ? 'ground model or ' : '') + 'contours here, so there is no ground to rain on. Import a surface for this site instead.');
      const cell = Math.max(c.interval >= 5 ? 2 : 1, niceUp(Math.sqrt(w * h / 110000), [1, 2, 3, 4, 5, 10, 20]));
      grid = await Site.contourGrid(c, bb, cell, inside, f => say('Building the ground from the ' + c.interval + ' m contours… ' + Math.round(f * 100) + '%')); ground = 'contours'; cont = { interval: c.interval, lines: c.lines || c.feats.length };
    }
    if (!(grid.n > 8)) throw new Error('No ground levels came out inside that area.' + (ground === 'contours' ? ' The contours there are too sparse.' : ''));
    say('Trimming to the area…'); const L = a.lotsBox, lots = L && L[0] <= bb[0] && L[1] <= bb[1] && L[2] >= bb[2] && L[3] >= bb[3] ? a.lots : w <= 3000 && h <= 3000 ? await Site.getLots(bb, wk).catch(() => []) : [];
    stopRun(true); grid.epsg = wk; grid.fromSite = 'area';
    S.site = { rec: a.rec, subj: a.subj, win: bb, lots: lots.filter(l => { const q = l.bb || Site.bboxOf(l.rings); return q[2] >= bb[0] && q[0] <= bb[2] && q[3] >= bb[1] && q[1] <= bb[3]; }), ground, dem, cont, demWhy: why, eps: a.eps || [], epoch: a.epoch || Site.defaultEpoch(a.eps || []), name: a.rec.address, poly: P, view: a.view || null }; S.surfaces = []; S.cintSet = 0;
    smClose(); $('hero').hidden = true; setSurface(grid, a.rec.address + ' – simulation area'); O.contours = true; O.lots = true; View.setPlan(false); View.V.cam.az = -28; View.V.cam.el = 38; View.fit(); busy('');
    const site = S.site, lead = 'Simulation area ' + haNum(area) + ', trimmed out of the ' + groundName(site) + (ground === 'dem' && dem.survey && dem.survey.name ? ' (' + dem.survey.name.replace(/_/g, ' ') + ')' : ground === 'contours' ? ' (' + fN(cont.lines, 0) + ' lines)' : '') + ' as ' + fN(S.sg.nAct, 0) + ' cells of ' + S.sg.dx + ' m.' + (ground === 'contours' && why && from !== 'contours' ? ' The LiDAR ground model could not be used (' + why + ').' : '') + ' Water reaching its edge leaves the model.'; setStatus(lead + ' Press Run.'); uiAll(); S.auto = autoSite(lead);
  }
  // a simulation area sent from Groundwork or Sandpit (Drainage → Simulation area for Griddy): #gw=<JSON> with the area and the site in MGA (ring, site, wkid),
  // the address and the lot. The ground is fetched for the area as for a searched site, shown in 3D, and the selected storm starts raining
  // (once the buildings and the council's network have come, so they are in the run and do not stop it by arriving).
  async function fromGroundwork(hash) {
    const m = /[#&]gw=([^&]*)/.exec(hash || location.hash || ''); if (!m) return false; let P = null;
    try { P = JSON.parse(decodeURIComponent(m[1])); } catch (e) { setStatus('The simulation area sent from Groundwork could not be read.', 'err'); return false; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* (a page opened from a file) */ }
    const ok = q => Array.isArray(q) && q.length >= 2 && isFinite(+q[0]) && isFinite(+q[1]), from = String((P && P.from) || 'Groundwork');
    const ring = P && Array.isArray(P.ring) ? P.ring.filter(ok).map(q => [+q[0], +q[1]]) : []; if (ring.length < 3) { setStatus('The simulation area sent from ' + from + ' has no area in it.', 'err'); return false; }
    const wk = +P.wkid || 7856, site = (Array.isArray(P.site) ? P.site : []).map(R => (Array.isArray(R) ? R : []).filter(ok).map(q => [+q[0], +q[1]])).filter(R => R.length >= 3);
    const rec = { address: String(P.addr || P.lotplan || 'Site from ' + from), lotplan: String(P.lotplan || '') }, subj = { wkid: wk, rings: site.length ? site : [ring], lga: String(P.lga || '') };
    $('hero').hidden = true; busy('Simulation area from ' + from + ': finding the aerial photo…');
    const bb = Site.bboxOf([ring]); let eps = []; try { eps = await Site.getEpochs((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, wk); } catch (e) { eps = []; }
    try { await buildArea({ rec, subj, poly: ring, eps, epoch: Site.defaultEpoch(eps) }, t => busy(t)); }
    catch (e) { busy(''); setStatus(String(e && e.message || e), 'err'); openSearch(); return false; }
    if (P.view !== 'plan') viewClick('3d');
    const src = S.src; try { await S.auto; } catch (e) { /* (the model runs without them) */ } if (S.src !== src) return true;
    if (P.run !== false) { const e = cur(); if (e) startRun(e, false); }
    return true;
  }
  function redrawArea() { const site = S.site; if (!site) return; smOpen(site.rec, site.subj, { view: site.view, prev: site.poly, eps: site.eps, epoch: site.epoch }); smDrawing(true); }
  function otherGround() { const site = S.site; if (!site) return; const to = site.ground === 'dem' ? 'contours' : 'dem'; buildArea({ rec: site.rec, subj: site.subj, poly: site.poly, eps: site.eps, epoch: site.epoch, lots: site.lots, lotsBox: site.win, view: site.view, from: to }).catch(e => { busy(''); setStatus('The ground could not be fetched that way: ' + (e && e.message || e), 'err'); }); }
  function openSearch() { $('hero').hidden = false; document.querySelectorAll('#srcSeg button').forEach(b => b.classList.toggle('on', b.dataset.s === S.siteFrom)); $('heroX').hidden = !S.sg; $('choices').textContent = ''; siteMsg(SEARCH_HINT, ''); busy(''); const a = $('addr'); setTimeout(() => { a.focus(); a.select(); }, 30); }
  function bindSiteMap() {
    const cv = $('smCv'), pts = new Map(); let moved = 0, pinch = 0, mid = null;
    const at = e => { const r = SM.rect; return [e.clientX - r.l, e.clientY - r.t]; };
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('pointerdown', e => { SM.rect = smRect(); cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 1) moved = 0; if (pts.size === 2) { const p = [...pts.values()]; pinch = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]); mid = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]; moved = 99; } cv.classList.add('drag'); });
    cv.addEventListener('pointermove', e => {
      const p0 = pts.get(e.pointerId); if (!p0) { if (SM.draw && SM.pts.length) { const q = at(e); SM.hover = smS2W(q[0], q[1]); SM.dirty = true; } return; }
      const dx = e.clientX - p0[0], dy = e.clientY - p0[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < 5) return; SM.cx -= dx * SM.mpp; SM.cy += dy * SM.mpp; smSettle(); }
      else if (pts.size === 2) { const p = [...pts.values()], d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]), m = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2], r = SM.rect; if (pinch > 0 && d > 0) smZoomAt(pinch / d, m[0] - r.l, m[1] - r.t); SM.cx -= (m[0] - mid[0]) * SM.mpp; SM.cy += (m[1] - mid[1]) * SM.mpp; pinch = d; mid = m; smSettle(); }
    });
    const up = e => { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (!pts.size) { cv.classList.remove('drag'); if (moved < 5 && e.type === 'pointerup' && e.button === 0) { const q = at(e); smClick(q[0], q[1]); } } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', () => { if (SM.hover) { SM.hover = null; SM.dirty = true; } });
    cv.addEventListener('wheel', e => { e.preventDefault(); SM.rect = smRect(); const q = at(e); smZoomAt(Math.exp(clamp(e.deltaY, -300, 300) * 0.0016), q[0], q[1]); }, { passive: false });
    cv.addEventListener('dblclick', e => { e.preventDefault(); if (SM.draw) smFinish(); else { const q = at(e); smZoomAt(0.5, q[0], q[1]); } });
    document.querySelectorAll('#smZoom .ib').forEach(b => b.addEventListener('click', () => { const z = b.dataset.z; if (z === 'in') smZoomAt(0.6); else if (z === 'out') smZoomAt(1 / 0.6); else if (z === 'home') { smHome(); smSettle(0); } else { SM.showCont = !SM.showCont; SM.asked.cont = null; smUi(); smSettle(0); } }));
    $('smDraw').addEventListener('click', () => smDrawing(true)); $('smUndo').addEventListener('click', () => { SM.pts.pop(); smUi(); }); $('smDone').addEventListener('click', smFinish);
    $('smBack').addEventListener('click', () => { if (SM.busyWork) return; if (SM.draw) smDrawing(false); else smClose(); });
    $('smLot').addEventListener('click', () => { const R = SM.subj.rings.slice().sort((a, b) => Site.ringArea(b) - Site.ringArea(a))[0]; if (R) smBuild(R.slice(0, R.length > 3 && R[0][0] === R[R.length - 1][0] && R[0][1] === R[R.length - 1][1] ? -1 : undefined)); });
    $('smView').addEventListener('click', () => { const v = smViewBox(0); smBuild([[v[0], v[1]], [v[2], v[1]], [v[2], v[3]], [v[0], v[3]]]); });
    window.addEventListener('resize', () => { if (SM.on) { SM.rect = smRect(); smSettle(); } });
  }
  function smKey(e) { const k = e.key; if (k === 'Escape') { if (SM.busyWork) return; if (SM.draw) smDrawing(false); else smClose(); } else if (k === 'Enter') smFinish(); else if (k === 'Backspace' && SM.draw) { SM.pts.pop(); smUi(); } else if (k === '+' || k === '=') smZoomAt(0.6); else if (k === '-' || k === '_') smZoomAt(1 / 0.6); else if (/^Arrow/.test(k)) { const d = 80 * SM.mpp; SM.cx += k === 'ArrowLeft' ? -d : k === 'ArrowRight' ? d : 0; SM.cy += k === 'ArrowUp' ? d : k === 'ArrowDown' ? -d : 0; smSettle(); } else return; e.preventDefault(); }
  // the lot boundaries and the edge of the simulation area, as lines lying on the ground in the 3D view
  function buildOverlay() {
    OV.lines = []; labelsDirty = true; const site = S.site, sg = S.sg; if (!site || !sg || !S.src || !S.src.fromSite) return; const step = Math.max(sg.dx * 1.5, 2), x0 = sg.x0 - sg.dx, y0 = sg.y0 - sg.dx, x1 = sg.x0 + sg.W * sg.dx, y1 = sg.y0 + sg.H * sg.dx;
    const add = (ring, kind) => { const bb = Site.bboxOf([ring]); if (bb[2] < x0 || bb[0] > x1 || bb[3] < y0 || bb[1] > y1) return; const P = [], n = ring.length, closed = n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1], m = closed ? n - 1 : n;
      for (let i = 0; i < m; i++) { const a = ring[i], b = ring[(i + 1) % m], d = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(d / step)); for (let j = 0; j <= k; j++) { const q = View.worldXY(a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k); P.push([q[0], q[1], View.groundAt(q[0], q[1])]); } }
      if (P.some(q => q[2] != null)) OV.lines.push({ pts: P, kind }); };
    for (const l of site.lots) for (const r of l.rings) add(r, 'lot'); for (const r of site.subj.rings) add(r, 'subject'); if (site.poly && S.src.fromSite === 'area') add(site.poly, 'area');
  }
  function drawVec() {
    const elv = $('vec'); if (!S.sg || HM.on || (!OV.lines.length && !WD.on && !(OV.pads && OV.pads.length))) { if (elv.firstChild) elv.textContent = ''; return; } const D = { lot: '', subject: '', area: '' };
    if (O.lots) for (const L of OV.lines) { let pen = false, d = ''; for (const q of L.pts) { if (q[2] == null) { pen = false; continue; } const r = View.projectRaw(q[0], q[1], View.wz(q[2] + 0.25)); if (!r) { pen = false; continue; } d += (pen ? 'L' : 'M') + r[0].toFixed(1) + ' ' + r[1].toFixed(1); pen = true; } D[L.kind] += d; }
    let h = ''; if (D.lot) h += '<path d="' + D.lot + '" fill="none" stroke="#000" stroke-opacity=".5" stroke-width="2.6"/><path d="' + D.lot + '" fill="none" stroke="#fff" stroke-width="1"/>';
    if (D.subject) h += '<path d="' + D.subject + '" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="4.4"/><path d="' + D.subject + '" fill="none" stroke="#ffd400" stroke-width="2.2"/>';
    if (D.area) h += '<path d="' + D.area + '" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="4"/><path d="' + D.area + '" fill="none" stroke="#f6ead2" stroke-width="1.8" stroke-dasharray="7 4"/>';
    for (const P of OV.pads || []) { let d = '', pen = false, nums = ''; for (const m of P) { const q = View.worldXY(m[0], m[1]), z = View.groundAt(q[0], q[1]), r = z == null ? null : View.projectRaw(q[0], q[1], View.wz(z + 0.15)); if (!r) { pen = false; continue; } d += (pen ? 'L' : 'M') + r[0].toFixed(1) + ' ' + r[1].toFixed(1); pen = true; if (m[2] && S.pane === 'earth') nums += '<circle cx="' + r[0].toFixed(1) + '" cy="' + r[1].toFixed(1) + '" r="8" fill="#111" stroke="#ffb066" stroke-width="1.5"/><text x="' + r[0].toFixed(1) + '" y="' + (r[1] + 3.6).toFixed(1) + '" text-anchor="middle" font-size="10.5" font-weight="700" font-family="Helvetica,Arial,sans-serif" fill="#fff">' + m[2] + '</text>'; }
      if (d) h += '<path d="' + d + 'Z" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="4"/><path d="' + d + 'Z" fill="none" stroke="#ffb066" stroke-width="2" stroke-dasharray="9 5"/>' + nums; }
    if (WD.on) { const P = WD.pts.concat(WD.hover && WD.pts.length ? [WD.hover] : []).concat(WD.kind === 'pad' && WD.pts.length > 1 ? [WD.pts[0]] : []), R = P.map(m => { const q = View.worldXY(m[0], m[1]), z = View.groundAt(q[0], q[1]); return z == null ? null : View.projectRaw(q[0], q[1], View.wz(z + 0.3)); }); let d = '', pen = false;
      for (const r of R) { if (!r) { pen = false; continue; } d += (pen ? 'L' : 'M') + r[0].toFixed(1) + ' ' + r[1].toFixed(1); pen = true; }
      if (d) h += '<path d="' + d + '" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="5.5" stroke-linejoin="round"/><path d="' + d + '" fill="none" stroke="#ff8a3d" stroke-width="3" stroke-linejoin="round"/>';
      R.slice(0, WD.pts.length).forEach(r => { if (r) h += '<circle cx="' + r[0].toFixed(1) + '" cy="' + r[1].toFixed(1) + '" r="4.5" fill="#fff" stroke="#a4482b" stroke-width="2"/>'; }); }
    elv.innerHTML = h;
  }
  function bindSearch() {
    const inp = $('addr'), box = $('sugg'); let items = [], idx = -1, seq = 0, timer = 0, picked = null;
    const hide = () => { box.hidden = true; box.textContent = ''; items = []; idx = -1; }, mark = () => [...box.children].forEach((c, i) => c.classList.toggle('on', i === idx));
    const show = list => { hide(); if (!list.length) return; items = list; list.forEach((r, i) => box.append(el('div', { class: 'sg', text: r.address, onmousedown: ev => { ev.preventDefault(); pick(i); } }))); box.hidden = false; };
    const pick = i => { const r = items[i]; if (!r) return; inp.value = r.address; picked = r; hide(); go(); };
    async function go() {
      const text = inp.value.trim(); if (!text || $('go').disabled) return; clearTimeout(timer); seq++; hide(); $('choices').textContent = ''; $('go').disabled = true; siteMsg('Looking for ' + text + '…');
      try { let rec = picked && picked.address === text ? picked : null;
        if (!rec) { const { recs, fuzzy } = await Site.findAddresses(text); if (!recs.length) return siteMsg('No address like that was found. Try the form "37 Glenbrae St, The Gap", or a lot on plan such as 103SP283372.', 'err');
          if (recs.length > 1) { siteMsg(fuzzy ? 'Nothing matched exactly. Did you mean one of these?' : 'More than one address matches. Which one?', 'pick'); recs.slice(0, 8).forEach(r => $('choices').append(el('button', { type: 'button', class: 'choice', text: r.address + (r.lotplan ? '   (' + r.lotplan + ')' : ''), onclick: () => { inp.value = r.address; picked = r; go(); } }))); return; } rec = recs[0]; }
        await loadSite(rec); siteMsg(SEARCH_HINT, ''); }
      catch (e) { siteMsg(String(e && e.message || e), 'err'); } finally { $('go').disabled = false; }
    }
    $('go').addEventListener('click', go);
    inp.addEventListener('keydown', e => { const open = !box.hidden && items.length; if (open && e.key === 'ArrowDown') { e.preventDefault(); idx = (idx + 1) % items.length; mark(); } else if (open && e.key === 'ArrowUp') { e.preventDefault(); idx = (idx - 1 + items.length) % items.length; mark(); } else if (e.key === 'Escape') hide(); else if (e.key === 'Enter') { e.preventDefault(); if (open && idx >= 0) pick(idx); else go(); } e.stopPropagation(); });
    inp.addEventListener('blur', () => setTimeout(hide, 150));
    inp.addEventListener('input', () => { picked = null; clearTimeout(timer); const v = inp.value; if (v.trim().length < 4) return hide(); const my = ++seq; timer = setTimeout(async () => { try { const list = await Site.suggestAddresses(v); if (my === seq && document.activeElement === inp) show(list); } catch (e) { if (my === seq) hide(); } }, 250); });
    $('heroX').addEventListener('click', () => { if (S.sg) $('hero').hidden = true; });
    const seg = () => document.querySelectorAll('#srcSeg button').forEach(b => { b.classList.toggle('on', b.dataset.s === S.siteFrom); b.setAttribute('aria-pressed', b.dataset.s === S.siteFrom); }); document.querySelectorAll('#srcSeg button').forEach(b => b.addEventListener('click', () => { S.siteFrom = b.dataset.s; seg(); })); seg();
  }

  /* ================================================================ export */
  const STAMP = 'Griddy ' + VERSION + ' · iteration ' + ITER, TAG = 'Griddy_' + VERSION + '_i' + ITER;   // on every export: in the content where the format has room, otherwise in the file name
  const download = (blob, name) => { const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); };
  const baseName = () => (S.srcName || 'griddy').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'griddy';
  const evName = e => (e.name + '_' + e.sub.split(' · ')[0]).replace(/[^A-Za-z0-9.]+/g, '_').replace(/^_|_$/g, '');
  function exportAsc() { const e = cur(), r = e && e.res, sg = S.sg; if (!r || !r.maxH) return setStatus('Run the storm first: there is no maximum depth to export yet.', 'warn'); const L = ['ncols ' + sg.W, 'nrows ' + sg.H, 'xllcorner ' + (sg.x0 - sg.dx / 2), 'yllcorner ' + (sg.y0 - sg.dx / 2), 'cellsize ' + sg.dx, 'NODATA_value -9999'];
    for (let j = sg.H - 1; j >= 0; j--) { const row = []; for (let i = 0; i < sg.W; i++) { const k = j * sg.W + i; row.push(sg.act[k] ? r.maxH[k].toFixed(3) : '-9999'); } L.push(row.join(' ')); } download(new Blob([L.join('\n') + '\n'], { type: 'text/plain' }), baseName() + '_' + evName(e) + '_max_depth_' + TAG + '.asc'); setStatus('Maximum depth grid saved (ESRI ASCII grid, metres, same coordinates as the surface). The version and iteration are in the file name: this format has no place for a note.'); }
  function exportCsv() { const e = cur(), r = e && e.res; if (!r || !r.stats) return setStatus('Run the storm first: there are no results to export yet.', 'warn'); const s = r.stats, q = v => '"' + String(v).replace(/"/g, '""') + '"', L = [['Griddy results'], ['Version', VERSION], ['Iteration', ITER], ['Exported', new Date().toLocaleString('en-AU')], [], ['Surface', S.srcName], ['Storm', e.name + ', ' + e.sub], e.kind === 'ifd' ? ['Rainfall table', ifdLabel() + (!S.ifd.builtIn && S.ifd.lat != null ? ' (' + S.ifd.lat + ', ' + S.ifd.lon + ')' : '')] : ['Rainfall table', 'the storm file'], ['Simulation grid (m)', S.sg.dx], ['Cells', S.sg.nAct], ['Buildings', S.sg.nBld ? S.sg.nBld + ' as blocks ' + S.bldH + ' m high, ' + Math.round(S.sg.nBldCells * S.sg.dx * S.sg.dx) + ' m2 (Queensland Government building outlines)' : 'none'], ['Walls', S.walls.length ? S.walls.length + ', ' + S.walls.reduce((a, w) => a + wallLen(w), 0).toFixed(1) + ' m' : 'none'], ['Network', !S.netPrep ? 'none' : S.netName + (S.netUse ? '' : ' (switched out of this run)') + (S.netInfo ? ': built from council open data, values marked assumed were filled in' : '')], [], ['Volume balance', 'm3'], ['Rain', s.rain.toFixed(1)], ['Losses', s.loss.toFixed(1)], ['On the surface at the end', s.store.toFixed(1)], ['Left at the edges', s.out.toFixed(1)], ['Into pits', s.cap.toFixed(1)], ['Back up at pits', s.sur.toFixed(1)], ['Out of outlets onto the surface', s.toSurf.toFixed(1)], ['Out of the model through the network', s.left.toFixed(1)], ['Balance error', s.err.toFixed(3)], [], ['Peak depth (m)', peakOf(r.maxH).toFixed(3)], ['Peak speed (m/s)', peakOf(r.maxV).toFixed(2)]];
    const np = S.netUse ? S.netPrep : null, pk = r.peaks; if (np && pk) { L.push([], ['Pit', 'Type', 'Size', 'Surface level (m)', 'Peak inflow (L/s)', 'Volume in (m3)', 'Peak surcharge (L/s)', 'Volume surcharged (m3)', 'Assumed', 'As recorded']); np.pits.forEach((p, i) => L.push([p.name, p.type, p.size || '', p.zs === p.zs ? p.zs.toFixed(3) : '', (pk.pkCap[i] * 1000).toFixed(1), pk.vCap[i].toFixed(1), (pk.pkSur[i] * 1000).toFixed(1), pk.vSur[i].toFixed(1), p.as || '', p.what || '']));
      L.push([], ['Pipe', 'Height or diameter (mm)', 'Width if a box (mm)', 'Barrels', 'Length (m)', 'Upstream invert (m)', 'Downstream invert (m)', 'Grade (%)', 'Full-bore capacity at grade (L/s)', 'Peak flow (L/s)', 'Assumed', 'Asset']); np.pipes.forEach((p, k) => L.push([np.pits[p.us].name + ' to ' + np.pits[p.ds].name, p.dia, p.w || '', p.nb, p.L.toFixed(1), p.usIL.toFixed(3), p.dsIL.toFixed(3), (p.S * 100).toFixed(2), (p.Qfull * 1000).toFixed(1), (pk.pkPipe[k] * 1000).toFixed(1), p.as || '', p.name || ''])); }
    download(new Blob([L.map(r2 => r2.map(q).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }), baseName() + '_' + evName(e) + '_results_' + TAG + '.csv'); setStatus('Results saved as a CSV file, with the version and iteration at the top.'); }
  function exportPng() {
    const gl = $('gl'); View.draw(); const cv = document.createElement('canvas'), w = gl.width, h = gl.height, k = Math.max(1, w / 1300), bar = Math.round(30 * k); cv.width = w; cv.height = h + bar; const c = cv.getContext('2d'); c.drawImage(gl, 0, 0);   // (copied straight after drawing, before the browser clears the 3D canvas)
    const e = cur(), r = e && e.res, LY = { depth: 'depth (m)', vel: 'velocity (m/s)', haz: 'flood hazard (ARR)', wse: 'water level (m)' }[O.layer]; let cap = S.srcName || '';
    if (e) cap += (cap ? '  ·  ' : '') + e.name + ', ' + e.sub + (r ? '  ·  ' + (O.max && r.maxH ? 'maximum ' + LY : 'time ' + fT(DISP.t) + ' of ' + fT(r.tEnd) + '  ·  ' + LY) : '');
    c.fillStyle = '#1b1b1b'; c.fillRect(0, h, w, bar); c.textBaseline = 'middle'; c.font = '600 ' + Math.round(13 * k) + 'px "Arial Narrow","Liberation Sans Narrow",Arial,Helvetica,sans-serif'; c.fillStyle = '#f6ead2'; c.textAlign = 'right'; c.fillText(STAMP, w - 10 * k, h + bar / 2 + 1); const sw = c.measureText(STAMP).width;
    c.font = '400 ' + Math.round(13 * k) + 'px "Arial Narrow","Liberation Sans Narrow",Arial,Helvetica,sans-serif'; c.fillStyle = '#e6e6e6'; c.textAlign = 'left'; let t = cap; const room = w - sw - 40 * k; while (t.length > 4 && c.measureText(t).width > room) t = t.slice(0, -2); c.fillText(t === cap ? cap : t + '…', 10 * k, h + bar / 2 + 1);
    cv.toBlob(b => { if (b) { download(b, baseName() + '_' + (e ? evName(e) : 'view') + '_' + TAG + '.png'); setStatus('Picture of the view saved, with the storm, the time and ' + STAMP + ' along the bottom.'); } }, 'image/png');
  }

  /* ================================================================ charts (canvas): one measure a chart, hover for the values */
  const CH = { grid: '#3e3e3e', text: '#9c9c9c', ink: '#efefef', s: ['#338ced', '#e76624', '#00a888'] };
  function prep(cv) { const dpr = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return null; if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); } const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); return { c, w, h }; }
  function drawHyeto(cv, e, tNow, axes) {
    const p = prep(cv); if (!p || !e || !e.storm) return null; const { c, w, h } = p, st = e.storm, tEnd = (e.res ? e.res.tEnd : (st.durMin + S.model.runOn) * 60), pl = axes ? 34 : 0, pb = axes ? 16 : 0, pt = axes ? 6 : 1, W = w - pl - (axes ? 14 : 4), H = h - pb - pt, n = st.mm.length, pk = Math.max(1e-6, ...st.mm) / st.stepMin * 60, top = axes ? niceUp(pk, [10, 20, 30, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000]) : pk, X = t => pl + t / tEnd * W, Y = v => pt + H - v / top * H;
    if (axes) { c.font = '11px Helvetica,Arial,sans-serif'; c.fillStyle = CH.text; c.strokeStyle = CH.grid; c.lineWidth = 1; c.textAlign = 'right'; c.textBaseline = 'middle'; for (const v of [0, top / 2, top]) { c.beginPath(); c.moveTo(pl, Math.round(Y(v)) + 0.5); c.lineTo(pl + W, Math.round(Y(v)) + 0.5); c.stroke(); c.fillText(String(+v.toFixed(0)), pl - 4, Y(v)); }
      c.textAlign = 'center'; c.textBaseline = 'top'; const tm = tEnd / 60, stp = niceUp(tm / 5, [5, 10, 15, 20, 30, 60, 120, 180, 360]); for (let m = 0; m <= tm + 0.01; m += stp) c.fillText(m < 60 || stp < 60 ? m + (m === 0 ? ' min' : '') : m / 60 + ' h', X(m * 60), pt + H + 3); }
    const gap = (X(st.stepMin * 60) - X(0)) > 4 ? 1 : 0;
    for (let k = 0; k < n; k++) { const t0 = k * st.stepMin * 60, x0 = X(t0), x1 = X(t0 + st.stepMin * 60), y = Y(st.mm[k] / st.stepMin * 60); c.fillStyle = tNow == null || t0 < tNow ? CH.s[0] : '#1f4d80'; c.fillRect(x0, y, Math.max(1, x1 - x0 - gap), pt + H - y); }
    if (tNow != null) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(X(Math.min(tNow, tEnd)), pt); c.lineTo(X(Math.min(tNow, tEnd)), pt + H); c.stroke(); }
    return { X, pl, W, tEnd, st };
  }
  function hoverTip(box, cv, fn) { let tip = null; const off = () => { if (tip) { tip.remove(); tip = null; } };
    cv.addEventListener('pointermove', ev => { const r = cv.getBoundingClientRect(), txt = fn(ev.clientX - r.left, ev.clientY - r.top); if (!txt) return off(); if (!tip) { tip = el('div', { class: 'ctip' }); box.append(tip); } tip.textContent = txt; const tw = tip.offsetWidth; tip.style.left = clamp(ev.clientX - r.left + 10, 2, r.width - tw - 2) + 'px'; tip.style.top = '4px'; }); cv.addEventListener('pointerleave', off); }
  function probeSeries() { const e = cur(), r = e && e.res; if (!r || r.frames.length < 2 || !S.probes.length) return null; return { ts: r.frames.map(f => f.t), ys: S.probes.map(p => r.frames.map(f => f.h[p.k] / 1000)), tEnd: r.tEnd }; }
  let probeGeo = null;
  function drawProbe() {
    const cv = $('probeCv'); if (!cv) return; const p = prep(cv); if (!p) return; const { c, w, h } = p, d = probeSeries(); probeGeo = null; if (!d) return;
    const pl = 34, pb = 16, pt = 8, W = w - pl - 6, H = h - pb - pt, top = niceUp(Math.max(0.02, ...d.ys.map(y => Math.max(...y))), [0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10]), X = t => pl + t / d.tEnd * W, Y = v => pt + H - v / top * H;
    c.font = '11px Helvetica,Arial,sans-serif'; c.fillStyle = CH.text; c.strokeStyle = CH.grid; c.lineWidth = 1; c.textAlign = 'right'; c.textBaseline = 'middle'; for (const v of [0, top / 2, top]) { c.beginPath(); c.moveTo(pl, Math.round(Y(v)) + 0.5); c.lineTo(pl + W, Math.round(Y(v)) + 0.5); c.stroke(); c.fillText(String(+v.toFixed(2)), pl - 4, Y(v)); }
    c.textAlign = 'center'; c.textBaseline = 'top'; const tm = d.tEnd / 60, stp = niceUp(tm / 4, [5, 10, 15, 20, 30, 60, 120, 180, 360]); for (let m = 0; m <= tm + 0.01; m += stp) c.fillText(m + (m === 0 ? ' min' : ''), X(m * 60), pt + H + 3);
    d.ys.forEach((y, i) => { c.strokeStyle = CH.s[i]; c.lineWidth = 2; c.lineJoin = 'round'; c.beginPath(); y.forEach((v, k) => k ? c.lineTo(X(d.ts[k]), Y(v)) : c.moveTo(X(d.ts[k]), Y(v))); c.stroke(); });
    c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = 1; c.beginPath(); c.moveTo(X(Math.min(DISP.t, d.tEnd)), pt); c.lineTo(X(Math.min(DISP.t, d.tEnd)), pt + H); c.stroke(); probeGeo = { d, pl, W };
  }
  function renderProbe() {
    const box = $('probe'); box.textContent = ''; if (!S.probes.length) { box.append(el('p', { class: 'mhint', style: 'margin:0', text: 'Click the map to plot the depth there over the storm. Up to three points.' })); return; }
    const ch = el('div', { class: 'chart', style: 'height:130px' }), cv = el('canvas', { id: 'probeCv' }); ch.append(cv); box.append(el('div', { class: 'chartT' }, [el('span', { text: 'Depth (m)' }), el('i', { text: 'time from the start of the storm' })]), ch);
    const lg = el('div', { class: 'lgd' }); S.probes.forEach((p, i) => { const sg = S.sg, x = sg.x0 + (p.k % sg.W) * sg.dx, y = sg.y0 + ((p.k / sg.W) | 0) * sg.dx; lg.append(el('span', { title: 'E ' + x.toFixed(1) + '  N ' + y.toFixed(1) + '  ground ' + sg.zb[p.k].toFixed(2) + ' m' }, [el('b', { style: 'background:' + CH.s[i] }), 'Point ' + 'ABC'[i] + ' (ground ' + sg.zb[p.k].toFixed(2) + ')'])); }); box.append(lg);
    box.append(el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn small', text: 'Clear points', onclick: () => { S.probes = []; labelsDirty = true; renderProbe(); View.V.dirty = true; } })));
    if (!probeSeries()) box.append(el('p', { class: 'mhint', text: 'Run the storm to see the depth at these points.' }));
    hoverTip(ch, cv, x => { const g = probeGeo; if (!g) return ''; const t = clamp((x - g.pl) / g.W, 0, 1) * g.d.tEnd; let k = 0; for (let i = 1; i < g.d.ts.length; i++) if (Math.abs(g.d.ts[i] - t) < Math.abs(g.d.ts[k] - t)) k = i; return fT(g.d.ts[k]) + '   ' + g.d.ys.map((y, i) => 'ABC'[i] + ' ' + y[k].toFixed(3) + ' m').join('   '); });
    drawProbe();
  }

  /* ================================================================ heat maps: banded plan maps at the critical times, on a sheet with the legend at the side */
  function hmSet(on) { if (on && !S.sg) return setStatus('Import a surface first (or try the demonstration catchment).', 'warn'); HM.on = !!on; $('mapSheet').hidden = !HM.on; document.body.classList.toggle('mapsOn', HM.on); $('mapTip').hidden = true; HM.dirty = true; View.V.dirty = true; if (HM.on) DISP.playing = false; uiTools(); uiRun(); }
  // the before and after sheet of one quantity: the maximum before, the maximum after, and the change
  function cmpData(q) {
    const e = cur(), sg = S.sg, C = Maps.CMP[q], F = impactFields(e, q), f2 = v => (v >= 100 ? v.toFixed(1) : v.toFixed(2)), sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
    const D = { sg, q, Q: C, pal: HM.pal, edges: [], panels: [], shade: HM.shade, cint: 0, net: HM.net && S.netPrep ? S.netPrep : null, bld: S.bld && S.bldOn && sg.bld ? S.bld.list : null, walls: S.walls, pads: S.pads.map(p => p.pts), single: false, cmp: F };
    D.heading = C.title + ' (' + C.unit + ') BEFORE AND AFTER THE EARTHWORKS – MAXIMUM OVER THE STORM'; D.sub = 'Storm: ' + e.name + ', ' + e.sub + (e.kind === 'ifd' ? ' · ' + (/^arr/.test(e.pattern) ? 'ARR pattern ' + e.arrId : e.pattern === 'uniform' ? 'uniform' : 'nested burst') : ''); D.sub2 = S.srcName + ' · ' + sg.dx + ' m cells';
    D.foot = STAMP + ' · rain on grid · a first look at how the site behaves, not a design model · ' + new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
    let edges; if (q === 'level') { const lo = isFinite(F.lo) ? F.lo : sg.zmin, hi = isFinite(F.hi) ? F.hi : sg.zmax, step = niceUp(Math.max(0.2, hi - lo) / 8, [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50]), st = Math.floor(lo / step) * step; edges = []; for (let v = st; v < hi + 1e-9 && edges.length < 12; v += step) edges.push(+v.toFixed(2)); if (!edges.length) edges = [st]; } else edges = HM.bands[q];
    const cols = Maps.bandCols(HM.pal, edges.length), sgPre = sg._pre || (sg._pre = Object.assign({}, sg, { zb: sg.z0, _shade: null })), css = c => 'rgb(' + c.join(',') + ')', mxOf = (A, M) => { let m = -Infinity; for (let k = 0; k < A.length; k++) if (sg.act[k] && (!M || M[k]) && A[k] > m) m = A[k]; return isFinite(m) ? m : 0; };
    const lev = q === 'level', P = [{ title: 'BEFORE', labels: ['existing ground'], F: F.pre, sg: sgPre, mask: lev ? F.m0 : null, edges, cols, maxText: 'max ' + f2(mxOf(F.pre, lev ? F.m0 : null)) + ' ' + C.unit },
      { title: 'AFTER', labels: ['with the earthworks'], F: F.post, mask: lev ? F.m1 : null, edges, cols, maxText: 'max ' + f2(mxOf(F.post, lev ? F.m1 : null)) + ' ' + C.unit },
      { title: 'CHANGE', labels: [lev ? 'afflux: after less before' : 'after less before'], F: F.diff, edges: C.d, cols: Maps.DIV, div: true, none: 4, maxText: sgn(F.dn) + ' to ' + sgn(F.up) + ' ' + C.unit + ' off the earthworks' }];
    HM.np = P.length; if (HM.single >= P.length) HM.single = -1; D.panels = HM.single >= 0 ? [P[HM.single]] : P; D.single = HM.single >= 0; D.cint = HM.shade ? niceUp(O.cint * (D.single ? 1 : 2), [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100]) : 0;
    const R1 = [[css(cols[cols.length - 1]), 'over ' + f2(edges[edges.length - 1])]]; for (let i = edges.length - 2; i >= 0; i--) R1.push([css(cols[i]), f2(edges[i]) + ' – ' + f2(edges[i + 1])]); R1.push(['#e9e9e9', lev ? 'dry' : 'under ' + f2(edges[0])]);
    const d = C.d, R2 = [[css(Maps.DIV[8]), 'over ' + sgn(d[7])]]; for (let i = 7; i >= 1; i--) R2.push([i === 4 ? '#e9e9e9' : css(Maps.DIV[i]), i === 4 ? 'within ' + Math.abs(d[4]).toFixed(2) + ': no change' : sgn(d[i - 1]) + ' to ' + sgn(d[i])]); R2.push([css(Maps.DIV[0]), 'under ' + sgn(d[0])]);
    D.legends = [{ title: C.name.toUpperCase() + ' (' + C.unit + ')', rows: R1 }, { title: C.change + ' (' + C.unit + ')', rows: R2 }];
    D.lnotes = ['Earthworks outlined with a dashed line.' + (D.bld ? ' Buildings in grey.' : '') + (D.net ? ' Pits and pipes in black.' : ''), lev ? 'Where the ground was dry before, the rise is measured from the ground.' : q === 'depth' ? 'On the earthworks the depth is over the new ground.' : 'Mapped where the water is ' + Maps.MIN_D * 1000 + ' mm deep or more.'];
    return D;
  }
  // the before and after report: a summary page, then a sheet for each of water level, depth, velocity and D × V, as one A3 PDF
  async function impactReport() {
    const e = cur(), sg = S.sg; if (!impactReady(e)) return setStatus('Run the before and after first: there is nothing to report yet.', 'warn'); const was = [HM.single, HM.np]; HM.single = -1; busy('Drawing the report: the summary…'); await tickUI();
    try { const PW = 2480, PH = 1754, pages = [], cv = document.createElement('canvas'); cv.width = PW; cv.height = PH; const ctx = cv.getContext('2d'), shot = () => new Promise((res, rej) => cv.toBlob(async b => { if (!b) return rej(new Error('the page could not be made into a picture')); pages.push({ data: new Uint8Array(await b.arrayBuffer()), w: PW, h: PH }); res(); }, 'image/jpeg', 0.9));
      const I = impactStats(e), E = sg.ew || { cut: 0, fill: 0, per: [] }, M = S.model, D0 = cmpData('level'), b = e.base.stats, a = e.res.stats, vol = v => fN(v, 0) + ' m³';
      const padRows = S.pads.map((p, i) => { const Z = Core.padLevels(p), lo = Math.min(...Z), hi = Math.max(...Z), pr = E.per[i] || { cut: 0, fill: 0 }; return [p.name, haNum(Core.polyArea(p.pts)) + ', ' + (hi - lo < 0.0005 ? 'level ' + lo.toFixed(2) + ' m' : 'levels ' + lo.toFixed(2) + ' to ' + hi.toFixed(2) + ' m') + ', batters 1 in ' + p.bat + ', ' + fN(pr.cut, 0) + ' m³ cut, ' + fN(pr.fill, 0) + ' m³ fill']; });
      if (S.dsurf) padRows.unshift(['Design surface', S.dsurf.name + ': ' + haNum(S.dsurf.n * sg.dx * sg.dx) + ', ' + fN(S.dsurf.cut, 0) + ' m³ cut, ' + fN(S.dsurf.fill, 0) + ' m³ fill']); padRows.push(['All earthworks', fN(E.cut, 0) + ' m³ cut, ' + fN(E.fill, 0) + ' m³ fill (to the ground model, batters included)']);
      Maps.drawSummary(ctx, PW, PH, { u: PW / 1400, heading: 'FLOOD IMPACT OF THE EARTHWORKS – BEFORE AND AFTER', sub: D0.sub, sub2: D0.sub2, foot: D0.foot, cols: [
        [{ title: 'The site and the storm', rows: [['Site', S.srcName], ['Ground', S.site && S.src.fromSite ? groundName(S.site) : 'imported surface'], ['Model', fN(sg.nAct, 0) + ' cells of ' + sg.dx + ' m (' + haNum(sg.nAct * sg.dx * sg.dx) + ')'], ['Storm', e.name + ', ' + e.sub], ['Rain', fN(a.rainMm, 1) + ' mm; runoff ' + fN((a.rain - a.loss) / Math.max(1e-9, a.rain) * 100, 0) + '%'], ['Roughness and losses', 'n ' + M.n + '; ' + M.fi + '% impervious; pervious loss ' + M.ilP + ' mm then ' + M.clP + ' mm/h'], ['Buildings', sg.nBld ? fN(sg.nBld, 0) + ' as blocks ' + S.bldH + ' m high' : 'none'], ['Walls', S.walls.length ? String(S.walls.length) : 'none'], ['Pits and pipes', S.netPrep && S.netUse ? S.netName + ': ' + S.netPrep.pits.length + ' pits, ' + S.netPrep.pipes.length + ' pipes' : 'none in the run']] },
          { title: 'The earthworks', rows: padRows }],
        [{ title: 'Change in water level (afflux), off the earthworks', rows: [['Highest rise', I.maxUp >= 0.005 ? '+' + I.maxUp.toFixed(3) + ' m' + (I.at ? ' at E ' + I.at[0].toFixed(1) + ', N ' + I.at[1].toFixed(1) : '') : 'none'], ['Greatest fall', I.maxDown <= -0.005 ? I.maxDown.toFixed(3) + ' m' : 'none'], ['Rises 10 mm or more', haNum(I.a10)], ['Rises 50 mm or more', haNum(I.a50)], ['Rises 100 mm or more', haNum(I.a100)], ['Falls 10 mm or more', haNum(I.d10)], ['Ground newly wet', haNum(I.wetNew)], ['Ground no longer wet', haNum(I.wetGone)]] },
          { title: 'Before and after', rows: [['Peak depth', I.pk0.toFixed(2) + ' m before, ' + I.pk1.toFixed(2) + ' m after'], ['Peak speed', peakOf(e.base.maxV).toFixed(2) + ' m/s before, ' + peakOf(e.res.maxV).toFixed(2) + ' m/s after'], ['Wet ground (' + Maps.MIN_D * 1000 + ' mm or more)', haNum(I.w0) + ' before, ' + haNum(I.w1) + ' after'], ['Left at the edges', vol(b.out) + ' before, ' + vol(a.out) + ' after'], ['On the surface at the end', vol(b.store) + ' before, ' + vol(a.store) + ' after'], S.netPrep && S.netUse ? ['Into pits', vol(b.cap) + ' before, ' + vol(a.cap) + ' after'] : null, ['Volume balance', fN(Math.abs(b.err), 2) + ' m³ before, ' + fN(Math.abs(a.err), 2) + ' m³ after']].filter(Boolean) }]],
        notes: ['Each of the following pages shows one measure as its maximum over the storm: before (the existing ground), after (with the earthworks), and the change, after less before. Water level, depth, velocity and depth × velocity follow in turn.',
          'The two runs differ only in the earthworks: the same storm, losses, roughness, buildings, walls and pits and pipes. A rise in water level is afflux; blue is a fall, yellow to red a rise, and grey is within 10 mm (no change).',
          'Rises and falls are counted off the earthworks, on ground that has not changed, where the water is ' + Maps.MIN_D * 1000 + ' mm deep or more in either run. Where ground was dry before and is wet after, the rise is measured from the ground.',
          'Griddy is a rain-on-grid model for a first look at how a site behaves. Water reaching the edge of the model leaves it and nothing runs on from outside, so afflux near the edge, and any impact up or downstream of the model, is not shown. Check anything that matters in TUFLOW or HEC-RAS.'] });
      await shot();
      for (const q of ['level', 'depth', 'vel', 'dv']) { busy('Drawing the report: ' + Maps.CMP[q].name.toLowerCase() + '…'); await tickUI(); const D = cmpData(q); D.u = PW / 1400; Maps.drawSheet(ctx, PW, PH, D); await shot(); }
      download(Maps.pdfOfJpegs(pages, 1190.55, 841.89, 'Griddy before and after - ' + S.srcName), baseName() + '_' + evName(e) + '_before_and_after_' + TAG + '.pdf'); setStatus('The before and after report was saved: ' + pages.length + ' A3 pages (a summary, then water level, depth, velocity and D × V, each before, after and the change).');
    } catch (err) { setStatus('The report could not be made: ' + (err && err.message || err), 'err'); }
    HM.single = was[0]; HM.np = was[1]; HM.dirty = true; busy('');
  }
  function hmData() {
    if (HM.cmp && impactReady(cur())) return cmpData(HM.cq);
    const e = cur(), r = e && e.res, sg = S.sg, Q = Maps.QTY[HM.q], D = { sg, q: HM.q, pal: HM.pal, edges: HM.bands[HM.q], panels: [], shade: HM.shade, cint: 0, net: HM.net && S.netPrep ? S.netPrep : null, bld: S.bld && S.bldOn && sg.bld ? S.bld.list : null, walls: S.walls, single: false };
    D.heading = Q.title + ' (' + Q.unit + ') AT THE CRITICAL TIMES OF THE STORM'; D.sub = e ? 'Storm: ' + e.name + ', ' + e.sub + (e.kind === 'ifd' ? ' · ' + (/^arr/.test(e.pattern) ? 'ARR pattern ' + e.arrId : e.pattern === 'uniform' ? 'uniform' : 'nested burst') : '') : ''; D.sub2 = S.srcName + ' · ' + sg.dx + ' m cells';
    D.foot = STAMP + ' · rain on grid · a first look at how the site behaves, not a design model · ' + new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
    HM.np = 0; if (!r || r.status !== 'done') { D.empty = r ? 'The heat maps are drawn when the storm has finished (' + Math.round(r.t / r.tEnd * 100) + '% so far).' : 'Press Run to simulate this storm. Its heat maps are drawn here.'; return D; }
    let P = Maps.critical(e, r, { off: HM.off, custom: HM.custom }).panels; HM.np = P.length; if (HM.single >= P.length) HM.single = -1; if (HM.single >= 0) { P = [P[HM.single]]; D.single = true; }
    D.cint = HM.shade ? niceUp(O.cint * (D.single ? 1 : 2), [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100]) : 0;
    D.panels = P.map(p => { const src = p.max ? { max: true, maxH: r.maxH, maxV: r.maxV, maxDV: r.maxDV } : r.frames[p.i], f = Maps.field(sg, HM.q, src); return { title: p.max ? 'MAXIMUM' : fT(p.t), labels: p.max ? ['over the whole storm'] : p.labels, F: f.F, max: f.max, src, t: p.max ? null : p.t }; });
    D.storm = { stepMin: e.storm.stepMin, mm: e.storm.mm, tEnd: r.tEnd };
    if (D.single) D.heading = Q.title + ' (' + Q.unit + ') – ' + (P[0].max ? 'MAXIMUM OVER THE STORM' : P[0].labels[0].toUpperCase() + ', ' + fT(P[0].t));
    if (!D.panels.length) D.empty = 'Tick at least one time under Heat maps.'; return D;
  }
  function hmDraw() {
    HM.dirty = false; const wrap = $('mapWrap'), cv = $('mapCv'), w = Math.floor(wrap.clientWidth - 20), h = Math.floor(wrap.clientHeight - 12); if (w < 80 || h < 80 || !S.sg) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1); cv.style.width = w + 'px'; cv.style.height = h + 'px'; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const D = hmData(); D.u = dpr * clamp(w / 1250, 0.9, 1.3); HM.data = D; HM.rects = Maps.drawSheet(cv.getContext('2d'), cv.width, cv.height, D);
    $('mapPrev').hidden = $('mapNext').hidden = $('mapAll').hidden = !D.single; $('mapHint').textContent = D.single ? 'Click the map to go back to them all' : HM.np > 1 ? 'Click a map to enlarge it' : ''; $('mapTip').hidden = true;
  }
  function hmSave() {
    if (!S.sg) return; const e = cur(), sg = S.sg, D = hmData(), port = D.single && sg.W / sg.H < 0.8, cv = document.createElement('canvas'); cv.width = port ? 2121 : 3000; cv.height = port ? 3000 : 2121; D.u = port ? 2121 / 1000 : 3000 / 1400; busy('Drawing the sheet…');
    setTimeout(() => { try { Maps.drawSheet(cv.getContext('2d'), cv.width, cv.height, D); cv.toBlob(b => { busy(''); if (b) { download(b, baseName() + '_' + (e ? evName(e) : 'storm') + '_' + (D.cmp ? 'before_and_after_' + D.q : 'heat_map_' + HM.q) + (D.single ? '_' + D.panels[0].title.replace(/[^0-9A-Za-z]+/g, '') : '') + '_' + TAG + '.png'); setStatus('Heat map sheet saved as a picture (A3 ' + (port ? 'portrait' : 'landscape') + ', ' + cv.width + ' × ' + cv.height + ' px).'); } }, 'image/png'); } catch (err) { busy(''); setStatus('The sheet could not be drawn: ' + (err && err.message || err), 'err'); } }, 40);
  }
  function hmHover(ev) {
    const cv = $('mapCv'), tip = $('mapTip'), b = cv.getBoundingClientRect(), k = cv.width / Math.max(1, b.width), x = (ev.clientX - b.left) * k, y = (ev.clientY - b.top) * k, R = HM.rects.find(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h), D = HM.data; if (!R || !D) { tip.hidden = true; return null; }
    const sg = S.sg, i = clamp(Math.floor((x - R.x) / R.w * sg.W), 0, sg.W - 1), j = clamp(Math.floor((1 - (y - R.y) / R.h) * sg.H), 0, sg.H - 1), c = j * sg.W + i, p = D.panels[R.k], s = p.src; if (!sg.act[c]) { tip.hidden = true; return R; }
    if (D.cmp) { const F = D.cmp, lev = D.q === 'level', u = ' ' + D.Q.unit, f = (v, ok) => ok ? v.toFixed(lev ? 2 : 3) + u : 'dry', dv = F.diff[c]; tip.textContent = ''; tip.append(el('b', { text: D.Q.name }), '   E ' + (sg.x0 + i * sg.dx).toFixed(0) + '  N ' + (sg.y0 + j * sg.dx).toFixed(0) + (sg.pad && sg.pad[c] ? '   on the earthworks' : ''), el('br'), 'before ' + f(F.pre[c], !lev || F.m0[c]) + '  ·  after ' + f(F.post[c], !lev || F.m1[c]), el('br'), el('b', { text: 'change ' + (dv > 0 ? '+' : '') + dv.toFixed(3) + u })); tip.hidden = false;
      const wr = $('mapWrap').getBoundingClientRect(); tip.style.left = clamp(ev.clientX - wr.left + 14, 4, wr.width - tip.offsetWidth - 4) + 'px'; tip.style.top = clamp(ev.clientY - wr.top + 16, 4, wr.height - tip.offsetHeight - 4) + 'px'; return R; }
    let d, v, dv; if (s.max) { d = s.maxH[c]; v = s.maxV[c]; dv = s.maxDV ? s.maxDV[c] : 0; } else { d = s.h[c] / 1000; v = Math.hypot(s.u[c], s.v[c]) / 1000; dv = d * v; }
    tip.textContent = ''; tip.append(el('b', { text: p.title + (s.max ? ' over the storm' : '') }), '   ground ' + sg.zb[c].toFixed(2) + ' m', el('br'), 'depth ' + d.toFixed(3) + ' m  ·  ' + v.toFixed(2) + ' m/s  ·  D × V ' + dv.toFixed(3) + ' m²/s');
    if (D.net) { const np = D.net, mpp = sg.W * sg.dx / R.w, E = sg.x0 - sg.dx / 2 + (x - R.x) * mpp, Nn = sg.y0 - sg.dx / 2 + (1 - (y - R.y) / R.h) * sg.H * sg.dx; let hit = null, bd = 7 * k * mpp;   // a pit within 7 px of the pointer, or a pipe within 4
      for (const q of np.pits) { if (q.type === 'ND') continue; const dd = Math.hypot(q.x - E, q.y - Nn); if (dd < bd) { bd = dd; hit = { pit: q }; } }
      if (!hit) { bd = 4 * k * mpp; for (const q of np.pipes) { const a = np.pits[q.us], b2 = np.pits[q.ds], vx = b2.x - a.x, vy = b2.y - a.y, L2 = vx * vx + vy * vy || 1, t = clamp(((E - a.x) * vx + (Nn - a.y) * vy) / L2, 0, 1), dd = Math.hypot(E - a.x - t * vx, Nn - a.y - t * vy); if (dd < bd) { bd = dd; hit = { pipe: q }; } } }
      if (hit) { const rows = netRows(hit); tip.append(el('br'), el('b', { text: rows[0][0] }), '   ' + rows[0][1]); for (const r2 of rows.slice(1)) if (/^(Invert|Inverts|In the model|Full bore|Peak flow|Over the storm|Surcharge|Assumed)$/.test(r2[0])) tip.append(el('br'), r2[0] + ': ' + r2[1]); } }
    tip.hidden = false;
    const wr = $('mapWrap').getBoundingClientRect(); tip.style.left = clamp(ev.clientX - wr.left + 14, 4, wr.width - tip.offsetWidth - 4) + 'px'; tip.style.top = clamp(ev.clientY - wr.top + 16, 4, wr.height - tip.offsetHeight - 4) + 'px'; return R;
  }
  function hmStep(d) { if (HM.np < 1) return; HM.single = ((HM.single < 0 ? 0 : HM.single) + d + HM.np) % HM.np; HM.dirty = true; }
  function parseBands(txt) { const v = [...new Set(String(txt).split(/[\s,;]+/).map(Number).filter(x => isFinite(x) && x > 0))].sort((a, b) => a - b); return v.length >= 2 && v.length <= 12 ? v : null; }

  /* ================================================================ interface: rail and panes */
  const IC = { earth: '<path d="M2.500 17.500h4.500l3-6h5l3 6h3.500"/><path d="M2.500 20.500h19"/><path d="M12.500 3.500v4M10.500 5.500l2 2 2-2"/>', surface: '<path d="M2.5 17 9 8.5l4 5 3-3.5 5.5 7z"/><path d="M2.5 20.5h19"/>', network: '<rect x="3" y="4" width="6" height="6" rx="1"/><rect x="15" y="14" width="6" height="6" rx="1"/><path d="M6 10v4a3 3 0 003 3h6"/>', rain: '<path d="M7 15a4.5 4.5 0 01-.5-9 6 6 0 0111.5 1.5A3.8 3.8 0 0117.5 15"/><path d="M8.5 18l-1 3M12.5 18l-1 3M16.5 18l-1 3"/>', model: '<path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h12M20 17h0"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="18" cy="17" r="2"/>', results: '<path d="M4 20V4M4 20h16"/><path d="M7.5 16l4-5 3 2.5 4.5-7"/>', maps: '<rect x="3" y="4" width="13" height="16" rx="1"/><path d="M3 10c3-2 5 2 8 0s3-1 5-1M3 15c3-2 5 2 8 0s3-1 5-1"/><path d="M19 5h2M19 9h2M19 13h2M19 17h2"/>', about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.2"/>', view: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>' };
  const PANES = [['surface', 'Surface'], ['earth', 'Earthworks'], ['network', 'Network'], ['rain', 'Rainfall'], ['model', 'Model'], ['results', 'Results'], ['maps', 'Heat maps'], null, ['about', 'About']];
  function buildRail() { const rail = $('wsRail'), tabs = $('wsTabs'); rail.textContent = ''; tabs.textContent = '';
    for (const p of PANES) { if (!p) { rail.append(el('span', { class: 'wsRsp' }), el('span', { class: 'wsRsep' })); continue; } rail.append(el('button', { type: 'button', class: 'ib', 'data-p': p[0], title: p[1], html: svg(IC[p[0]]) + '<span class="rl">' + p[1] + '</span>', onclick: () => openPane(p[0]) })); tabs.append(el('button', { type: 'button', 'data-p': p[0], text: p[1], onclick: () => openPane(p[0]) })); }
    tabs.append(el('button', { type: 'button', 'data-p': 'view', text: 'View', onclick: () => openPane('view') })); }
  function openPane(k) { if (k === 'maps' && !HM.on && S.sg) hmSet(true); if (S.pane === k && !document.body.classList.contains('wsNoPanel') && !phone.matches) { document.body.classList.add('wsNoPanel'); View.V.dirty = true; return uiPane(); } S.pane = k; document.body.classList.remove('wsNoPanel'); uiPane(); View.V.dirty = true; }
  const sub = t => el('div', { class: 'wsSub', text: t });
  const kv = rows => el('table', { class: 'kv' }, rows.filter(Boolean).map(r => el('tr', null, [el('td', { text: r[0] }), el('td', { text: r[1] })])));
  const field = (label, input, wide) => el('div', { class: 'f' + (wide ? ' wide' : '') }, [el('label', { text: label }), input]);
  const num = (v, a, on) => { const i = el('input', Object.assign({ type: 'number', value: v }, a)); i.addEventListener('change', () => { let x = parseFloat(i.value); if (!isFinite(x)) x = v; if (a && a.min != null) x = Math.max(+a.min, x); if (a && a.max != null) x = Math.min(+a.max, x); i.value = x; on(x); }); return i; };
  const select = (opts, v, on, a) => { const s = el('select', a || null, opts.map(o => el('option', { value: o[0], text: o[1], selected: String(o[0]) === String(v) }))); s.addEventListener('change', () => on(s.value)); return s; };
  const big = (icon, title, text, on) => el('button', { type: 'button', class: 'stBig', onclick: on, html: svg(icon) }, el('span', null, [el('b', { text: title }), el('small', { text })]));
  const IMP = '<path d="M4 14v5a1 1 0 001 1h14a1 1 0 001-1v-5"/><path d="M12 14V3M7.5 7.5L12 3l4.5 4.5"/>', DL = '<path d="M4 14v5a1 1 0 001 1h14a1 1 0 001-1v-5"/><path d="M12 3v11M7.5 9.5L12 14l4.5-4.5"/>';
  const setModel = (k, v, why) => { S.model[k] = v; clearResults(why || 'The model settings changed'); uiAll(); };

  const paneFns = {
    surface(b) {
      b.append(sub('Ground surface'), big('<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500L21 21"/>', 'Search for a site', 'A Queensland address or lot on plan, on a full-screen map with the aerial, the contours and the lot boundaries: draw the area to simulate on it', openSearch),
        big(IMP, 'Import a surface or a project', 'GeoTIFF, ASCII grid (.asc), XYZ points, LandXML or DXF 3D-face TIN, or a Sandpit / Groundwork project', () => pickFiles('surface')));
      const g = S.src, sg = S.sg, site = g && g.fromSite ? S.site : null;
      if (site) { const ep = site.epoch; b.append(sub('Site'), kv([['Address', site.rec.address], site.subj.lotplan ? ['Lot on plan', site.subj.lotplan + (site.subj.area ? '  (' + haNum(+site.subj.area) + ')' : '')] : null, ['Ground', site.ground === 'dem' ? groundName(site) + (site.dem.survey && site.dem.survey.name ? ', ' + site.dem.survey.name.replace(/_/g, ' ') : '') : groundName(site) + ', ' + fN(site.cont.lines, 0) + ' lines'], 
          ['Aerial', site.aerialOk === false ? 'could not be fetched' : ep ? (ep.name || ep.year || 'survey') + (ep.res ? ', ' + ep.res + ' cm' : '') : 'latest available'], ['Simulation area', haNum(Site.ringArea(site.poly)) + ', ' + site.lots.length + ' lots in or touching it']]),
          el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn small', text: 'Draw the area again', title: 'Back to the full-screen map, to draw a different area to simulate', onclick: redrawArea }), el('button', { type: 'button', class: 'btn small', text: site.ground === 'dem' ? 'Build the ground from the contours instead' : 'Use the LiDAR ground model instead', title: site.ground === 'dem' ? 'As Groundwork does. A much bigger download, and nothing smaller than the contour interval shows' : 'The State\'s 1 m LiDAR levels, where it has them', onclick: otherGround })]),
          el('p', { class: 'hint', style: 'margin-top:2px', text: site.ground === 'dem' ? (site.dem.lidar || !site.dem.known ? 'The ground is the State\'s LiDAR ground model: bare earth, with the buildings and trees taken off, so roofs and walls do not turn the water. Kerbs and narrow drains are only partly in it at ' + site.dem.cell + ' m.' : 'The State has no LiDAR here, so the ground is the 30 m SRTM model: a broad shape only. Import a survey or design surface for anything finer.') + (site.dem.survey && site.dem.survey.year ? ' Flown ' + site.dem.survey.year + ': check for earthworks since.' : '')
            : 'The ground is interpolated between the ' + site.cont.interval + ' m contours, so it cannot show anything smaller than that: kerbs, low bunds, drains and buildings are not in it, and a hilltop or the floor of a hollow is left flat at its last contour.' + (site.demWhy ? ' (The LiDAR ground model could not be used: ' + site.demWhy + '.)' : '') })); }
      if (g) { b.append(kv([['File', S.srcName], ['Levels', fN(g.W, 0) + ' × ' + fN(g.H, 0) + ' at ' + +g.cx.toFixed(3) + ' m' + (g.tris ? ' (from ' + fN(g.tris, 0) + ' triangles)' : '')], ['Extent', fN(g.W * g.cx, 0) + ' × ' + fN(g.H * g.cy, 0) + ' m  (' + fN(g.W * g.cx * g.H * g.cy / 1e4, 2) + ' ha)'], ['Ground levels', fN(g.zmin, 2) + ' to ' + fN(g.zmax, 2) + ' m'], ['Coordinates', S.epsg ? 'EPSG:' + S.epsg : g.noGeo ? 'not georeferenced' : 'as in the file']]));
        if (S.surfaces.length > 1) b.append(el('div', { class: 'grid', style: 'margin-top:8px' }, field('Surface in the project', select(S.surfaces.map((s, i) => [i, s.name]), S.surfaces.indexOf(g), v => setSurface(S.surfaces[+v], S.srcName.split(' – ')[0] + ' – ' + S.surfaces[+v].name, true)), true)));
        const auto = autoDx(g), opts = [['auto', 'Auto (' + auto + ' m)']].concat([0.25, 0.5, 1, 2, 3, 4, 5, 10, 20, 25, 50].filter(c => c >= Math.min(g.cx, g.cy) * 0.5 && (g.W * g.cx / c) * (g.H * g.cy / c) <= 450000 && (g.W * g.cx / c) >= 3).map(c => [c, c + ' m  (' + fN((g.W * g.cx / c) * (g.H * g.cy / c), 0) + ' cells)']));
        b.append(sub('Simulation grid'), el('div', { class: 'grid' }, [field('Cell size', select(opts, S.cell, v => { S.cell = v; rebuildGrid(); })), field('Cells in use', el('input', { type: 'text', value: fN(sg.nAct, 0) + ' at ' + sg.dx + ' m', disabled: true }))]),
          el('p', { class: 'hint', text: 'Smaller cells show more detail and take longer: halving the cell size takes about eight times as long. Levels are averaged into each cell.' }));
        { const wk = surfWkid(), has = S.bld && S.bld.list.length; b.append(sub('Buildings'));
          if (has) b.append(el('div', { class: 'grid' }, [el('label', { class: 'chk wide' }, [el('input', { type: 'checkbox', checked: S.bldOn, onchange: ev => { S.bldOn = ev.target.checked; clearResults('The buildings were switched ' + (S.bldOn ? 'in' : 'out')); dressGrid(); uiAll(); } }), 'Buildings stand in the way of the flow']),
            field('Building height (m)', num(S.bldH, { min: 0.5, max: 30, step: 0.5 }, v => { S.bldH = v; clearResults('The building height changed'); dressGrid(); uiAll(); })), field('On the model', el('input', { type: 'text', disabled: true, value: S.bldOn ? fN(sg.nBld, 0) + ' buildings, ' + haNum(sg.nBldCells * sg.dx * sg.dx) : 'switched out' }))]));
          if (S.bldBusy) b.append(el('div', { class: 'note', text: 'Fetching the building outlines…' })); else if (S.bldMsg) b.append(el('div', { class: 'note', text: S.bldMsg }));
          if (wk && !S.bldBusy) b.append(el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn small', text: has ? 'Fetch the building outlines again' : 'Get the building outlines', onclick: () => fetchBuildings(false) })));
          b.append(el('p', { class: 'hint', text: has ? 'The outlines are the Queensland Government\'s, traced from LiDAR. Every cell whose middle is inside one is lifted by the building height: the flow has to go round, and the rain that lands on a roof runs off its edges onto the ground beside it. A gap between two buildings narrower than a cell may close or stay open, depending on where the cells fall.' : wk ? 'Building outlines traced from LiDAR by the Queensland Government, stood on the model as blocks 3 m high that the flow has to go round. A searched site gets them by itself.' : 'Building outlines need a surface in MGA coordinates (a searched site, or a file that says its zone).' }));
          b.append(sub('Walls'), el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn small', text: 'Draw a wall', title: 'Click along the line of the wall on the model; double-click to finish', onclick: wallStart }), S.walls.length > 1 ? el('button', { type: 'button', class: 'btn small', text: 'Remove all walls', onclick: () => removeWall(null) }) : null]));
          if (S.walls.length) b.append(el('table', { class: 'tbl' }, S.walls.map((w, i) => el('tr', null, [el('td', { text: 'Wall ' + (i + 1) }), el('td', { text: fN(wallLen(w), 1) + ' m' }), el('td', { style: 'text-align:right' }, el('button', { type: 'button', class: 'btn small', text: 'Remove', onclick: () => removeWall(i) }))]))));
          b.append(el('p', { class: 'hint', text: 'A wall is a line no water crosses, however deep it gets: a solid fence, a retaining wall, a levee, a noise barrier. It takes up no room of its own. Leave a gap between two walls where water can get through.' })); }
        const exL = el('label', { text: 'Vertical exaggeration  ' + S.ex + '×' }), exI = el('input', { type: 'range', min: 1, max: 10, step: 0.5, value: S.ex }); exI.addEventListener('input', () => { S.ex = +exI.value; S.exAuto = false; exL.textContent = 'Vertical exaggeration  ' + S.ex + '×'; View.setEx(S.ex); labelsDirty = true; });
        const terr = el('div', { class: 'seg' }, [['clay', 'Plain'], ['tint', 'Tinted'], ['aerial', 'Aerial']].map(o => el('button', { type: 'button', class: O.terrain === o[0] ? 'on' : '', text: o[1], onclick: () => { if (o[0] === 'aerial' && !View.V.aerial) return loadAerial(); O.terrain = o[0]; View.V.dirty = true; uiPane(); } })));
        b.append(sub('Look'), el('div', { class: 'grid' }, [el('div', { class: 'f wide' }, [exL, exI]), el('div', { class: 'f wide' }, [el('label', { text: 'Ground' }), terr]),
          el('label', { class: 'chk' }, [el('input', { type: 'checkbox', checked: O.contours, onchange: ev => { O.contours = ev.target.checked; View.V.dirty = true; } }), 'Contours']), field('Contour interval', select([0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50].map(c => [c, c + ' m']), O.cint, v => { O.cint = +v; S.cintSet = +v; View.V.dirty = true; }))]));
        if (site) b.append(el('label', { class: 'chk', style: 'margin-top:8px' }, [el('input', { type: 'checkbox', checked: O.lots, onchange: ev => { O.lots = ev.target.checked; labelsDirty = true; } }), 'Lot boundaries']));
        if (!S.epsg) b.append(el('div', { class: 'grid', style: 'margin-top:8px' }, [field('For the aerial: datum', select([['20', 'GDA2020'], ['94', 'GDA94']], S.datum, v => { S.datum = v; })), field('MGA zone', select([54, 55, 56].map(z => [z, 'Zone ' + z]), S.zone, v => { S.zone = +v; }))]));
        b.append(el('p', { class: 'hint', text: 'Aerial lays the Queensland Government aerial photo on the surface. It needs an internet connection and a surface in MGA coordinates.' }));
      } else b.append(el('p', { class: 'hint', text: 'A surface is the only thing Griddy needs. Everything else has a starting value you can change.' }));
      b.append(sub('Demonstration'), big('<path d="M2.5 18 9 9l4 5 3-3.5 5.5 7.5z"/><path d="M15 4.5v3M18.5 5.5v3M11.5 5v2.5"/>', 'Load the demonstration catchment', 'A hillside, a road embankment with a culvert, three inlet pits and a basin', loadDemo));
    },
    earth(b) {
      const sg = S.sg, e = cur(); b.append(sub('Earthworks'));
      if (!sg) { b.append(el('p', { class: 'hint', text: 'Search for a site or import a surface first. Then draw a pad on it, or bring one in, and see what it does to the flood.' })); return; }
      b.append(big('<path d="M4 17l4-9h8l4 9z"/><path d="M8 8l1.500-3h5L16 8"/>', 'Draw a pad', 'Click each corner on the model, then double-click. As in Sandpit it starts flat at the existing level in its middle, with batters out to the ground: set its level, the level of any corner and the batter slope below', padStart),
        big(IMP, 'Import pads or a design surface', 'A Sandpit or Groundwork project (its earthworks pads), or a design surface as LandXML, DXF 3D faces, GeoTIFF, .asc or XYZ', () => pickFiles('pad')));
      const has = S.pads.length || S.dsurf, E = sg.ew;
      b.append(el('div', { class: 'grid', style: 'margin-top:4px' }, [field('Batter for new pads, 1 in', num(S.padBat, { min: 0.2, max: 50, step: 0.5 }, v => { S.padBat = v; })), has ? el('label', { class: 'chk', style: 'align-self:end;padding-bottom:8px' }, [el('input', { type: 'checkbox', checked: S.padsOn, onchange: ev => { S.padsOn = ev.target.checked; earthChanged('The earthworks were switched ' + (S.padsOn ? 'in' : 'out')); } }), 'Built']) : null]));
      if (!has) { b.append(el('p', { class: 'hint', text: 'A pad is new ground: water runs over it and round it as it would once it is built. Run the storm before and after to see what it does to the flood, and save the maps of both and of the change as a report.' })); return; }
      if (S.dsurf) b.append(sub('Design surface'), kv([['File', S.dsurf.name], ['Over the model', S.padsOn ? haNum((S.dsurf.n || 0) * sg.dx * sg.dx) : 'switched out'], S.padsOn ? ['Cut and fill', fN(S.dsurf.cut, 0) + ' m³ cut, ' + fN(S.dsurf.fill, 0) + ' m³ fill'] : null]), el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn small', text: 'Remove the design surface', onclick: () => { S.dsurf = null; earthChanged('The design surface was removed'); } })));
      S.pads.forEach((p, i) => { const Z = Core.padLevels(p), mean = Z.reduce((a, v) => a + v, 0) / Z.length, flat = Math.max(...Z) - Math.min(...Z) < 0.0005, per = E && E.per[i], set = fn => { p.z = fn(Core.padLevels(p)).map(v => Math.round(v * 1000) / 1000); earthChanged(); };
        b.append(sub(p.name + '  ·  ' + haNum(Core.polyArea(p.pts))), el('div', { class: 'grid' }, [field(flat ? 'Level (m)' : 'Mean level (m): moves the whole pad', num(+mean.toFixed(3), { step: 0.05 }, v => set(zz => flat ? zz.map(() => v) : zz.map(z => z + (v - mean))))), field('Batters, 1 in', num(p.bat, { min: 0.2, max: 50, step: 0.5 }, v => { p.bat = v; earthChanged(); }))]),
          el('div', { class: 'padCn' }, Z.map((z, c) => el('label', null, [el('i', { text: String(c + 1) }), num(+z.toFixed(3), { step: 0.05, title: 'Level at corner ' + (c + 1) }, v => set(zz => { zz[c] = v; return zz; }))]))),
          per && S.padsOn ? el('p', { class: 'hint', style: 'margin:6px 0 0', text: fN(per.cut, 0) + ' m³ of cut and ' + fN(per.fill, 0) + ' m³ of fill, batters included (to the ground model, bank volumes).' }) : null,
          el('div', { class: 'btns' }, [flat ? null : el('button', { type: 'button', class: 'btn small', text: 'One level for all of it', onclick: () => set(zz => zz.map(() => mean)) }), el('button', { type: 'button', class: 'btn small', text: 'Remove', onclick: () => { S.pads.splice(i, 1); earthChanged('A pad was removed'); } })])); });
      if (E && S.padsOn && (S.pads.length > 1 || (S.pads.length && S.dsurf))) b.append(kv([['All the earthworks', fN(E.cut, 0) + ' m³ cut, ' + fN(E.fill, 0) + ' m³ fill, net ' + fN(Math.abs(E.fill - E.cut), 0) + ' m³ ' + (E.fill >= E.cut ? 'fill' : 'cut')]]));
      b.append(el('p', { class: 'hint', text: 'The numbers on the model are the corners. Type a level at a corner to tilt the pad; the surface between corners is flat in triangles, as in Sandpit. Retaining walls and feature lines are not drawn here: bring those in as a design surface.' }));
      // before and after
      const ok = impactReady(e), I = ok ? impactStats(e) : null, busyNow = RUN.ev === e && (e.res && e.res.pre || RUN.impact);
      b.append(sub('Before and after'), el('p', { class: 'stIntro', text: 'Runs the selected storm twice: on the existing ground, then with the earthworks. Everything else stays the same, so the difference is what the earthworks do.' }),
        el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn' + (ok ? '' : ' primary'), text: busyNow ? 'Running…' : ok ? 'Run before and after again' : 'Run before and after', disabled: busyNow || !sg.pad, onclick: runImpact }), ok ? el('button', { type: 'button', class: 'btn primary', text: 'Show the maps', onclick: () => { HM.cmp = true; HM.single = -1; hmSet(true); S.pane = 'maps'; uiPane(); } }) : null, ok ? el('button', { type: 'button', class: 'btn', html: svg(DL) + '<span>Save the report (.pdf)</span>', title: 'Before, after and change maps of water level, depth, velocity and D × V, with a summary page', onclick: impactReport }) : null]));
      if (!sg.pad) b.append(el('div', { class: 'note', text: 'The earthworks are switched out: tick Built to run a before and after.' }));
      else if (I) b.append(kv([['Storm', e.name + ', ' + e.sub.split(' · ')[0]], ['Highest rise in water level', I.maxUp >= 0.005 ? '+' + fN(I.maxUp, 3) + ' m' + (I.at ? '  at E ' + I.at[0].toFixed(0) + ', N ' + I.at[1].toFixed(0) : '') : 'none'], ['Greatest fall', I.maxDown <= -0.005 ? fN(I.maxDown, 3) + ' m' : 'none'], ['Rises 10 mm or more', haNum(I.a10)], ['Rises 50 mm or more', haNum(I.a50)], ['Rises 100 mm or more', haNum(I.a100)], ['Falls 10 mm or more', haNum(I.d10)], ['Newly wet', haNum(I.wetNew)], ['No longer wet', haNum(I.wetGone)], ['Peak depth', fN(I.pk0, 2) + ' m before, ' + fN(I.pk1, 2) + ' m after']]),
        el('p', { class: 'hint', text: 'Rises and falls are counted off the earthworks, on ground that has not changed, where the water is ' + Maps.MIN_D * 1000 + ' mm deep or more in either run.' }));
      else if (e && e.base && !ok) b.append(el('div', { class: 'note', text: 'The earthworks changed since the last run. The before run still stands: press Run (or Run before and after again) for the new after.' }));
    },
    network(b) {
      const wk = S.sg ? surfWkid() : 0, np = S.netPrep, net = S.net, I = S.netInfo;
      b.append(sub('Pits and pipes'));
      if (wk) b.append(big('<path d="M4 7h4v4H4zM16 13h4v4h-4zM8 9h5v6h3"/><path d="M12 3v3M10.500 4.500L12 6l1.500-1.500"/>', I ? 'Build the council network again' : 'Build the network from council open data', 'The council\'s mapped stormwater pits and pipes over the model, joined into a network: recorded invert levels and pit types first, the gaps filled in and listed', () => fetchCouncil(false)));
      b.append(big(IMP, 'Import a pit and pipe network', 'A Sandpit project (.spt), a Groundwork project, or a LandXML pipe network (as Sandpit, Civil 3D and 12d export)', () => pickFiles('net')));
      if (S.netBusy) b.append(el('div', { class: 'note', text: 'Fetching the council\'s pits and pipes…' })); else if (S.netMsg) b.append(el('div', { class: 'note', text: S.netMsg }));
      if (!net) { b.append(el('p', { class: 'hint', text: 'Without a network all the runoff stays on the surface. With one, inlet pits take water from the cell they sit in, the pipes carry it on up to their capacity, and it comes out at the outlets.' + (wk ? ' A searched site gets the council\'s network by itself, where the council publishes one (Brisbane, Moreton Bay, Logan, Redland, Toowoomba, Noosa, Sunshine Coast and Gold Coast).' : '') })); return; }
      if (!np) { b.append(kv([['File', S.netName], ['Pits', String(net.pits.length)], ['Pipes', String(net.pipes.length)]]), el('div', { class: 'note', text: 'Import a surface to place this network on.' })); return; }
      const on = np.pits.filter(p => p.cell >= 0).length, inl = np.pits.filter(p => p.inlet).length, outs = np.pits.filter(p => p.terminal && p.inn.length).length, ass = np.pipes.filter(q => q.assumed).length;
      b.append(el('label', { class: 'chk', style: 'margin:2px 0 10px' }, [el('input', { type: 'checkbox', checked: S.netUse, onchange: ev => { S.netUse = ev.target.checked; clearResults('The network was switched ' + (S.netUse ? 'in' : 'out')); uiAll(); } }), 'Use the network\'s capacity in the simulation']));
      if (!S.netUse) b.append(el('div', { class: 'note', text: 'The network is drawn but switched out: the pits take no water, so all the runoff stays on the surface.' }));
      b.append(kv([[I ? 'Source' : 'File', S.netName], ['Pits', np.pits.length + '  (' + inl + ' take water in)'], ['Pipes', String(np.pipes.length)], ['Outlets', String(outs)]]));
      if (on < np.pits.length) b.append(el('div', { class: 'note' + (on ? '' : ' err'), text: on ? (np.pits.length - on) + ' of the pits are outside the surface: they take no water in, and flow reaching them leaves the model.' : 'None of the pits is on the surface. Check that the surface and the network use the same coordinates.' }));
      if (ass) b.append(el('div', { class: 'note', text: ass + ' pipe' + (ass > 1 ? 's have' : ' has') + ' no invert levels in the file: 0.6 m of cover and at least 0.5% grade were assumed.' }));
      if (I) { const N = I.n, L = [], pl = (n, one, many) => fN(n, 0) + ' ' + (n === 1 ? one : many);
        L.push('Read from ' + I.by.join(' and ') + ': ' + pl(N.pipesRead || 0, 'pipe', 'pipes') + ' and ' + pl(N.pitsRead || 0, 'pit', 'pits') + (I.roof ? ' (' + pl(I.roof, 'roof water line or inlet was', 'roof water lines and inlets were') + ' left out)' : '') + '. Built: ' + pl(I.inlets, 'inlet', 'inlets') + ', ' + pl(I.manholes, 'manhole', 'manholes') + ', ' + pl(I.headwalls, 'headwall or open end', 'headwalls and open ends') + ' and ' + pl(I.joints, 'joint', 'joints') + '.');
        if (N.levelsAssumed) L.push(pl(N.levelsAssumed, 'pipe has', 'pipes have') + ' an invert that is not recorded, or that cannot be right against the ground: the pit\'s own invert was used where it has one, otherwise 0.6 m of cover, no higher than the pipes coming in, falling at 0.5% or more.');
        if (N.sizeAssumed) L.push(pl(N.sizeAssumed, 'pipe has', 'pipes have') + ' no usable size recorded (a gully connection is often down as 100 mm): gully connections were taken as 375 mm, other pipes as the largest pipe coming in.');
        if (N.endsSwapped) L.push(pl(N.endsSwapped, 'pipe has', 'pipes have') + ' their upstream and downstream inverts recorded against the opposite ends of the line as drawn: each was laid the way that agrees with the ground and with the pipes it joins.');
        if (N.dirInlet || N.dirDrawn || N.dirGround || N.dirNetwork) L.push('Flow direction, where no fall is recorded: ' + [N.dirInlet ? pl(N.dirInlet, 'pipe runs', 'pipes run') + ' away from the inlet at one end' : '', N.dirDrawn ? pl(N.dirDrawn, 'runs', 'run') + ' the way the line was drawn' : '', N.dirGround ? pl(N.dirGround, 'follows', 'follow') + ' the fall of the ground' : '', N.dirNetwork ? pl(N.dirNetwork, 'was', 'were') + ' turned round so that every pit has one way out' : ''].filter(Boolean).join('; ') + '. The rest follow their recorded inverts.');
        if (N.folded) L.push(pl(N.folded, 'pipe runs', 'pipes run') + ' beside another of a different size (or is a second way out of the same pit that leaves the area): its capacity was added to the other pipe, marked + below.');
        if (N.deadEnd) L.push(pl(N.deadEnd, 'manhole has', 'manholes have') + ' pipes coming in and none going out in the data: what reaches them leaves the model.');
        if (N.lintelAssumed || N.grateAssumed) L.push([N.lintelAssumed ? pl(N.lintelAssumed, 'kerb inlet has', 'kerb inlets have') + ' no lintel length recorded (2.4 m used)' : '', N.grateAssumed ? pl(N.grateAssumed, 'grated inlet has', 'grated inlets have') + ' no grate size recorded (900 × 600 used)' : ''].filter(Boolean).join('; ') + '.');
        if (N.typeAssumed) L.push(pl(N.typeAssumed, 'structure is', 'structures are') + ' of a kind the data does not name: taken as sealed.');
        if (N.outletsAssumed || N.mouthsAssumed) L.push('Where a pipe comes to the surface with no pit recorded: ' + [N.outletsAssumed ? pl(N.outletsAssumed, 'end was', 'ends were') + ' taken as an outlet that puts the water back on the surface there' : '', N.mouthsAssumed ? pl(N.mouthsAssumed, 'start of a large pipe was', 'starts of large pipes were') + ' taken as a culvert mouth that takes water in' : ''].filter(Boolean).join('; ') + '.');
        if (N.endsBlind || N.startsBlind) L.push('Where a pipe stops underground with no pit recorded, the network most likely carries on unmapped: ' + [N.endsBlind ? pl(N.endsBlind, 'such end takes', 'such ends take') + ' what it carries out of the model' : '', N.startsBlind ? pl(N.startsBlind, 'such start lets', 'such starts let') + ' nothing in' : ''].filter(Boolean).join('; ') + '.');
        if (N.leaves || N.comesIn) L.push([N.leaves ? pl(N.leaves, 'line leaves', 'lines leave') + ' the area: what it carries leaves the model' : '', N.comesIn ? pl(N.comesIn, 'line comes', 'lines come') + ' in from outside and bring no water with them, so the pipes they join have more room here than in a real storm' : ''].filter(Boolean).join('; ') + '.');
        if (N.loose) L.push(pl(N.loose, 'inlet has', 'inlets have') + ' no pipe recorded: what they take leaves the model.');
        if (N.tees) L.push(pl(N.tees, 'pipe joins', 'pipes join') + ' the run of another pipe with no pit recorded: joined there.');
        for (const t of I.notes || []) L.push(t); if (I.cut) L.push('The council sent only part of its network for an area this big: draw a smaller one.'); for (const f of I.failed || []) L.push(f.by + ': ' + (f.all ? 'no answer' : 'one of its layers did not answer') + ' (' + f.why + '), so part of the network may be missing.');
        b.append(sub('Built from council open data'), el('ul', { class: 'assum' }, L.map(t => el('li', { text: t }))), el('p', { class: 'hint', text: 'A council maps its assets; it does not vouch for every level and size. Treat this as a first pass at the capacity in the ground: values marked * below were filled in or guessed, and what a council has not mapped is not here at all.' })); }
      b.append(sub('How the network behaves'), el('div', { class: 'grid' }, [field('Grated inlet blockage (%)', num(S.model.blockage, { min: 0, max: 95, step: 5 }, v => setModel('blockage', v, 'The network settings changed'))), field('Pit loss factor Ku', num(S.model.ku, { min: 0, max: 10, step: 0.1 }, v => setModel('ku', v, 'The network settings changed'))),
        field('Outlets', select([['auto', 'Headwalls discharge onto the surface; other ends leave the model'], ['surface', 'Every outlet discharges onto the surface'], ['leave', 'Every outlet leaves the model']], S.model.outlets, v => { S.model.outlets = v; clearResults('The network settings changed'); prepNetwork(); uiAll(); }), true)]));
      const MAXR = 250, AS = { type: 'kind of pit', lintel: 'lintel length', grate: 'grate size', outlet: 'that it is an outlet', inlet: 'that it is a culvert mouth', size: 'size', us: 'upstream invert', ds: 'downstream invert', direction: 'flow direction', twin: 'carries the capacity of a second pipe beside it' }, why = a => a ? 'Assumed: ' + a.split(',').map(k => AS[k] || k).join(', ') : '';
      const sizeOf = q => (q.nb > 1 ? q.nb + ' × ' : '') + (q.w ? q.w + ' × ' + q.dia : String(q.dia)) + (q.xk > 1 ? ' +' : '');
      const t1 = el('table', { class: 'tbl' }, [el('tr', null, ['Pit', 'Type', 'Level', 'Takes water'].map(h => el('th', { text: h })))].concat(np.pits.slice(0, MAXR).map(p => el('tr', { title: [p.what, why(p.as)].filter(Boolean).join('\n') }, [el('td', { text: p.name }), el('td', { text: p.type + (p.size ? ' ' + String(p.size).replace(' lintel', '') : '') + (p.as ? ' *' : '') }), el('td', { text: p.zs === p.zs ? p.zs.toFixed(2) : '–' }), el('td', { class: p.cell < 0 ? 'w' : '', text: p.cell < 0 ? 'off surface' : p.inlet ? 'yes' : p.terminal ? (p.toSurface ? 'outlet' : 'leaves') : 'sealed' })]))));
      const t2 = el('table', { class: 'tbl' }, [el('tr', null, ['Pipe', 'Size', 'Grade', 'Full bore'].map(h => el('th', { text: h })))].concat(np.pipes.slice(0, MAXR).map(q => el('tr', { class: 'lnk', onclick: () => openLong(q), title: [q.name, why(q.as), 'Click for the long section of this line'].filter(Boolean).join('\n') }, [el('td', { text: np.pits[q.us].name + ' → ' + np.pits[q.ds].name }), el('td', { text: sizeOf(q) + (/size/.test(q.as) ? ' *' : '') }), el('td', { class: q.S <= 0 ? 'w' : '', text: (q.S * 100).toFixed(2) + '%' + (/us|ds/.test(q.as) ? ' *' : '') }), el('td', { text: fQ(q.Qfull) })]))));
      const more = (n, what) => n > MAXR ? el('p', { class: 'hint', text: 'The first ' + MAXR + ' of ' + fN(n, 0) + ' ' + what + '. The results file lists them all.' }) : null;
      b.append(sub('Pits'), t1, more(np.pits.length, 'pits'), sub('Pipes'), t2, more(np.pipes.length, 'pipes'), I ? el('p', { class: 'hint', text: '* filled in or guessed. Rest the pointer on a row, or on the pit or pipe in the view, to see which value and the council\'s own description of the asset.' }) : null, el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn small', text: 'Remove the network', onclick: () => { S.net = null; S.netName = ''; S.netInfo = null; clearResults('The network was removed'); dressGrid(); prepNetwork(); uiAll(); } })));
    },
    rain(b) {
      const ifd = S.ifd; b.append(sub('Design rainfall'), kv([['IFD table', ifdLabel()], !ifd.builtIn && ifd.lat != null && ifd.lon != null ? ['Place', fLL(ifd.lat) + ', ' + fLL(ifd.lon)] : null, ['Durations', Core.durLabel(ifd.durs[0]) + ' to ' + Core.durLabel(ifd.durs[ifd.durs.length - 1])], S.arr.length ? ['ARR patterns', S.arr.length + ' from ' + S.arrName] : null]),
        el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn small', text: 'Import IFD table', title: 'The CSV from the BoM design rainfall page, or the results saved from the ARR Data Hub (.txt or .json), for another site', onclick: () => pickFiles('ifd') }), el('button', { type: 'button', class: 'btn small', text: 'Import ARR patterns', title: 'The …_Increments.csv temporal patterns file from the ARR Data Hub', onclick: () => pickFiles('rain') }), el('button', { type: 'button', class: 'btn small', text: 'Import a storm', title: 'A recorded or custom storm: CSV of time and rainfall depth (mm) or intensity (mm/h)', onclick: () => pickFiles('rain') }),
          !ifd.builtIn ? el('button', { type: 'button', class: 'btn small', text: 'Back to Brisbane', onclick: () => setIfd(Core.BRIS_IFD, 'Brisbane CBD') }) : null]));
      {   // the IFD tables for a place, straight from the ARR Data Hub
        const L = locNow(), H = S.hub, setLoc = (k, v) => { const c = locNow(); S.loc = { lat: c.lat, lon: c.lon }; S.loc[k] = v; uiPane(); };
        b.append(sub('IFD for a location'), el('div', { class: 'grid' }, [field('Latitude', num(L.lat, { id: 'hubLat', min: -44.5, max: -9, step: 0.0001, title: 'Decimal degrees: south is negative' }, v => setLoc('lat', v))), field('Longitude', num(L.lon, { id: 'hubLon', min: 110, max: 155, step: 0.0001, title: 'Decimal degrees' }, v => setLoc('lon', v)))]),
          el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn small primary', id: 'hubGet', text: 'Get the IFD from the ARR Data Hub', title: 'Asks the ARR Data Hub (data.arr-software.org) for the IFD depth tables at this place. Needs an internet connection.', onclick: hubFetch }),
            S.loc && siteLL() ? el('button', { type: 'button', class: 'btn small', text: 'Use the surface', title: 'Go back to the middle of the surface', onclick: () => { S.loc = null; uiPane(); } }) : null]));
        if (H) { b.append(field('Data Hub table · 1 hour, 1% AEP depth', select(H.tables.map(t => [t.name, t.name + ' – ' + fN(Core.arrIfdAt(t, 60, 1), 1) + ' mm']), S.hubSel, v => { hubUse(v); uiAll(); }, { id: 'hubSel', title: 'Each table with its 1 hour, 1% AEP depth' }), true));
          const t = H.tables.find(x => x.name === S.hubSel); if (t) b.append(el('p', { class: 'hint', id: 'hubNote', text: Core.arrIfdNote(t) + '. The Data Hub tables start at 5 minutes. Check which table the council or the job asks for.' })); }
        else b.append(el('p', { class: 'hint', text: (L.from === 'surface' ? 'The middle of the surface.' : L.from === 'typed' ? 'The place you typed in.' : L.from === 'ifd' ? 'Where the IFD table in use is from.' : 'Brisbane CBD, until a surface in MGA coordinates is loaded or you type a place (decimal degrees, south is negative).') + ' The Data Hub gives its default table for the place and each dataset behind it (BoM 2016, and QRA SEQ 2025 in south-east Queensland): you choose which to use.' }));
        if (S.hubErr) b.append(el('div', { class: 'note', id: 'hubErr' }, ['The Data Hub could not be reached from this page (' + S.hubErr.why + '). ', el('a', { href: S.hubErr.url, target: '_blank', rel: 'noopener', style: 'color:inherit;font-weight:600', text: 'Open its IFD results in a new tab ↗' }), ', save that page as a text file (Ctrl + S), then press Import IFD table: every table in it is read.']));
      }
      b.append(sub('Storm events'));
      S.events.forEach((e, i) => b.append(el('div', { class: 'evRow' + (i === S.cur ? ' on' : ''), onclick: () => selectEvent(i) }, [el('span', { class: 'n', text: String(i + 1) }), el('span', { class: 't' }, [el('b', { text: e.name }), el('small', { text: e.sub + (e.res && e.res.status === 'done' ? ' · simulated' : '') })]), S.events.length > 1 ? el('button', { type: 'button', class: 'x', title: 'Remove this storm event', text: '×', onclick: ev => { ev.stopPropagation(); if (RUN.ev === e) stopRun(true); S.events.splice(i, 1); S.cur = Math.min(S.cur, S.events.length - 1); DISP.dirty = true; uiAll(); } }) : null])));
      b.append(el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn small', text: '+ Add a storm event', onclick: addEventClick })));
      const e = cur(); if (!e) return; b.append(sub('Selected storm'));
      if (e.kind === 'ifd') {
        const pats = PATTERNS.slice(), band = Core.arrBand(e.aep), ap = S.arr.filter(p => p.dur === e.dur && p.band === band); ap.forEach((p, i) => pats.push(['arr' + p.id, 'ARR pattern ' + (i + 1) + ' (' + band + ', no. ' + p.id + ')']));
        const ch = (k, v) => { if (RUN.ev === e) stopRun(true); e[k] = v; e.res = null; refreshStorm(e); DISP.dirty = true; uiAll(); };
        b.append(el('div', { class: 'grid' }, [field('AEP', select(ifd.aeps.map(a => [a, Core.aepLabel(a)]), e.aep, v => ch('aep', +v))), field('Duration', select(ifd.durs.filter(d => d >= 5 && d <= 720).map(d => [d, Core.durLabel(d)]), e.dur, v => ch('dur', +v))),
          field('Pattern', select(pats, e.pattern === 'arr' ? 'arr' + e.arrId : e.pattern, v => { if (/^arr\d/.test(v)) { e.arrId = +v.slice(3); ch('pattern', 'arr'); } else ch('pattern', v); }), true), field('Rainfall uplift (%)', num(e.uplift, { min: -50, max: 200, step: 1 }, v => ch('uplift', v))), field('Total depth', el('input', { type: 'text', disabled: true, value: fN(e.storm.total, 1) + ' mm' }))]));
        if (S.arr.length && !ap.length) b.append(el('p', { class: 'hint', text: 'The ARR patterns file has no ' + band + ' pattern for ' + Core.durLabel(e.dur) + '.' }));
      }
      const chb = el('div', { class: 'chart', style: 'height:120px' }), cv = el('canvas', { id: 'rainCv' }); chb.append(cv); b.append(el('div', { class: 'chartT' }, [el('span', { text: 'Rainfall intensity (mm/h)' }), el('i', { text: 'peak ' + fN(e.storm.peakI, 0) + ' mm/h in ' + e.storm.stepMin + ' min' })]), chb);
      let geo = null; requestAnimationFrame(() => { geo = drawHyeto(cv, e, null, true); });
      hoverTip(chb, cv, x => { if (!geo) return ''; const t = (x - geo.pl) / geo.W * geo.tEnd / 60, k = Math.floor(t / geo.st.stepMin); if (k < 0 || k >= geo.st.mm.length) return ''; return k * geo.st.stepMin + '–' + (k + 1) * geo.st.stepMin + ' min:  ' + geo.st.mm[k].toFixed(1) + ' mm  (' + (geo.st.mm[k] / geo.st.stepMin * 60).toFixed(0) + ' mm/h)'; });
      b.append(el('p', { class: 'hint', text: e.kind === 'file' ? 'A storm read from a file. The simulation runs on for the time set under Model after the rain stops.' : /^arr/.test(e.pattern) ? 'An ARR 2019 ensemble temporal pattern from the Data Hub file, scaled to the IFD depth.' : e.pattern === 'uniform' ? 'The IFD depth spread evenly over the duration.' : 'A nested burst holds the IFD depth of every shorter duration inside the storm (alternating blocks), so it is on the severe side. For design, import the ARR temporal patterns and run the ensemble.' }));
    },
    model(b) {
      const M = S.model;
      b.append(sub('Ground'), el('div', { class: 'grid' }, [field("Manning's n", num(M.n, { min: 0.01, max: 0.3, step: 0.005 }, v => setModel('n', v))), field('Impervious (%)', num(M.fi, { min: 0, max: 100, step: 5 }, v => setModel('fi', v)))]),
        sub('Losses'), el('div', { class: 'grid three' }, [field('Pervious IL (mm)', num(M.ilP, { min: 0, max: 200, step: 1 }, v => setModel('ilP', v))), field('Pervious CL (mm/h)', num(M.clP, { min: 0, max: 50, step: 0.5 }, v => setModel('clP', v))), field('Impervious IL (mm)', num(M.ilI, { min: 0, max: 20, step: 0.5 }, v => setModel('ilI', v)))]),
        el('p', { class: 'hint', text: 'Initial loss then continuing loss, as in ARR and DRAINS, applied to the rain before it lands. One roughness and one mix of pervious and impervious ground cover the whole surface.' }),
        sub('Edges of the surface'), el('div', { class: 'grid' }, [el('label', { class: 'chk' }, [el('input', { type: 'checkbox', checked: M.bcOpen, onchange: ev => setModel('bcOpen', ev.target.checked) }), 'Water can leave']), field('Edge slope (%)', num(M.bcSlope, { min: 0.01, max: 20, step: 0.1 }, v => setModel('bcSlope', v)))]),
        el('p', { class: 'hint', text: 'With the edges open, water reaching the edge of the surface flows out at normal depth for that slope. Closed, the edge is a wall.' }),
        sub('Time'), el('div', { class: 'grid' }, [field('Run on after the rain (min)', num(M.runOn, { min: 0, max: 720, step: 5 }, v => setModel('runOn', v))), field('How fast the storm plays', select([['12', 'Fast (about 12 s)'], ['28', 'Normal (about 30 s)'], ['70', 'Slow (about 70 s)'], ['0.01', 'As fast as it computes']], S.playSecs, v => { S.playSecs = +v; $('tbSpeed').value = ['12', '28', '70'].includes(v) ? v : '12'; if (RUN.eng && RUN.ev) RUN.eng.post({ type: 'rate', rate: RUN.ev.res.tEnd / S.playSecs }); }))]),
        el('p', { class: 'hint', text: 'While it simulates, the storm is held back to this pace so you can watch it; a big grid may compute more slowly than that. Run all always goes as fast as it can.' }));
    },
    results(b) {
      const e = cur(), r = e && e.res; b.append(sub(e ? e.name + ', ' + e.sub : 'Results'));
      if (!r || !r.stats) { b.append(el('p', { class: 'hint', style: 'margin-top:0', text: S.sg ? 'Press Run to simulate this storm. The results appear here.' : 'Import a surface, then press Run.' })); return; }
      const s = r.stats, done = r.status === 'done', sg = S.sg, A = sg.nAct * sg.dx * sg.dx, netOn = S.netUse && !!S.netPrep;
      b.append(kv([['Status', done ? 'Complete' + (r.wall ? ' in ' + fN(r.wall, 1) + ' s' : '') : (r.status === 'paused' ? 'Paused at ' : 'Running, at ') + fT(s.t) + ' of ' + fT(r.tEnd)], ['Area of the surface', fN(A / 1e4, 3) + ' ha'], ['Rain', fVol(s.rain) + '  (' + fN(s.rainMm, 1) + ' mm)'], ['Losses', fVol(s.loss)], ['Runoff', fVol(s.rain - s.loss) + '  (' + fN((s.rain - s.loss) / Math.max(1e-9, s.rain) * 100, 0) + '%)'], ['On the surface now', fVol(s.store)], ['Left at the edges', fVol(s.out)],
        netOn ? ['Into pits', fVol(s.cap)] : null, netOn ? ['Back up at pits', fVol(s.sur)] : null, netOn ? ['Out of outlets onto the surface', fVol(s.toSurf)] : null, netOn ? ['Out of the model in pipes', fVol(s.left)] : null, sg.nBld ? ['Buildings', fN(sg.nBld, 0) + ', ' + S.bldH + ' m high'] : null, S.walls.length ? ['Walls', S.walls.length + ', ' + fN(S.walls.reduce((a, w) => a + wallLen(w), 0), 0) + ' m'] : null, ['Volume balance error', fN(Math.abs(s.err) < 0.005 ? 0 : s.err, 2) + ' m³  (' + fN(Math.abs(s.err) / Math.max(1, s.rain) * 100, 3) + '%)'],
        r.maxH ? ['Peak depth', fN(peakOf(r.maxH), 2) + ' m'] : null, r.maxV ? ['Peak speed', fN(peakOf(r.maxV), 2) + ' m/s'] : null, ['Time steps', fN(s.steps, 0)]]));
      const np = netOn ? S.netPrep : null, pk = r.peaks;
      if (np && pk) { b.append(sub('Pits'), el('table', { class: 'tbl' }, [el('tr', null, ['Pit', 'Peak in', 'Volume in', 'Surcharge'].map(h => el('th', { text: h })))].concat(np.pits.filter(p => !p.terminal || p.inlet).map(p => el('tr', null, [el('td', { text: p.name }), el('td', { text: fQ(pk.pkCap[p.i]) }), el('td', { text: fVol(pk.vCap[p.i]) }), el('td', { class: pk.pkSur[p.i] > 0.0005 ? 'w' : '', text: pk.pkSur[p.i] > 0.0005 ? fQ(pk.pkSur[p.i]) : '–' })])))),
        sub('Pipes'), el('table', { class: 'tbl' }, [el('tr', null, ['Pipe', 'Peak flow', 'Full bore', '%'].map(h => el('th', { text: h })))].concat(np.pipes.map((q, k) => { const pc = q.Qfull > 0 ? pk.pkPipe[k] / q.Qfull * 100 : 0; return el('tr', null, [el('td', { text: np.pits[q.us].name + ' → ' + np.pits[q.ds].name }), el('td', { text: fQ(pk.pkPipe[k]) }), el('td', { text: fQ(q.Qfull) }), el('td', { class: pc > 100 ? 'w' : '', text: fN(pc, 0) })]); }))),
        el('p', { class: 'hint', text: 'Full bore is the capacity at the pipe grade. Under head a pipe can carry more than that, so the peak can pass 100%.' })); }
      b.append(sub('Save'), el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn small', html: svg(DL) + '<span>Max depth grid (.asc)</span>', onclick: exportAsc }), el('button', { type: 'button', class: 'btn small', html: svg(DL) + '<span>Results (.csv)</span>', onclick: exportCsv }), el('button', { type: 'button', class: 'btn small', html: svg(DL) + '<span>Picture (.png)</span>', onclick: exportPng })]));
    },
    maps(b) {
      const e = cur(), r = e && e.res, Q = Maps.QTY[HM.q], redo = () => { HM.dirty = true; uiPane(); };
      b.append(sub('Heat maps'), el('p', { class: 'stIntro', text: 'Flat plan maps of the site at the critical times of the storm, cut into hard colour bands, with the legend down the side. Click a map to enlarge it; hover for the values.' }),
        el('div', { class: 'btns' }, [el('button', { type: 'button', class: 'btn' + (HM.on ? '' : ' primary'), text: HM.on ? 'Back to 3D' : 'Show the heat maps', onclick: () => { hmSet(!HM.on); uiPane(); } }), el('button', { type: 'button', class: 'btn', html: svg(DL) + '<span>Save picture (.png)</span>', title: 'The sheet as an A3 picture for a report', onclick: hmSave })]));
      const bi = el('input', { type: 'text', value: HM.bands[HM.q].join(', '), spellcheck: 'false' }); bi.addEventListener('change', () => { const v = parseBands(bi.value); if (!v) { setStatus('Give 2 to 12 band limits as numbers above zero, separated by commas.', 'warn'); bi.value = HM.bands[HM.q].join(', '); return; } HM.bands[HM.q] = v; redo(); });
      const cols = Maps.bandCols(HM.pal, HM.bands[HM.q].length), sw = el('span', { class: 'sw', title: 'Lowest band on the left' }, cols.map(c => el('i', { style: 'background:rgb(' + c.join(',') + ')' })));
      if (impactReady(e)) { b.append(el('div', { class: 'seg', style: 'margin-top:10px' }, [[false, 'The storm'], [true, 'Before and after']].map(o => el('button', { type: 'button', class: HM.cmp === o[0] ? 'on' : '', text: o[1], onclick: () => { HM.cmp = o[0]; HM.single = -1; redo(); } }))));
        if (HM.cmp) { b.append(sub('Before and after the earthworks'), el('div', { class: 'seg' }, Object.keys(Maps.CMP).map(k => el('button', { type: 'button', class: HM.cq === k ? 'on' : '', text: Maps.CMP[k].name, onclick: () => { HM.cq = k; redo(); } }))),
            el('div', { class: 'grid', style: 'margin-top:9px' }, [field('Colours', select(Object.keys(Maps.PAL).map(k => [k, Maps.PAL[k].name]), HM.pal, v => { HM.pal = v; redo(); }), true)]),
            el('div', { class: 'btns' }, el('button', { type: 'button', class: 'btn primary', html: svg(DL) + '<span>Save the report (.pdf)</span>', title: 'A summary page, then before, after and change for water level, depth, velocity and D × V', onclick: impactReport })),
            el('p', { class: 'hint', text: 'Each sheet is the maximum over the storm: before (the existing ground), after (with the earthworks), and the change, after less before. The change in water level is the afflux. Depth, velocity and D × V use the band limits set for the storm maps; the change has its own. Click a map to enlarge it; hover for the values.' })); return; } }
      b.append(sub('What to map'), el('div', { class: 'seg' }, Object.keys(Maps.QTY).map(k => el('button', { type: 'button', class: HM.q === k ? 'on' : '', text: Maps.QTY[k].name, onclick: () => { HM.q = k; redo(); } }))),
        el('div', { class: 'grid', style: 'margin-top:9px' }, [field('Colours', select(Object.keys(Maps.PAL).map(k => [k, Maps.PAL[k].name]), HM.pal, v => { HM.pal = v; redo(); }), true), field('Band limits (' + Q.unit + ')', bi, true)]),
        el('div', { class: 'btns', style: 'align-items:center' }, [sw, el('button', { type: 'button', class: 'btn small', text: 'Standard bands', onclick: () => { HM.bands[HM.q] = Q.bands.slice(); redo(); } })]),
        el('p', { class: 'hint', style: 'margin-top:2px', text: 'Each number starts a band; values under the first are left as bare ground, and the last band has no upper limit.' + (HM.q === 'depth' ? '' : ' Velocity and D × V are mapped where the water is at least ' + Maps.MIN_D * 1000 + ' mm deep.') }));
      b.append(sub('Times'));
      if (r && r.status === 'done') {
        const all = Maps.critical(e, r, { custom: HM.custom }).all;
        for (const c of all) { const cb = el('input', { type: 'checkbox', checked: !HM.off.has(c.key) }); cb.addEventListener('change', () => { if (cb.checked) HM.off.delete(c.key); else HM.off.add(c.key); HM.single = -1; redo(); });
          b.append(el('label', { class: 'tRow' }, [cb, el('span', { class: 'tm', text: c.max ? 'max' : fT(c.t) }), el('span', { class: 'lb', text: c.label }), /^c\d/.test(c.key) ? el('button', { type: 'button', class: 'x', title: 'Remove this time', text: '×', onclick: ev => { ev.preventDefault(); HM.custom.splice(+c.key.slice(1), 1); for (const k of [...HM.off]) if (/^c\d/.test(k)) HM.off.delete(k); HM.single = -1; redo(); } }) : null])); }
        const ti = el('input', { type: 'number', min: 0, max: +(r.tEnd / 60).toFixed(1), step: 0.5, value: +(DISP.t / 60).toFixed(1) });
        b.append(el('div', { class: 'grid', style: 'margin-top:9px;align-items:end' }, [field('Another time (min)', ti), el('button', { type: 'button', class: 'btn', text: 'Add this time', onclick: () => { const t = clamp(parseFloat(ti.value) || 0, 0, r.tEnd / 60) * 60; HM.custom.push(t); HM.single = -1; redo(); } })]),
          el('p', { class: 'hint', text: 'Times that fall on the same step share one map.' + (r.trimmed ? ' Only the end and the maximum were kept for this storm to save memory: run it again for the other times.' : '') }));
      } else b.append(el('p', { class: 'hint', style: 'margin-top:0', text: 'Run the storm, and its critical times are listed here: peak rainfall, fastest flow, peak D × V, most water on the surface, deepest water, the end of the rain, the end of the run, and the maximum over the storm.' }));
      b.append(sub('On the maps'), el('div', { class: 'grid' }, [el('label', { class: 'chk' }, [el('input', { type: 'checkbox', checked: HM.shade, onchange: ev => { HM.shade = ev.target.checked; redo(); } }), 'Ground shading, contours']), el('label', { class: 'chk' }, [el('input', { type: 'checkbox', checked: HM.net, onchange: ev => { HM.net = ev.target.checked; redo(); } }), 'Pits and pipes'])]));
    },
    about(b) {
      const a = el('div', { class: 'about' }); b.append(a);
      a.innerHTML = '<div class="abHd"><span class="gwMark">' + $('wsBrand').querySelector('.gwMark').innerHTML + '</span><b>GRID<i>DY</i></b></div>'
        + '<p>Griddy ' + VERSION + ', iteration ' + ITER + '. Rain on a grid, in the browser: nothing is uploaded, and it works offline (only searching for a site, the aerial photo and the IFD look-up need a connection).</p>'
        + '<div class="wsSub">How it works</div><ul><li><b>Surface flow.</b> The surface is cut into square cells. Each time step moves water between neighbouring cells with the local inertial form of the shallow water equations (Bates et al. 2010; de Almeida et al. 2012), with Manning friction and a time step that shortens as the water deepens. Volume is conserved, and the balance is reported under Results.</li>'
        + '<li><b>Rain and losses.</b> The storm falls evenly on every cell, less initial and continuing loss on the pervious share. Under Rainfall, <i>Get the IFD from the ARR Data Hub</i> asks the Data Hub for the IFD depth tables at the middle of the surface (or a latitude and longitude you type): its default table for the place on the 2030 and 1961–1990 baselines, and each dataset behind it. You choose which the storms use; the results file records it.</li>'
        + '<li><b>Pits.</b> An inlet pit takes water from its cell as a weir or an orifice, whichever is less (weir 1.66 P d<sup>1.5</sup>, orifice 0.67 A √(2gd)), reduced by the blockage. Headwalls with a pipe leaving them take water in as a culvert inlet. Rest the pointer on a pit or a pipe in the view (or tap it) for its size, levels and capacity, what was assumed about it, and what it is carrying.</li>'
        + '<li><b>Pipes.</b> Each pipe carries what arrives, up to its full-bore Manning capacity under the head available (from the water level at its upstream pit to its outlet, with a pit loss). What will not fit stays on the surface, or comes back up at the pit. Travel time and storage in the pipes are ignored. While a storm plays, white streaks run down every pipe that is carrying water. Right-click a pipe (or click its row under Network) for the long section of its line: the ground, the pits and pipes, the water in them moving, and a hydraulic grade line worked back from the flows, now and at each pipe\'s peak. Box culverts and pipes of several barrels carry what their whole section carries.</li>'
        + '<li><b>The council\'s network.</b> For a searched site, Griddy fetches the stormwater pits and pipes the council publishes as open data (the services Groundwork draws: Brisbane, Moreton Bay, Logan, Redland, Toowoomba, Noosa, Sunshine Coast and Gold Coast) and joins them into a network: pipes are joined at the pits they end on, recorded invert levels and pit types are used first, and what is not recorded is filled in (0.6 m of cover, 0.5% grade, a 2.4 m lintel, a 375 mm gully connection) and listed under Network. Pipes run from their higher invert to their lower; with no levels, the way the line was drawn or the fall of the ground decides. Switch the network out under Network to see the surface without it.</li>'
        + '<li><b>Buildings and walls.</b> The Queensland Government\'s building outlines (traced from LiDAR) stand on the model as blocks, 3 m high unless you change it: each cell under one is lifted, so the flow goes round and roof rain runs off the edges. A wall you draw shuts the faces between the cells it passes, so no water crosses it at any depth.</li>'
        + '<li><b>Earthworks, before and after.</b> Under Earthworks, draw a pad on the model as in Sandpit (click the corners; it starts flat at the existing level in its middle; set its level, the level of any corner and its batter slope), or import the pads of a Sandpit project or a design surface. The earthworks become the ground: water runs over and round them. <i>Run before and after</i> runs the storm on the existing ground and then with the earthworks, and the heat maps then show each of water level, depth, velocity and D × V before, after and as the change (the change in water level is the afflux). <i>Save the report</i> makes an A3 PDF of a summary and those four sheets.</li>'
        + '<li><b>Heat maps.</b> Plan maps of depth, velocity or depth × velocity at the critical times of the storm (peak rainfall, fastest flow, peak D × V, most water on the surface, deepest water, end of the rain, end of the run) and the maximum over the storm, in colour bands whose limits you can set.</li>'
        + '<li><b>Hazard.</b> H1 to H6 by the combined depth and velocity curves of ARR 2019 Book 6 Chapter 7.</li></ul>'
        + '<div class="wsSub">What it is not</div><p>Griddy is for seeing how a site behaves, quickly: where water ponds, where it spills, what the pits pick up. It is not a design model. It has no hydraulic grade line through the network, one roughness and one loss for the whole surface, and no kerbs or fences beyond what the surface shows and the walls you draw. A network built from council open data is only as good as that data, and is not a survey. Check anything that matters in DRAINS, TUFLOW or HEC-RAS.</p>'
        + '<div class="wsSub">Keys and mouse</div><p><kbd>Space</kbd> run, pause or play &nbsp; <kbd>F</kbd> fit &nbsp; <kbd>V</kbd> plan or 3D &nbsp; <kbd>1</kbd>–<kbd>9</kbd> storm event &nbsp; <kbd>M</kbd> maximum &nbsp; <kbd>H</kbd> heat maps<br>Drag to orbit, right-drag or Shift-drag to pan, wheel to zoom. Two fingers pan and pinch on a touch screen. Click the map to plot the depth at a point.</p>'
        + '<div class="wsSub">Searched sites</div><p>Search finds the address in the Queensland Government address points, as Groundwork does, and opens a full-screen map of the place: the State’s aerial photo, its contours (with their levels written on) and the lot boundaries. Drag to move about and scroll or pinch to zoom; the pictures are fetched afresh for wherever you look. Press <i>Draw the simulation area</i> and click round its edge (or use the lot, or the whole view), then <i>Finish</i>: the ground for that area is fetched, trimmed to it, and shown in 3D with the aerial laid on it. The ground is the State’s LiDAR ground model where it has one (bare-earth levels 1 m apart; the 30 m SRTM model elsewhere). Or choose <i>Contours</i> to build it from the State’s contour lines as Groundwork fetches them (1 m, otherwise 5 m or 10 m): the level at each point is taken between the contours either side, with the steepest lines counting most, so a gully floor falls from one contour to the next and is not dammed, but nothing smaller than the contour interval shows and a hilltop or the floor of a hollow is flat at its last contour. The contours are a far bigger download, because the State sends each line whole. Everything outside the area is trimmed off: water reaching the edge leaves the model, and nothing runs on from outside.</p>'
        + '<div class="wsSub">Data</div><p>Addresses, lot boundaries, ground model and contours for a searched site: © State of Queensland (Department of Resources), CC BY; the ground model includes material © Commonwealth of Australia (Geoscience Australia). Built-in rainfall: Bureau of Meteorology 2016 design rainfall (IFD) for Brisbane CBD, 27.4698°S 153.0251°E. IFD tables for other places: ARR Data Hub (data.arr-software.org); BoM IFD (2016) © Commonwealth of Australia (Bureau of Meteorology), CC BY 4.0; the enveloped and rebaselined tables are the Data Hub’s adaptations, not endorsed by the Bureau. Aerial imagery: © State of Queensland (Department of Resources), CC BY.</p>'
        + '<p style="color:#9a9a9a">Created by James Blyth using Claude.</p>';
    }
  };
  function uiPane() {
    HM.dirty = true; const k = S.pane, bd = $('wsPanelBd'), tools = $('wsTools'); if (tools.parentNode === bd) $('wsBody').append(tools);
    document.querySelectorAll('#wsRail .ib,#wsTabs button').forEach(x => x.classList.toggle('on', x.dataset.p === k && !document.body.classList.contains('wsNoPanel')));
    $('wsPanelT').textContent = k === 'view' ? 'View' : (PANES.find(p => p && p[0] === k) || ['', ''])[1]; const top = bd.scrollTop; bd.textContent = '';
    if (k === 'view') { bd.append(tools); return; } paneFns[k](bd); bd.scrollTop = bd.dataset.k === k ? top : 0; bd.dataset.k = k;
  }

  /* ================================================================ interface: tools on the right, legend, summary, transport */
  const VIEWS = [['3d', '3D', '<path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/>'], ['plan', 'Plan', '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 10h16M10 4v16"/>'], ['maps', 'Heat maps', IC.maps], ['fit', 'Fit', '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><rect x="8" y="8" width="8" height="8"/>'],
    ['water', 'Water', '<path d="M12 3.5s6 6.5 6 11a6 6 0 01-12 0c0-4.500 6-11 6-11z"/>'], ['flow', 'Flow', '<path d="M3 8c3-2.500 5 2.500 8 0s5-2.500 8 0M3 14c3-2.500 5 2.500 8 0s5-2.500 8 0"/><path d="M18 5.5l2.200 2.300-2.500 1.700"/>'], ['rain', 'Rain', '<path d="M7 4l-2 5M12 4l-2 5M17 4l-2 5M9 13l-2 5M14 13l-2 5M19 13l-2 5"/>'], ['net', 'Pipes', IC.network]];
  function buildTools() {
    const box = $('views'); VIEWS.forEach(v => box.append(el('button', { type: 'button', class: 'ib', 'data-v': v[0], title: { '3d': 'Look at the surface in 3D (V)', plan: 'Plan: straight down, north up (V)', fit: 'Fit the surface in the view (F)', maps: 'Heat maps: banded plan maps at the critical times of the storm (H)', water: 'Show or hide the water', flow: 'Flow tracers: specks carried along by the water', rain: 'Show or hide the falling rain', net: 'Show or hide the pits and pipes' }[v[0]], html: svg(v[2]) + '<span class="rl">' + v[1] + '</span>', onclick: () => viewClick(v[0]) })));
    const ls = $('layerSeg'); [['depth', 'Depth'], ['vel', 'Velocity'], ['haz', 'Hazard'], ['wse', 'Water level']].forEach(o => ls.append(el('button', { type: 'button', 'data-l': o[0], text: o[1], onclick: () => { O.layer = o[0]; fillRange(); DISP.dirty = true; uiTools(); } })));
    const ms = $('maxSeg'); [[0, 'At this time'], [1, 'Maximum']].forEach(o => ms.append(el('button', { type: 'button', 'data-m': o[0], text: o[1], onclick: () => { O.max = !!o[0]; DISP.dirty = true; uiTools(); } })));
    $('minD').addEventListener('change', ev => { O.minD = +ev.target.value; DISP.dirty = true; }); $('rangeSel').addEventListener('change', () => { DISP.dirty = true; }); fillRange();
  }
  function fillRange() { const s = $('rangeSel'), ly = O.layer, L = ly === 'depth' ? [0.1, 0.25, 0.5, 1, 2, 5] : ly === 'vel' ? [0.5, 1, 2, 4] : []; s.textContent = ''; s.append(el('option', { value: 'auto', text: 'Auto' })); L.forEach(v => s.append(el('option', { value: v, text: '0 to ' + v + (ly === 'depth' ? ' m' : ' m/s') }))); s.disabled = !L.length; }
  function viewClick(k) { const c = View.V.cam; if (k === 'maps') { hmSet(!HM.on); if (HM.on && !phone.matches) { S.pane = 'maps'; document.body.classList.remove('wsNoPanel'); } return uiPane(); } if ((k === '3d' || k === 'plan') && HM.on) hmSet(false);
    if (k === '3d') { View.setPlan(false); if (c.el > 80) c.el = 34; } else if (k === 'plan') View.setPlan(true); else if (k === 'fit') View.fit(); else if (k === 'north') { c.az = 0; View.V.dirty = true; } else { O[k] = !O[k]; View.V.dirty = true; labelsDirty = true; } uiTools(); }
  function uiTools() { document.querySelectorAll('#views .ib').forEach(b => { const k = b.dataset.v; b.classList.toggle('on', k === 'maps' ? HM.on : k === '3d' ? !View.V.cam.plan && !HM.on : k === 'plan' ? View.V.cam.plan && !HM.on : k === 'fit' ? false : !!O[k]); }); document.querySelectorAll('#layerSeg button').forEach(b => b.classList.toggle('on', b.dataset.l === O.layer)); document.querySelectorAll('#maxSeg button').forEach(b => b.classList.toggle('on', !!+b.dataset.m === O.max)); uiLegend(); }
  let lgKey = '';
  function uiLegend() {
    const box = $('legendBox'), e = cur(), r = e && e.res; if (!S.sg || !r) { box.hidden = true; lgKey = ''; return; } const ly = O.layer, R = O.range, key = ly + O.max + R.join(); if (key === lgKey && !box.hidden) return; lgKey = key; box.hidden = false; box.textContent = '';
    const T = { depth: 'Depth (m)', vel: 'Velocity (m/s)', haz: 'Flood hazard (ARR)', wse: 'Water level (m)' }[ly]; box.append(el('div', { class: 'lgT', text: (O.max ? 'Maximum ' : '') + (O.max ? T.toLowerCase() : T) }));
    if (ly === 'haz') { const c = el('div', { class: 'lgCls' }); View.RAMPS.haz.forEach((h, i) => c.append(el('span', null, [el('b', { style: 'background:' + h }), 'H' + (i + 1) + '  ' + ['generally safe', 'unsafe for small vehicles', 'unsafe for vehicles, children, the elderly', 'unsafe for people and vehicles', 'buildings may be damaged', 'unsafe for all; buildings may fail'][i]]))); box.append(c); return; }
    const d = ly === 'wse' ? 1 : R[1] >= 2 ? 1 : 2; box.append(el('div', { class: 'lgBar', style: 'background:linear-gradient(90deg,' + View.RAMPS[ly].join(',') + ')' }), el('div', { class: 'lgTicks' }, [R[0], (R[0] + R[1]) / 2, R[1]].map((v, i) => el('span', { text: v.toFixed(d) + (i === 2 && ly !== 'wse' ? '+' : '') }))));
  }
  let lastHud = 0;
  function uiHud(force) {
    const now = performance.now(); if (!force && now - lastHud < 220) return; lastHud = now; const e = cur(), r = e && e.res, card = $('hudCard'); card.hidden = !S.sg || !e; if (card.hidden) return;
    $('hudName').textContent = e.name + ' · ' + e.sub.split(' · ')[0]; const chip = $('hudChip'), st = !r ? 'READY' : O.max && r.maxH ? 'MAXIMUM' : r.status === 'running' ? (DISP.live ? 'LIVE ' : 'RUNNING ') + Math.round(r.t / r.tEnd * 100) + '%' : r.status === 'paused' ? 'PAUSED' : 'DONE'; chip.textContent = st; chip.className = 'chip' + (r && r.status === 'running' ? '' : ' idle');
    const tEnd = r ? r.tEnd : (e.storm.durMin + S.model.runOn) * 60, s = DISP.stats; $('hudTime').textContent = 'Time ' + fT(DISP.t) + ' of ' + fT(tEnd); $('hudRain').textContent = s ? 'Rain ' + fN(s.rainMm, 1) + ' of ' + fN(e.storm.total, 1) + ' mm · ' + fN(rainAt(e, DISP.t), 0) + ' mm/h' : 'Rain ' + fN(e.storm.total, 1) + ' mm, peak ' + fN(e.storm.peakI, 0) + ' mm/h';
    drawHyeto($('hudChart'), e, r ? DISP.t : null, false);
    const hud = $('hud'); if (!r || !s) { hud.innerHTML = ''; hud.append(el('p', { class: 'mhint', style: 'margin:0', text: S.sg ? 'Press Run to rain this storm on the surface.' : 'Import a surface, then run a storm.' })); return; }
    const rows = [['Time', fT(DISP.t) + ' of ' + fT(tEnd)], ['Rain so far', fN(s.rainMm, 1) + ' mm'], ['On the surface', fVol(s.store)], ['Deepest water now', fN(s.hmax, 2) + ' m'], ['Wet area (over 10 mm)', fN(s.wetArea, 0) + ' m²'], ['Left at the edges', fVol(s.out)]];
    if (S.netPrep && S.netUse) rows.push(['Into pits', fVol(s.cap)], ['Out of outlets', fVol(s.toSurf + s.left)]); if (DISP.net && S.netPrep) { let q = 0; for (const v of DISP.net.pitCap) q += v; rows.push(['Pits taking now', fQ(q)]); }
    hud.textContent = ''; hud.append(el('table', null, rows.map(x => el('tr', null, [el('td', { text: x[0] }), el('td', { text: x[1] })]))));
  }
  const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l12-7.5z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.500 4.500h4v15h-4zM13.500 4.500h4v15h-4z"/></svg>';
  function uiRun() {
    const e = cur(), r = e && e.res, mine = RUN.ev === e, rb = $('runBtn'), lbl = !r ? 'Run' : mine && RUN.state === 'running' ? 'Pause' : mine && RUN.state === 'paused' ? 'Resume' : 'Run again'; rb.querySelector('.tx').textContent = lbl; rb.querySelector('svg').outerHTML = mine && RUN.state === 'running' ? PAUSE : PLAY; rb.disabled = !S.sg || !e; $('resetBtn').disabled = !r; $('runAllBtn').disabled = !S.sg;
    const tb = $('timeBar'); tb.hidden = !S.sg || !e; if (tb.hidden) return; const sl = $('tbSlider'), n = r ? r.frames.length : 0, live = !!(r && r.status !== 'done' && DISP.live), tEnd = r ? r.tEnd : (e.storm.durMin + S.model.runOn) * 60;
    if (document.activeElement !== sl || live) sl.value = Math.round((r ? DISP.t / tEnd : 0) * 1000); sl.disabled = n < 2; $('tbTime').textContent = fT(DISP.t) + ' / ' + fT(tEnd);
    $('tbPlay').innerHTML = (live && RUN.state === 'running' && mine) || DISP.playing ? PAUSE : PLAY; const lv = $('tbLive'); lv.hidden = !(r && r.status !== 'done'); lv.classList.toggle('on', live);
    uiHud(false);
  }
  function playClick() {
    const e = cur(), r = e && e.res; if (!e) return; if (!r) return startRun(e, false); const mine = RUN.ev === e;
    if (r.status !== 'done' && DISP.live) return mine && RUN.state === 'running' ? pauseRun() : resumeRun();
    if (DISP.playing) { DISP.playing = false; return uiRun(); } if (r.frames.length < 2) return; if (DISP.pos >= r.frames.length - 1.001) DISP.pos = 0; DISP.live = false; DISP.playing = true; if (O.max) { O.max = false; uiTools(); } uiRun();
  }
  function uiAll() { HM.dirty = true; renderEvents(); uiPane(); uiTools(); uiRun(); uiHud(true); renderProbe(); document.querySelector('#wsRail [data-p=results]').classList.toggle('ping', false); }

  /* ================================================================ labels over the view: pit names and the probe points */
  let labelsDirty = true, lastCamKey = '';
  function placeLabels() {
    const c = View.V.cam, key = [c.tx, c.ty, c.dist, c.az, c.el, c.plan, $('gl').clientWidth, $('gl').clientHeight, View.V.ex].join(); if (key === lastCamKey && !labelsDirty) return; lastCamKey = key; labelsDirty = false; const box = $('labels'); box.textContent = ''; if (!S.sg) { drawVec(); return; }
    $('northG').setAttribute('transform', 'rotate(' + (-c.az) + ' 22 22)');
    const np = S.netPrep; if (np && O.net && np.pits.length <= 150) for (const p of np.pits) { if (p.type === 'ND') continue; const xy = View.worldXY(p.x, p.y), q = View.project(xy[0], xy[1], View.wz((p.zs === p.zs ? p.zs : p.sl) + 0.1)); if (q) box.append(el('span', { class: 'pl' + (DISP.net && DISP.net.pitSur[p.i] > 0.001 ? ' sur' : ''), style: 'left:' + q[0].toFixed(1) + 'px;top:' + q[1].toFixed(1) + 'px', text: p.name })); }
    S.probes.forEach((p, i) => { const w = View.cellXYZ(p.k), q = View.project(w[0], w[1], w[2]); if (q) box.append(el('span', { class: 'pp', style: 'left:' + q[0].toFixed(1) + 'px;top:' + q[1].toFixed(1) + 'px;background:' + CH.s[i], text: 'ABC'[i] })); });
    $('zoomPct').textContent = Math.round(c.fit / c.dist * 100) + '%'; drawVec();
  }

  /* ================================================================ the frame loop */
  let lastT = performance.now(), lastSur = '';
  function loop(now) {
    requestAnimationFrame(loop); const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now; if (SM.on) { if (SM.dirty) smPaint(); return; } const e = cur(), r = e && e.res;
    if (DISP.playing && r && r.frames.length > 1) { DISP.pos += dt * (r.frames.length - 1) / Math.max(4, Math.min(70, S.playSecs)); if (DISP.pos >= r.frames.length - 1) { DISP.pos = r.frames.length - 1; DISP.playing = false; } DISP.dirty = true; }
    if (DISP.dirty && S.sg) { DISP.dirty = false; showFrame(); uiRun(); uiHud(!DISP.playing); uiLegend(); drawProbe(); const sk = DISP.net ? Array.from(DISP.net.pitSur, v => v > 0.001 ? 1 : 0).join('') : ''; if (sk !== lastSur) { lastSur = sk; labelsDirty = true; } if (S.probes.length) labelsDirty = true; }
    if (HM.on) { if (HM.dirty) hmDraw(); if ($('vec').firstChild) drawVec(); if (LS.on) lsDraw(dt); return; }
    const a = View.stepFlow(dt), b = View.stepRain(dt), c = View.stepPipes(dt);
    if (View.V.dirty || a || b || c) View.draw(); placeLabels(); if (LS.on) lsDraw(dt);
  }

  /* ================================================================ mouse, touch and keys */
  function bindCanvas() {
    const cv = $('gl'), pts = new Map(); let moved = 0, pinch = 0, mid = null, btn = 0, shift = false, lastHover = 0, hoverT = 0;
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('pointerdown', e => { clearTimeout(hoverT); netTip(); cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 1) { moved = 0; btn = e.button; shift = e.shiftKey; } if (pts.size === 2) { const p = [...pts.values()]; pinch = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]); mid = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]; moved = 99; } cv.classList.add('drag'); });
    cv.addEventListener('pointermove', e => {
      const p0 = pts.get(e.pointerId);
      if (!p0) { const now = performance.now(), x = e.clientX, y = e.clientY, go = () => { lastHover = performance.now(); hover(x, y); if (WD.on) { const q = View.pickXY(x, y); WD.hover = q ? View.sceneToMap(q[0], q[1]) : null; labelsDirty = true; } }; clearTimeout(hoverT); if (!S.sg) return; if (now - lastHover > 60) go(); else hoverT = setTimeout(go, 70); return; }   // (not more than every 60 ms, but always for where the pointer comes to rest)
      const dx = e.clientX - p0[0], dy = e.clientY - p0[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < 4) return; if (btn === 2 || btn === 1 || shift) View.pan(dx, dy); else View.orbit(dx, dy); }
      else if (pts.size === 2) { const p = [...pts.values()], d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]), m = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]; if (pinch > 0 && d > 0) View.zoom(pinch / d); View.pan(m[0] - mid[0], m[1] - mid[1]); pinch = d; mid = m; }
    });
    const up = e => { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (!pts.size) { cv.classList.remove('drag'); if (moved < 4 && btn === 0 && e.type === 'pointerup') clickMap(e.clientX, e.clientY, e.pointerType === 'touch'); else if (moved < 4 && btn === 2 && e.type === 'pointerup' && !WD.on) { const hit = netAt(e.clientX, e.clientY), np = S.netPrep; if (hit) openLong(hit.pipe || (hit.pit.out >= 0 ? np.pipes[hit.pit.out] : hit.pit.inn.length ? np.pipes[hit.pit.inn[0]] : null)); } } };   // (a right-click that is not a drag: the long section of that line of pipes)
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', e => { $('wsXY').textContent = ''; clearTimeout(hoverT); if (e.pointerType !== 'touch') netTip(); });   // (a finger lifting is a leave too: the box it asked for stays)
    cv.addEventListener('dblclick', e => { if (WD.on) { e.preventDefault(); wallFinish(); } });
    cv.addEventListener('wheel', e => { e.preventDefault(); View.zoomAt(Math.exp(clamp(e.deltaY, -300, 300) * 0.0015), e.clientX, e.clientY); }, { passive: false });
    document.querySelectorAll('#wsZoomBox .ib').forEach(b => b.addEventListener('click', () => { const z = b.dataset.z; if (z === 'fit') View.fit(); else View.zoom(z === 'in' ? 0.8 : 1.25); }));
  }
  function hover(x, y) { netTip(x, y); const k = View.pick(x, y), sg = S.sg, o = $('wsXY'); if (k < 0) { o.textContent = ''; return; } const i = k % sg.W, j = (k / sg.W) | 0, d = DISP.h && cur() && cur().res ? DISP.h[k] : 0, D = View.V.D, sp = D && !O.max ? Math.hypot(D.u[k], D.v[k]) / 1000 : 0;
    o.textContent = 'E ' + (sg.x0 + i * sg.dx).toFixed(1) + '   N ' + (sg.y0 + j * sg.dx).toFixed(1) + '   ground ' + sg.zb[k].toFixed(2) + ' m' + (d > 0.002 ? '   depth ' + d.toFixed(3) + ' m   level ' + (sg.zb[k] + d).toFixed(2) + ' m' + (sp > 0.005 ? '   ' + sp.toFixed(2) + ' m/s' : '') : ''); }
  function clickMap(x, y, touch) { if (!S.sg) return; if (WD.on) return wallClick(x, y); if (touch && netTip(x, y)) return;   // (a tap on a pit or pipe shows what it is; a tap anywhere else adds a point)
    const k = View.pick(x, y); if (k < 0) return; if (S.probes.length >= 3) S.probes.shift(); S.probes.push({ k }); labelsDirty = true; renderProbe(); View.V.dirty = true; if (phone.matches) setStatus('Point added: open the menu, View, to see the depth there over the storm.'); }
  function bindKeys() { window.addEventListener('keydown', e => { if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range') return; if (e.ctrlKey || e.metaKey || e.altKey) return; const k = e.key;
    if (SM.on) return smKey(e);
    if (WD.on) { if (k === 'Enter') { e.preventDefault(); wallFinish(); } else if (k === 'Escape') wallCancel(); else if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); WD.pts.pop(); wallUi(); } else if (k === 'f' || k === 'F') viewClick('fit'); else if (k === 'v' || k === 'V') viewClick(View.V.cam.plan ? '3d' : 'plan'); return; }
    if (k === ' ') { e.preventDefault(); playClick(); } else if (k === 'f' || k === 'F') viewClick('fit'); else if (k === 'v' || k === 'V') viewClick(View.V.cam.plan ? '3d' : 'plan'); else if (k === 'h' || k === 'H') viewClick('maps'); else if (HM.on && k === 'ArrowRight') hmStep(1); else if (HM.on && k === 'ArrowLeft') hmStep(-1); else if (k === 'm' || k === 'M') { O.max = !O.max; DISP.dirty = true; uiTools(); } else if (/^[1-9]$/.test(k) && +k <= S.events.length) selectEvent(+k - 1); else if (k === 'Escape') { if (LS.on) closeLong(); closeMenu(); } }); }

  /* ================================================================ menus */
  let pop = null; const closeMenu = () => { if (pop) { pop.remove(); pop = null; document.querySelectorAll('#wsMenu .wsMb').forEach(b => b.classList.remove('open')); } };
  const MENUS = {
    file: () => [['Search for a site…', 'address or lot on plan', openSearch], ['Import a surface or project…', '', () => pickFiles('surface')], ['Import a pit and pipe network…', '', () => pickFiles('net')], ['Import rainfall…', 'IFD table, ARR patterns or a storm', () => pickFiles('rain')], ['Get the IFD for a location…', 'ARR Data Hub', () => { openPaneForce('rain'); const i = $('hubLat'); if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); } }], null, ['Load the demonstration catchment', '', loadDemo], null, ['Save the maximum depth grid (.asc)', '', exportAsc], ['Save the results (.csv)', '', exportCsv], ['Save a picture of the view (.png)', '', exportPng], ['Save the heat map sheet (.png)', '', hmSave]],
    view: () => [['3D', 'V', () => viewClick('3d')], ['Plan', 'V', () => viewClick('plan')], ['Heat maps at the critical times', 'H', () => viewClick('maps')], ['Fit the surface', 'F', () => viewClick('fit')], ['North up', '', () => viewClick('north')], null, [(O.water ? '✓ ' : '') + 'Water', '', () => viewClick('water')], [(O.flow ? '✓ ' : '') + 'Flow tracers', '', () => viewClick('flow')], [(O.rain ? '✓ ' : '') + 'Falling rain', '', () => viewClick('rain')], [(O.net ? '✓ ' : '') + 'Pits and pipes', '', () => viewClick('net')], [(O.max ? '✓ ' : '') + 'Maximum over the storm', 'M', () => { O.max = !O.max; DISP.dirty = true; uiTools(); }]],
    sim: () => [['Run, pause or resume this storm', 'Space', runClick], ['Run every storm event', '', runAll], ['Clear the results of this storm', '', resetClick], ['Clear all results', '', () => { clearResults(); setStatus('All results cleared.'); uiAll(); }], null, ['Add a storm event', '', addEventClick]],
    help: () => [['How Griddy works, and its limits', '', () => openPaneForce('about')], ['Keys and mouse', '', () => openPaneForce('about')]]
  };
  const openPaneForce = k => { S.pane = k; document.body.classList.remove('wsNoPanel', 'wsNoLeft'); if (phone.matches) document.body.classList.add('drawer'); uiPane(); };
  function bindMenus() {
    document.querySelectorAll('#wsMenu .wsMb').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); const was = pop && b.classList.contains('open'); closeMenu(); if (was) return; b.classList.add('open'); pop = el('div', { id: 'wsPop' }); for (const it of MENUS[b.dataset.menu]()) pop.append(it ? el('button', { type: 'button', onclick: () => { closeMenu(); it[2](); } }, [el('span', { text: it[0] }), it[1] ? el('small', { text: it[1] }) : null]) : el('hr')); const r = b.getBoundingClientRect(); pop.style.left = r.left + 'px'; pop.style.top = r.bottom + 2 + 'px'; document.body.append(pop); }));
    document.addEventListener('click', closeMenu);
    $('wsTgLeft').addEventListener('click', () => { document.body.classList.toggle('wsNoLeft'); $('wsTgLeft').classList.toggle('off', document.body.classList.contains('wsNoLeft')); View.V.dirty = true; });
    $('wsTgRight').addEventListener('click', () => { document.body.classList.toggle('wsNoRight'); $('wsTgRight').classList.toggle('off', document.body.classList.contains('wsNoRight')); View.V.dirty = true; });
    $('wsTgClean').addEventListener('click', () => { const on = !document.body.classList.contains('wsNoLeft') || !document.body.classList.contains('wsNoRight'); document.body.classList.toggle('wsNoLeft', on); document.body.classList.toggle('wsNoRight', on); $('wsTgLeft').classList.toggle('off', on); $('wsTgRight').classList.toggle('off', on); View.V.dirty = true; });
    $('wsPanelX').addEventListener('click', () => { if (phone.matches) document.body.classList.remove('drawer'); else document.body.classList.add('wsNoPanel'); uiPane(); View.V.dirty = true; });
    $('wsMenuBtn').addEventListener('click', () => { document.body.classList.toggle('drawer'); uiPane(); });
  }
  function resetClick() { const e = cur(); if (!e) return; if (RUN.ev === e) stopRun(true); e.res = null; RUN.queue = RUN.queue.filter(x => x !== e); DISP.live = true; DISP.pos = 0; DISP.playing = false; DISP.dirty = true; setStatus('Results of ' + e.name + ', ' + e.sub.split(' · ')[0] + ' cleared.'); uiAll(); }
  function addEventClick() { const c = cur(), e = addEvent(c && c.kind === 'ifd' ? { aep: c.aep, dur: c.dur, pattern: c.pattern, arrId: c.arrId, uplift: c.uplift } : {}); S.cur = S.events.indexOf(e); DISP.dirty = true; openPaneForce('rain'); uiAll(); setStatus('Storm event ' + S.events.length + ' added: set its AEP, duration and pattern under Selected storm.'); }

  /* ================================================================ start */
  function init() {
    buildRail(); buildTools(); bindCanvas(); bindKeys(); bindMenus(); bindSearch(); bindSiteMap();
    addEvent({ aep: 10, dur: 30 }); addEvent({ aep: 1, dur: 30 }); addEvent({ aep: 1, dur: 60 }); S.cur = 1;
    $('runBtn').addEventListener('click', runClick); $('resetBtn').addEventListener('click', resetClick); $('runAllBtn').addEventListener('click', runAll); $('evAdd').addEventListener('click', addEventClick);
    $('tbPlay').addEventListener('click', playClick); $('tbLive').addEventListener('click', () => { DISP.live = true; DISP.playing = false; DISP.dirty = true; });
    $('tbSlider').addEventListener('input', ev => { const r = cur() && cur().res; if (!r || r.frames.length < 2) return; DISP.live = false; DISP.playing = false; const t = +ev.target.value / 1000 * r.tEnd; let p = r.frames.length - 1; for (let i = 0; i < r.frames.length - 1; i++) if (t <= r.frames[i + 1].t) { p = i + (t - r.frames[i].t) / Math.max(1e-6, r.frames[i + 1].t - r.frames[i].t); break; } DISP.pos = clamp(p, 0, r.frames.length - 1); if (O.max) { O.max = false; uiTools(); } DISP.dirty = true; });
    $('tbSpeed').addEventListener('change', ev => { S.playSecs = +ev.target.value; if (RUN.eng && RUN.ev && RUN.ev.res) RUN.eng.post({ type: 'rate', rate: RUN.ev.res.tEnd / S.playSecs }); if (S.pane === 'model') uiPane(); });
    $('heroImport').addEventListener('click', () => pickFiles('surface')); $('heroDemo').addEventListener('click', loadDemo);
    $('lsX').addEventListener('click', closeLong); $('lsCv').addEventListener('click', lsClick);
    $('wallUndo').addEventListener('click', () => { WD.pts.pop(); wallUi(); }); $('wallDone').addEventListener('click', wallFinish); $('wallCancel').addEventListener('click', () => wallCancel());
    $('mapClose').addEventListener('click', () => { hmSet(false); uiPane(); }); $('mapSave').addEventListener('click', hmSave); $('mapAll').addEventListener('click', () => { HM.single = -1; HM.dirty = true; }); $('mapPrev').addEventListener('click', () => hmStep(-1)); $('mapNext').addEventListener('click', () => hmStep(1));
    $('mapCv').addEventListener('pointermove', ev => { if (ev.pointerType !== 'touch') hmHover(ev); }); $('mapCv').addEventListener('pointerleave', () => { $('mapTip').hidden = true; });
    $('mapCv').addEventListener('click', ev => { const R = hmHover(ev); if (HM.single >= 0) { HM.single = -1; HM.dirty = true; } else if (R && HM.np > 1) { HM.single = R.k; HM.dirty = true; } });
    $('north').addEventListener('click', () => viewClick('north')); if (window.ResizeObserver) new ResizeObserver(() => { HM.dirty = true; }).observe($('mapWrap'));
    $('fileIn').addEventListener('change', ev => { const L = [...ev.target.files]; if (L.length) handleFiles(L, importHint); });
    let dragN = 0; window.addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragN++; document.body.classList.add('dropping'); e.preventDefault(); } }); window.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
    window.addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) document.body.classList.remove('dropping'); }); window.addEventListener('drop', e => { e.preventDefault(); dragN = 0; document.body.classList.remove('dropping'); const L = [...(e.dataTransfer ? e.dataTransfer.files : [])]; if (L.length) handleFiles(L, null); });
    window.addEventListener('resize', () => { View.V.dirty = true; labelsDirty = true; uiHud(true); drawProbe(); }); phone.addEventListener('change', () => { document.body.classList.remove('drawer'); if (S.pane === 'view') S.pane = 'surface'; uiAll(); });
    $('gl').addEventListener('webglcontextlost', e => { e.preventDefault(); setStatus('The 3D view was lost (the graphics driver reset). Reload the page to carry on.', 'err'); });
    uiAll(); requestAnimationFrame(loop);
    window.Griddy = { S, View, Core, Maps, Site, HM, SM, WD, LS, openLong, closeLong, hglOf, reachOf, addPad, earthChanged, padStart, runImpact, impactStats, impactFields, impactReport, setDesign, fromGroundwork, fetchCouncil, fetchBuildings, autoSite, dressGrid, addWall, removeWall, wallStart, wallFinish, wallClick, setNetwork, loadSite, smOpen, smClose, smBuild, buildArea, RUN, DISP, loadDemo, startRun, runAll, selectEvent, handleFiles, hmSet, hmSave };   // for the console, and for testing
    fromGroundwork(); window.addEventListener('hashchange', () => { if (/[#&]gw=/.test(location.hash)) fromGroundwork(); });   // a simulation area sent from Groundwork or Sandpit
  }
  init();
})();
