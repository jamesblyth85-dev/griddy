/* Griddy heat maps: 2D plan maps of depth, velocity or depth × velocity in hard-edged colour bands, at the critical times of a storm,
 * laid out on a white sheet with the legend down the side. Drawn on an ordinary 2D canvas, so the same code makes the picture that is saved. */
function GriddyMaps() {
  'use strict';
  const PAL = {
    spectrum: { name: 'Spectrum (highest contrast)', c: ['#bfe6ff', '#4aa3ff', '#1c5fc4', '#2e9d57', '#f2e24b', '#f59a23', '#e0352b', '#8e1a8f'] },
    heat: { name: 'Heat (light to dark)', c: ['#fff7bc', '#fee391', '#fec44f', '#fe9929', '#ec7014', '#cc4c02', '#993404', '#4d1a02'] },
    blues: { name: 'Blues (one colour)', c: ['#deebf7', '#c6dbef', '#9ecae1', '#6baed6', '#4292c6', '#2171b5', '#08519c', '#08306b'] }
  };
  const QTY = {
    depth: { name: 'Depth', title: 'DEPTH OF WATER', unit: 'm', bands: [0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2] },
    vel: { name: 'Velocity', title: 'VELOCITY OF FLOW', unit: 'm/s', bands: [0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4] },
    dv: { name: 'D × V', title: 'DEPTH × VELOCITY', unit: 'm²/s', bands: [0.02, 0.05, 0.1, 0.2, 0.3, 0.4, 0.6, 1] }
  };
  // before and after (earthworks): the four things compared, and the bands of the change (after less before); the middle band is 'no change' and is left as ground
  const CMP = {
    level: { name: 'Water level', title: 'WATER LEVEL', unit: 'm', d: [-0.3, -0.1, -0.05, -0.01, 0.01, 0.05, 0.1, 0.3], change: 'AFFLUX' },
    depth: { name: 'Depth', title: 'DEPTH OF WATER', unit: 'm', d: [-0.3, -0.1, -0.05, -0.01, 0.01, 0.05, 0.1, 0.3], change: 'CHANGE IN DEPTH' },
    vel: { name: 'Velocity', title: 'VELOCITY OF FLOW', unit: 'm/s', d: [-1, -0.5, -0.25, -0.1, 0.1, 0.25, 0.5, 1], change: 'CHANGE IN VELOCITY' },
    dv: { name: 'D × V', title: 'DEPTH × VELOCITY', unit: 'm²/s', d: [-0.3, -0.1, -0.05, -0.02, 0.02, 0.05, 0.1, 0.3], change: 'CHANGE IN D × V' }
  };
  const DIV = [[8, 81, 156], [49, 130, 189], [107, 174, 214], [189, 215, 231], [233, 233, 233], [254, 227, 145], [254, 153, 41], [230, 85, 13], [165, 15, 21]];   // falls in blue, rises in yellow to red
  const MIN_D = 0.02;   // velocity and D × V are only mapped where the water is at least this deep (thin films move fast and mean little)
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const fT = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0'); };
  const fB = v => v >= 10 ? String(+v.toFixed(1)) : v.toFixed(2);
  // n colours along a palette (its eight anchors are used as they are when there are eight bands)
  function bandCols(pal, n) { const A = (PAL[pal] || PAL.spectrum).c.map(hex), out = []; for (let i = 0; i < n; i++) { const f = n > 1 ? i / (n - 1) * (A.length - 1) : 0, a = Math.min(A.length - 2, Math.floor(f)), t = f - a; out.push([0, 1, 2].map(k => Math.round(A[a][k] + (A[a + 1][k] - A[a][k]) * t))); } return out; }
  const css = c => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';

  // the value mapped at every cell: from a frame { h (mm), u, v (mm/s) } or from the maxima { maxH, maxV, maxDV }
  function field(sg, q, src) {
    const N = sg.W * sg.H, F = new Float32Array(N); let mx = 0;
    if (src.max) { const H = src.maxH, A = q === 'depth' ? H : q === 'vel' ? src.maxV : src.maxDV; if (!A) return { F, max: 0 }; for (let k = 0; k < N; k++) { const v = q === 'depth' || H[k] >= MIN_D ? A[k] : 0; F[k] = v; if (v > mx) mx = v; } return { F, max: mx }; }
    const H = src.h, U = src.u, V = src.v;
    for (let k = 0; k < N; k++) { const d = H[k] * 0.001; let v; if (q === 'depth') v = d; else if (d < MIN_D) v = 0; else { const sp = Math.sqrt(U[k] * U[k] + V[k] * V[k]) * 0.001; v = q === 'vel' ? sp : d * sp; } F[k] = v; if (v > mx) mx = v; }
    return { F, max: mx };
  }
  function shadeOf(sg) {   // hill shading of the ground, 0 (in shadow) to 1 (lit), kept with the grid
    if (sg._shade) return sg._shade; const W = sg.W, H = sg.H, zb = sg.zb, act = sg.act, S = new Float32Array(W * H), L = [-0.45, 0.55, 0.7], ln = Math.hypot(L[0], L[1], L[2]), ex = 2.5 / sg.dx;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (!act[k]) continue; const z = zb[k], l = i > 0 && act[k - 1], r = i < W - 1 && act[k + 1], s = j > 0 && act[k - W], n = j < H - 1 && act[k + W];
      const gx = ((r ? zb[k + 1] : z) - (l ? zb[k - 1] : z)) / (((l ? 1 : 0) + (r ? 1 : 0)) || 1) * ex, gy = ((n ? zb[k + W] : z) - (s ? zb[k - W] : z)) / (((s ? 1 : 0) + (n ? 1 : 0)) || 1) * ex, m = Math.hypot(gx, gy, 1);
      S[k] = Math.max(0, Math.min(1, (-gx * L[0] - gy * L[1] + L[2]) / m / ln)); }
    return (sg._shade = S);
  }
  // one map as pixels: north up, values smoothed between cell centres and then cut into bands, with a dark line where the band changes
  function renderMap(sg, F, edges, cols, pw, ph, o) {
    const W = sg.W, H = sg.H, act = sg.act, zb = sg.zb, sh = o.shade ? shadeOf(sg) : null, img = new ImageData(pw, ph), d = img.data, nb = edges.length, lw = Math.max(1, Math.round(o.lw || 1)), cint = o.cint > 0 ? o.cint : 0;
    const cls = new Int8Array(pw * ph), zc = cint ? new Int32Array(pw * ph) : null, gr = new Uint8Array(pw * ph), mk = o.mask || null;
    for (let py = 0; py < ph; py++) {
      const gy = (1 - (py + 0.5) / ph) * H - 0.5; let j0 = Math.floor(gy); if (j0 < 0) j0 = 0; if (j0 > H - 2) j0 = H - 2; let ty = gy - j0; ty = ty < 0 ? 0 : ty > 1 ? 1 : ty; const jn = ty < 0.5 ? j0 : j0 + 1;
      for (let px = 0; px < pw; px++) {
        const gx = (px + 0.5) / pw * W - 0.5; let i0 = Math.floor(gx); if (i0 < 0) i0 = 0; if (i0 > W - 2) i0 = W - 2; let tx = gx - i0; tx = tx < 0 ? 0 : tx > 1 ? 1 : tx;
        const p = py * pw + px, kn = jn * W + (tx < 0.5 ? i0 : i0 + 1); if (!act[kn]) { cls[p] = -2; continue; }
        const k = j0 * W + i0, a = act[k], b = act[k + 1], c = act[k + W], e = act[k + W + 1], wa = a ? (1 - tx) * (1 - ty) : 0, wb = b ? tx * (1 - ty) : 0, wc = c ? (1 - tx) * ty : 0, we = e ? tx * ty : 0, ws = wa + wb + wc + we || 1;
        let v; if (mk) { const va = mk[k] ? wa : 0, vb = mk[k + 1] ? wb : 0, vc = mk[k + W] ? wc : 0, ve = mk[k + W + 1] ? we : 0, vs = va + vb + vc + ve; v = vs > 0 && mk[kn] ? (F[k] * va + F[k + 1] * vb + F[k + W] * vc + F[k + W + 1] * ve) / vs : NaN; }
        else v = (F[k] * wa + F[k + 1] * wb + F[k + W] * wc + F[k + W + 1] * we) / ws;
        let ci = -1; if (o.div) { if (v === v) { let c2 = 0; while (c2 < nb && v >= edges[c2]) c2++; ci = c2 === o.none ? -1 : c2; } } else if (v >= edges[0]) { ci = 0; while (ci + 1 < nb && v >= edges[ci + 1]) ci++; } cls[p] = ci;
        if (zc) zc[p] = Math.floor(((a ? zb[k] : 0) * wa + (b ? zb[k + 1] : 0) * wb + (c ? zb[k + W] : 0) * wc + (e ? zb[k + W + 1] : 0) * we) / ws / cint);
        gr[p] = sh ? 168 + 84 * ((sh[k] * wa + sh[k + 1] * wb + sh[k + W] * wc + sh[k + W + 1] * we) / ws) : 242;
      }
    }
    for (let py = 0; py < ph; py++) for (let px = 0; px < pw; px++) {
      const p = py * pw + px, q = p * 4, ci = cls[p]; if (ci === -2) { d[q + 3] = 0; continue; }
      const pr = px + lw < pw ? p + lw : p, pd = py + lw < ph ? p + lw * pw : p, cr = cls[pr], cd = cls[pd]; let r, g, b;
      if (ci >= 0) { const c = cols[ci]; r = c[0]; g = c[1]; b = c[2]; } else r = g = b = gr[p];
      if (zc && cr !== -2 && cd !== -2 && (zc[pr] !== zc[p] || zc[pd] !== zc[p])) { const major = zc[p] % 5 === 0 || zc[pr] % 5 === 0 || zc[pd] % 5 === 0, k = ci >= 0 ? (major ? 0.72 : 0.86) : (major ? 0.55 : 0.78); r *= k; g *= k; b *= k; }
      if ((cr !== ci && cr !== -2) || (cd !== ci && cd !== -2)) { const hi = Math.max(ci, cr, cd), c = cols[hi < 0 ? 0 : hi]; r = c[0] * 0.3; g = c[1] * 0.3; b = c[2] * 0.3; }   // the edge of a band, in a dark shade of the higher band
      d[q] = r; d[q + 1] = g; d[q + 2] = b; d[q + 3] = 255;
    }
    return img;
  }

  // the critical times of a simulated storm: which stored frame shows each, with frames that coincide merged into one map
  function critical(e, r, o) {
    o = o || {}; const F = r.frames, n = F.length, off = o.off || new Set(), raw = []; if (!n) return { all: [], panels: [] };
    const near = t => { let b = 0; for (let i = 1; i < n; i++) if (Math.abs(F[i].t - t) < Math.abs(F[b].t - t)) b = i; return b; };
    const arg = k => { let b = 0; for (let i = 1; i < n; i++) if ((F[i].stats[k] || 0) > (F[b].stats[k] || 0)) b = i; return b; };
    if (n > 2) { const st = e.storm; let pk = 0; st.mm.forEach((v, i) => { if (v > st.mm[pk]) pk = i; });
      raw.push(['rain', 'Peak rainfall', near((pk + 1) * st.stepMin * 60)], ['vel', 'Fastest flow', arg('vmax')], ['dv', 'Peak D × V', arg('dvmax')], ['store', 'Most water on the surface', arg('store')], ['deep', 'Deepest water', arg('hmax')], ['endrain', 'End of the rain', near(st.stepMin * st.mm.length * 60)]);
      (o.custom || []).forEach((t, i) => raw.push(['c' + i, 'Chosen time', near(t)])); }
    raw.push(['end', 'End of the run', n - 1]);
    const all = raw.map(x => ({ key: x[0], label: x[1], i: x[2], t: F[x[2]].t })); if (r.maxH) all.push({ key: 'max', label: 'Maximum over the storm', max: true, t: Infinity });
    const panels = []; for (const c of all) { if (off.has(c.key)) continue; const m = !c.max && panels.find(p => !p.max && p.i === c.i); if (m) { m.labels.push(c.label); m.keys.push(c.key); } else panels.push({ i: c.i, t: c.t, max: !!c.max, labels: [c.label], keys: [c.key] }); }
    panels.sort((a, b) => a.t - b.t); return { all, panels };
  }

  /* the sheet: a title, the maps in a grid, the legend down the right-hand side. D: { sg, q, pal, edges, panels: [{ title, labels, F, max }], heading, sub, foot, net, shade, cint, single }.
   * Returns where each map was drawn (for the pointer). */
  function drawSheet(ctx, PW, PH, D) {
    const u = D.u || Math.max(PW, PH * 1.2) / 1400, sg = D.sg, Q = D.Q || QTY[D.q], cols = bandCols(D.pal, Math.max(1, D.edges.length)), FONT = '"Arial Narrow","Liberation Sans Narrow",Arial,Helvetica,sans-serif', font = (px, w) => { ctx.font = (w || 400) + ' ' + (px * u).toFixed(2) + 'px ' + FONT; };
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PW, PH); ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'miter';
    const M = 22 * u, narrow = PW < PH, hH = (narrow ? 66 : 52) * u, fH = 20 * u, LW = (narrow ? 118 : 172) * u;
    const fit = (txt, w) => { if (ctx.measureText(txt).width <= w) return txt; let s = txt; while (s.length > 3 && ctx.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; };
    // heading
    ctx.fillStyle = '#111'; font(narrow ? 19 : 23, 700); ctx.textAlign = 'left'; ctx.fillText(fit(D.heading, PW - 2 * M), M, M + 20 * u);
    font(13.5, 400); ctx.fillStyle = '#333'; ctx.fillText(fit(D.sub, PW - 2 * M), M, M + 40 * u); if (narrow && D.sub2) ctx.fillText(fit(D.sub2, PW - 2 * M), M, M + 57 * u); else if (D.sub2) { ctx.textAlign = 'right'; ctx.fillText(D.sub2, PW - M, M + 20 * u); ctx.textAlign = 'left'; }
    ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5 * u; ctx.beginPath(); ctx.moveTo(M, M + hH); ctx.lineTo(PW - M, M + hH); ctx.stroke();
    font(10.5, 400); ctx.fillStyle = '#555'; ctx.fillText(fit(D.foot, PW - 2 * M), M, PH - M + 4 * u);
    const ax = M, ay = M + hH + 12 * u, aw = PW - 2 * M - LW - 14 * u, ah = PH - ay - M - fH, lx = PW - M - LW, n = D.panels.length, rects = [];
    // legend, down the side
    if (D.legends) { let y = ay + 14 * u; const sw = 26 * u, nR = D.legends.reduce((t, L) => t + L.rows.length + 1.6, 0), shh = Math.min(22 * u, (ah * 0.6) / nR), wrapT = t => { const words = t.split(' '); let line = ''; for (const w of words) { if (ctx.measureText(line + ' ' + w).width > LW && line) { ctx.fillText(line, lx, y); y += 14.5 * u; line = w; } else line = line ? line + ' ' + w : w; } ctx.fillText(line, lx, y); y += 17 * u; };
      for (const L of D.legends) { ctx.fillStyle = '#111'; font(14, 700); ctx.fillText(L.title, lx, y); y += 10 * u; for (const r of L.rows) { ctx.fillStyle = r[0]; ctx.fillRect(lx, y, sw, shh); ctx.strokeStyle = '#000'; ctx.lineWidth = 0.8 * u; ctx.strokeRect(lx, y, sw, shh); ctx.fillStyle = '#111'; font(13, 400); ctx.fillText(r[1], lx + sw + 8 * u, y + shh / 2 + 4.5 * u); y += shh; } y += 24 * u; }
      font(12, 400); ctx.fillStyle = '#444'; y -= 6 * u; for (const t of D.lnotes || []) wrapT(t); D._legendEnd = y; }
    else     { let y = ay + 14 * u; ctx.fillStyle = '#111'; font(14.5, 700); ctx.fillText(Q.name.toUpperCase() + ' (' + Q.unit + ')', lx, y); y += 12 * u; const sw = 26 * u, shh = Math.min(24 * u, (ah * 0.52) / (cols.length + 1));
      for (let i = cols.length - 1; i >= 0; i--) { ctx.fillStyle = css(cols[i]); ctx.fillRect(lx, y, sw, shh); ctx.strokeStyle = '#000'; ctx.lineWidth = 0.8 * u; ctx.strokeRect(lx, y, sw, shh); ctx.fillStyle = '#111'; font(14, 400); ctx.fillText(i === cols.length - 1 ? 'over ' + fB(D.edges[i]) : fB(D.edges[i]) + ' – ' + fB(D.edges[i + 1]), lx + sw + 8 * u, y + shh / 2 + 4.5 * u); y += shh; }
      ctx.fillStyle = '#e9e9e9'; ctx.fillRect(lx, y, sw, shh); ctx.strokeStyle = '#000'; ctx.strokeRect(lx, y, sw, shh); ctx.fillStyle = '#111'; font(14, 400); ctx.fillText('under ' + fB(D.edges[0]), lx + sw + 8 * u, y + shh / 2 + 4.5 * u); y += shh + 16 * u;
      font(12, 400); ctx.fillStyle = '#444'; const notes = [D.q === 'depth' ? 'Ground shows where the water is shallower than the first band.' : 'Mapped where the water is at least ' + MIN_D * 1000 + ' mm deep.']; if (D.cint) notes.push('Ground contours at ' + D.cint + ' m.'); if (D.net) notes.push('Pits and pipes in black.'); if (D.bld && D.bld.length) notes.push('Buildings in grey.'); if (D.walls && D.walls.length) notes.push('Walls in red.'); if (D.dams && D.dams.length) notes.push('Check dams in green.'); if (D.gauges && D.gauges.length) notes.push('Flow gauges dashed blue.');
      for (const t of notes) { const words = t.split(' '); let line = ''; for (const w of words) { if (ctx.measureText(line + ' ' + w).width > LW && line) { ctx.fillText(line, lx, y); y += 14.5 * u; line = w; } else line = line ? line + ' ' + w : w; } ctx.fillText(line, lx, y); y += 17 * u; }
      D._legendEnd = y; }
    if (!n) { ctx.fillStyle = '#333'; font(17, 400); ctx.textAlign = 'center'; ctx.fillText(D.empty || 'Run this storm to draw its heat maps.', ax + aw / 2, ay + ah / 2); ctx.textAlign = 'left'; return rects; }
    // the grid of maps: the arrangement that draws them largest
    const asp = sg.W / sg.H, gap = 14 * u, capH = (D.single ? 42 : 36) * u, stripH = D.storm && ah > 330 * u ? (narrow ? 92 : 104) * u : 0, ahm = ah - stripH; let best = null;
    for (let c = 1; c <= n; c++) { const rws = Math.ceil(n / c), cw = (aw - gap * (c - 1)) / c, chh = (ahm - gap * (rws - 1)) / rws - capH; if (cw <= 0 || chh <= 0) continue; const mw = Math.min(cw, chh * asp); if (!best || mw > best.mw * 1.04) best = { c, rws, mw }; }
    const mw = Math.floor(best.mw), mh = Math.floor(mw / asp), tmp = document.createElement('canvas'); tmp.width = mw; tmp.height = mh; const tc = tmp.getContext('2d'), lwp = Math.max(1, Math.round(mw / 520));
    const gapX = best.c > 1 ? Math.min((aw - best.c * mw) / (best.c - 1), 26 * u) : 0, blockW = best.c * mw + gapX * (best.c - 1), blockH = best.rws * (capH + mh) + gap * (best.rws - 1), offX = ax + (D.single ? (aw - blockW) / 2 : 0);
    const x0w = sg.x0 - sg.dx / 2, y0w = sg.y0 - sg.dx / 2, wid = sg.W * sg.dx, hei = sg.H * sg.dx;
    D.panels.forEach((p, k) => {
      const col = k % best.c, row = Math.floor(k / best.c), cy = ay + row * (mh + capH + gap), mx = Math.round(offX + col * (mw + gapX)), my = Math.round(cy + capH);
      ctx.fillStyle = '#111'; ctx.textAlign = 'left'; font(D.single ? 19 : 15.5, 700); const tt = p.title; ctx.fillText(tt, mx, cy + (D.single ? 17 : 14) * u); const tw = ctx.measureText(tt).width;
      font(D.single ? 14 : 12.5, 400); ctx.fillStyle = '#333'; const mxT = p.maxText != null ? p.maxText : 'max ' + fB(p.max) + ' ' + Q.unit, mxW = ctx.measureText(mxT).width, y1 = cy + (D.single ? 17 : 14) * u, y2 = cy + (D.single ? 34 : 29) * u, lab = p.labels.join(' · ').toUpperCase(), one = tw + mxW + 14 * u <= mw;
      ctx.textAlign = 'right'; ctx.fillText(mxT, mx + mw, one ? y1 : y2); ctx.textAlign = 'left';
      if (one && ctx.measureText(lab).width < mw - tw - mxW - 22 * u) ctx.fillText(lab, mx + tw + 10 * u, y1); else ctx.fillText(fit(lab, one ? mw : mw - mxW - 8 * u), mx, y2);
      tc.putImageData(renderMap(p.sg || sg, p.F, p.edges || D.edges, p.cols || cols, mw, mh, { shade: D.shade, cint: D.shade ? D.cint : 0, lw: lwp, mask: p.mask, div: p.div, none: p.none }), 0, 0); ctx.drawImage(tmp, mx, my);
      if ((D.bld && D.bld.length) || (D.walls && D.walls.length) || (D.dams && D.dams.length) || (D.gauges && D.gauges.length)) {   // what stands on the ground: buildings as grey blocks, walls as heavy lines
        const X = E => mx + (E - x0w) / wid * mw, Y = Nn => my + (1 - (Nn - y0w) / hei) * mh; ctx.save(); ctx.beginPath(); ctx.rect(mx, my, mw, mh); ctx.clip(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        if (D.bld && D.bld.length) for (const und of [false, true]) { ctx.beginPath(); let any = false; for (const bl of D.bld) { if ((bl.ucr > 0) !== und) continue; any = true; for (const r of bl.rings || [bl.ring]) { r.forEach((q, i) => { if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); }); ctx.closePath(); } } if (!any) continue; ctx.strokeStyle = '#4a4a4a'; if (und) { ctx.setLineDash([5 * u, 3 * u]); ctx.lineWidth = 1.5 * u; ctx.stroke(); ctx.setLineDash([]); } else { ctx.fillStyle = '#cfccc6'; ctx.fill('evenodd'); ctx.lineWidth = 0.9 * u; ctx.stroke(); } }
        for (const g of D.gauges || []) { for (const pass of [0, 1]) { ctx.strokeStyle = pass ? '#0a6fb3' : '#fff'; ctx.lineWidth = (pass ? 2 : 4) * u * (D.single ? 1.3 : 1); ctx.setLineDash(pass ? [6 * u, 3.5 * u] : []); ctx.beginPath(); g.pts.forEach((q, i) => { if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); }); ctx.stroke(); } ctx.setLineDash([]);
          const e = g.pts[g.pts.length - 1], fs = Math.max(7, 9 * u * (D.single ? 1.3 : 1)); ctx.font = '600 ' + fs + 'px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3 * u; ctx.strokeStyle = '#fff'; ctx.strokeText(g.name, X(e[0]) + 4 * u, Y(e[1])); ctx.fillStyle = '#0a6fb3'; ctx.fillText(g.name, X(e[0]) + 4 * u, Y(e[1])); }
        for (const w of D.dams || []) for (const pass of [0, 1]) { ctx.strokeStyle = pass ? '#1f6f4a' : '#fff'; ctx.lineWidth = (pass ? 2.2 : 4.2) * u * (D.single ? 1.3 : 1); ctx.beginPath(); w.pts.forEach((q, i) => { if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); }); ctx.stroke(); }
        for (const w of D.walls || []) for (const pass of [0, 1]) { ctx.strokeStyle = pass ? '#8c2f14' : '#fff'; ctx.lineWidth = (pass ? 2.4 : 4.4) * u * (D.single ? 1.3 : 1); ctx.beginPath(); w.pts.forEach((q, i) => { if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); }); ctx.stroke(); }
        ctx.restore(); }
      if (D.pads && D.pads.length) { const X = E => mx + (E - x0w) / wid * mw, Y = Nn => my + (1 - (Nn - y0w) / hei) * mh; ctx.save(); ctx.beginPath(); ctx.rect(mx, my, mw, mh); ctx.clip(); ctx.lineJoin = 'round';   // the earthworks: a dashed outline
        for (const pass of [0, 1]) { ctx.strokeStyle = pass ? '#000' : '#fff'; ctx.lineWidth = (pass ? 1.5 : 3.6) * u * (D.single ? 1.3 : 1); ctx.setLineDash(pass ? [7 * u, 4 * u] : []); for (const P of D.pads) { ctx.beginPath(); P.forEach((q, i) => { if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); }); ctx.closePath(); ctx.stroke(); } } ctx.setLineDash([]); ctx.restore(); }
      if (D.net) { const X = E => mx + (E - x0w) / wid * mw, Y = Nn => my + (1 - (Nn - y0w) / hei) * mh; ctx.save(); ctx.beginPath(); ctx.rect(mx, my, mw, mh); ctx.clip(); ctx.lineCap = 'round';
        for (const pass of [0, 1]) { ctx.strokeStyle = pass ? '#000' : '#fff'; ctx.lineWidth = (pass ? 1.3 : 3.2) * u * (D.single ? 1.3 : 1); ctx.beginPath(); for (const q of D.net.pipes) { const a = D.net.pits[q.us], b = D.net.pits[q.ds]; ctx.moveTo(X(a.x), Y(a.y)); ctx.lineTo(X(b.x), Y(b.y)); } ctx.stroke(); }
        const s = (D.single ? 4 : 2.8) * u; for (const pt of D.net.pits) { if (pt.type === 'ND') continue; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.1 * u; ctx.fillRect(X(pt.x) - s, Y(pt.y) - s, 2 * s, 2 * s); ctx.strokeRect(X(pt.x) - s, Y(pt.y) - s, 2 * s, 2 * s); }
        if (D.single && D.net.pits.length <= 80) { font(11.5, 700); for (const pt of D.net.pits) { if (pt.type === 'ND') continue; const tx2 = X(pt.x) + 6 * u, ty2 = Y(pt.y) - 5 * u; ctx.lineWidth = 3 * u; ctx.strokeStyle = '#fff'; ctx.strokeText(pt.name, tx2, ty2); ctx.fillStyle = '#000'; ctx.fillText(pt.name, tx2, ty2); } }
        ctx.restore(); }
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1 * u; ctx.strokeRect(mx + 0.5, my + 0.5, mw - 1, mh - 1); rects.push({ x: mx, y: my, w: mw, h: mh, k });
    });
    if (stripH) {   // the storm along the bottom: rainfall intensity, and a mark at the time of each map
      const st = D.storm, tEnd = st.tEnd, sx = ax + 4 * u, sw2 = Math.max(blockW, Math.min(aw, 430 * u)) - 8 * u, top = ay + blockH + 34 * u, bh = Math.max(24 * u, Math.min(150 * u, ay + ah - top - 20 * u)), base = top + bh, pk = Math.max(1e-9, ...st.mm) / st.stepMin * 60, X = t => sx + Math.min(1, t / tEnd) * sw2;
      ctx.fillStyle = '#111'; font(12.5, 700); ctx.textAlign = 'left'; ctx.fillText('RAINFALL', sx, top - 20 * u); font(12, 400); ctx.fillStyle = '#333'; ctx.fillText(fit('peak ' + Math.round(pk) + ' mm/h · the marks are the times mapped', sw2 - 70 * u), sx + 66 * u, top - 20 * u);
      ctx.fillStyle = '#a9b0b8'; for (let k = 0; k < st.mm.length; k++) { const x0 = X(k * st.stepMin * 60), x1 = X((k + 1) * st.stepMin * 60), hh = st.mm[k] / st.stepMin * 60 / pk * bh; ctx.fillRect(x0, base - hh, Math.max(1, x1 - x0 - (x1 - x0 > 4 * u ? 1 * u : 0)), hh); }
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1 * u; ctx.beginPath(); ctx.moveTo(sx, base); ctx.lineTo(sx + sw2, base); ctx.stroke();
      font(11.5, 400); ctx.fillStyle = '#333'; ctx.textAlign = 'center'; const tm = tEnd / 60, stp = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 360].find(v => tm / v <= 10) || 720; for (let m = 0; m <= tm + 1e-6; m += stp) { ctx.beginPath(); ctx.moveTo(X(m * 60), base); ctx.lineTo(X(m * 60), base + 4 * u); ctx.stroke(); ctx.fillText(m + (m === 0 ? ' min' : ''), X(m * 60), base + 16 * u); }
      font(12, 700); const ends = [-1e9, -1e9]; for (const p of D.panels) { if (p.t == null || !isFinite(p.t)) continue; const x = X(p.t), lab = fT(p.t), lw2 = ctx.measureText(lab).width, xl = Math.max(sx + lw2 / 2, Math.min(sx + sw2 - lw2 / 2, x)), lvl = xl - lw2 / 2 > ends[0] + 4 * u ? 0 : xl - lw2 / 2 > ends[1] + 4 * u ? 1 : -1, yt = top - 3 * u + (lvl === 1 ? 12 * u : 0);
        ctx.strokeStyle = '#a4532c'; ctx.lineWidth = 1.8 * u; ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, top + (lvl === 1 ? 14 * u : 2 * u)); ctx.stroke(); if (lvl < 0) continue; ends[lvl] = xl + lw2 / 2;
        ctx.fillStyle = '#fff'; ctx.fillRect(xl - lw2 / 2 - 2 * u, yt - 10 * u, lw2 + 4 * u, 12.5 * u); ctx.fillStyle = '#a4532c'; ctx.fillText(lab, xl, yt); }
      ctx.textAlign = 'left'; }
    // north point and scale bar, under the legend (every map is to the same scale, north up)
    { const mpp = wid / mw, want = LW * 0.85 * mpp, pow = Math.pow(10, Math.floor(Math.log10(want))), len = [5, 2, 1].map(m => m * pow).find(v => v <= want) || pow, bw = len / mpp; let y = Math.min(Math.max(D._legendEnd + 8 * u, ay + ah - 96 * u), ay + ah - 84 * u); const nx = lx + 12 * u;
      ctx.fillStyle = '#000'; ctx.beginPath(); ctx.moveTo(nx, y); ctx.lineTo(nx + 9 * u, y + 30 * u); ctx.lineTo(nx, y + 23 * u); ctx.lineTo(nx - 9 * u, y + 30 * u); ctx.closePath(); ctx.fill(); font(14, 700); ctx.fillText('N', nx + 14 * u, y + 20 * u);
      y += 52 * u; ctx.lineWidth = 1 * u; ctx.strokeStyle = '#000'; for (let i = 0; i < 4; i++) { ctx.fillStyle = i % 2 ? '#fff' : '#000'; ctx.fillRect(lx + bw / 4 * i, y, bw / 4, 5 * u); } ctx.strokeRect(lx, y, bw, 5 * u); font(11.5, 400); ctx.fillStyle = '#111'; ctx.fillText('0', lx - 2 * u, y + 19 * u); ctx.textAlign = 'right'; ctx.fillText(len + ' m', lx + bw + 4 * u, y + 19 * u); ctx.textAlign = 'left'; }
    return rects;
  }
  /* a page of words and numbers for a report: T { heading, sub, sub2, foot, cols: [[{ title, rows: [[label, value]] }, …], …], notes: [text, …] } */
  function drawSummary(ctx, PW, PH, T) {
    const u = T.u || PW / 1400, FONT = '"Arial Narrow","Liberation Sans Narrow",Arial,Helvetica,sans-serif', font = (px, w) => { ctx.font = (w || 400) + ' ' + (px * u).toFixed(2) + 'px ' + FONT; }, M = 22 * u;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PW, PH); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.fillStyle = '#111'; font(23, 700); ctx.fillText(T.heading, M, M + 20 * u); font(13.5, 400); ctx.fillStyle = '#333'; ctx.fillText(T.sub || '', M, M + 40 * u); if (T.sub2) { ctx.textAlign = 'right'; ctx.fillText(T.sub2, PW - M, M + 20 * u); ctx.textAlign = 'left'; }
    ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5 * u; ctx.beginPath(); ctx.moveTo(M, M + 52 * u); ctx.lineTo(PW - M, M + 52 * u); ctx.stroke(); font(10.5, 400); ctx.fillStyle = '#555'; ctx.fillText(T.foot || '', M, PH - M + 4 * u);
    const nc = T.cols.length, gap = 40 * u, cw = (PW - 2 * M - gap * (nc - 1)) / nc, wrap = (t, w) => { const out = []; let line = ''; for (const wd of String(t).split(' ')) { if (line && ctx.measureText(line + ' ' + wd).width > w) { out.push(line); line = wd; } else line = line ? line + ' ' + wd : wd; } out.push(line); return out; }; let yMax = 0;
    T.cols.forEach((blocks, c) => { const x = M + c * (cw + gap); let y = M + 86 * u;
      for (const B of blocks) { ctx.fillStyle = '#a4532c'; font(14.5, 700); ctx.fillText(B.title.toUpperCase(), x, y); ctx.strokeStyle = '#999'; ctx.lineWidth = 0.8 * u; ctx.beginPath(); ctx.moveTo(x, y + 6 * u); ctx.lineTo(x + cw, y + 6 * u); ctx.stroke(); y += 26 * u;
        for (const r of B.rows) { font(14, 400); ctx.fillStyle = '#444'; ctx.fillText(r[0], x, y); font(14, 700); ctx.fillStyle = '#111'; const L = wrap(r[1], cw * 0.56); L.forEach((l, i) => ctx.fillText(l, x + cw * 0.44, y + i * 18 * u)); y += (18 * L.length + 5) * u; } y += 20 * u; } if (y > yMax) yMax = y; });
    let y = Math.max(yMax + 4 * u, PH * 0.6); if (T.notes && T.notes.length) { ctx.fillStyle = '#a4532c'; font(14.5, 700); ctx.fillText('HOW TO READ THIS', M, y); y += 24 * u; font(13.5, 400); ctx.fillStyle = '#222'; for (const t of T.notes) { ctx.fillRect(M + 2 * u, y - 6.5 * u, 4 * u, 4 * u); for (const l of wrap(t, PW - 2 * M - 16 * u)) { ctx.fillText(l, M + 14 * u, y); y += 18 * u; } y += 7 * u; } }
  }
  // pages of pictures as one PDF: pages [{ data (the bytes of a JPEG), w, h }], each filling a page of wPt × hPt points
  function pdfOfJpegs(pages, wPt, hPt, title) {
    const enc = new TextEncoder(), parts = [], offs = []; let len = 0; const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; }, obj = (i, body) => { offs[i] = len; put(i + ' 0 obj\n'); body(); put('\nendobj\n'); }, n = pages.length, info = 3 + n * 3;
    put('%PDF-1.4\n%Griddy\n'); obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>')); obj(2, () => put('<< /Type /Pages /Count ' + n + ' /Kids [' + pages.map((p, k) => (3 + k * 3) + ' 0 R').join(' ') + '] >>'));
    pages.forEach((p, k) => { const a = 3 + k * 3, c = 'q ' + wPt + ' 0 0 ' + hPt + ' 0 0 cm /Im0 Do Q';
      obj(a, () => put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + wPt + ' ' + hPt + '] /Resources << /XObject << /Im0 ' + (a + 1) + ' 0 R >> >> /Contents ' + (a + 2) + ' 0 R >>'));
      obj(a + 1, () => { put('<< /Type /XObject /Subtype /Image /Width ' + p.w + ' /Height ' + p.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.data.length + ' >>\nstream\n'); put(p.data); put('\nendstream'); });
      obj(a + 2, () => put('<< /Length ' + c.length + ' >>\nstream\n' + c + '\nendstream')); });
    obj(info, () => put('<< /Title (' + String(title || 'Griddy').replace(/[^\x20-\x7e]/g, '-').replace(/[()\\]/g, '') + ') /Producer (Griddy) >>'));
    const xref = len; put('xref\n0 ' + (info + 1) + '\n0000000000 65535 f \n'); for (let i = 1; i <= info; i++) put(String(offs[i]).padStart(10, '0') + ' 00000 n \n'); put('trailer\n<< /Size ' + (info + 1) + ' /Root 1 0 R /Info ' + info + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return new Blob(parts, { type: 'application/pdf' });
  }
  return { CMP, DIV, drawSummary, pdfOfJpegs, PAL, QTY, MIN_D, bandCols, field, renderMap, critical, drawSheet, fT, fB };
}
