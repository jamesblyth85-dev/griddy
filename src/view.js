/* Griddy view: the WebGL scene (ground, water, flow tracers, rain, pits and pipes) and its camera. No libraries. */
function GriddyView(canvas, Core) {
  'use strict';
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  const RAMPS = {
    depth: ['#d6eaff', '#9dc8f7', '#519ced', '#2370cd', '#0f4a96', '#0a2d63'],
    vel: ['#fbe0c2', '#f6b77c', '#ec8a3e', '#d2601c', '#9c3f17', '#55200d'],
    wse: ['#d5f5ec', '#7fdcc6', '#00a888', '#007a66', '#004d40'],
    haz: ['#fff3b0', '#fdc45c', '#f58b3c', '#e24d3b', '#a8215f', '#4d1161'],
    tint: ['#75836a', '#9aa583', '#c2be9c', '#d8cfb8', '#ece6da']
  };

  /* ---------- small matrix kit (column major) */
  const M4 = {
    persp(fy, asp, n, f) { const t = 1 / Math.tan(fy / 2), o = new Float32Array(16); o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f); return o; },
    ortho(l, r, b, t, n, f) { const o = new Float32Array(16); o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n); o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1; return o; },
    look(e, c, u) { let fx = c[0] - e[0], fy = c[1] - e[1], fz = c[2] - e[2], l = Math.hypot(fx, fy, fz); fx /= l; fy /= l; fz /= l; let sx = fy * u[2] - fz * u[1], sy = fz * u[0] - fx * u[2], sz = fx * u[1] - fy * u[0]; l = Math.hypot(sx, sy, sz); sx /= l; sy /= l; sz /= l;
      const ux = sy * fz - sz * fy, uy = sz * fx - sx * fz, uz = sx * fy - sy * fx, o = new Float32Array(16); o[0] = sx; o[4] = sy; o[8] = sz; o[1] = ux; o[5] = uy; o[9] = uz; o[2] = -fx; o[6] = -fy; o[10] = -fz; o[12] = -(sx * e[0] + sy * e[1] + sz * e[2]); o[13] = -(ux * e[0] + uy * e[1] + uz * e[2]); o[14] = fx * e[0] + fy * e[1] + fz * e[2]; o[15] = 1; return o; },
    mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; },
    inv(m) { const o = new Float32Array(16), a = m, b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6], b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
      let d = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06; if (!d) return null; d = 1 / d;
      o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d; o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
      o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d; o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
      o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d; o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
      o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d; o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d; return o; },
    pt(m, x, y, z) { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w, w]; }
  };

  /* ---------- shaders */
  const prog = (vs, fs) => { const mk = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, '#version 300 es\nprecision highp float;\n' + s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const U = {}; return { p, u: n => (n in U ? U[n] : (U[n] = gl.getUniformLocation(p, n))) }; };
  const pTerr = prog(`layout(location=0) in vec3 aPos; layout(location=1) in vec2 aGrad; layout(location=2) in vec2 aPad; uniform mat4 uMVP; uniform float uEx, uZ0; uniform vec4 uUV; out vec3 vN; out float vZ; out vec2 vUV; out vec2 vPad; out vec2 vXY;
    void main(){ vec3 p = vec3(aPos.xy, (aPos.z - uZ0) * uEx); vZ = aPos.z; vPad = aPad; vXY = aPos.xy; vN = vec3(-aGrad * uEx, 1.0); vUV = aPos.xy * uUV.xy + uUV.zw; gl_Position = uMVP * vec4(p, 1.0); }`,
    `in vec3 vN; in float vZ; in vec2 vUV; in vec2 vPad; in vec2 vXY; uniform sampler2D uLut, uTex, uDirt; uniform int uMode; uniform vec2 uZr; uniform vec3 uL; uniform float uCInt, uCon, uEx, uPadOn, uCut; uniform sampler2D uPM; uniform vec4 uPMB; out vec4 o;
    void main(){ if (uCut > 0.5) { vec2 t = (vXY - uPMB.xy) / uPMB.zw; if (t.x > 0.0 && t.y > 0.0 && t.x < 1.0 && t.y < 1.0 && texture(uPM, t).r > 0.5) discard; }   /* (under the earthworks and round them the grid's own surface gives way to their finer one) */
      vec3 n = normalize(vN); float d = max(dot(n, uL), 0.0); vec3 c, aer = texture(uTex, vUV).rgb, tin = texture(uLut, vec2(clamp((vZ - uZr.x) / (uZr.y - uZr.x), 0.0, 1.0), 0.5)).rgb;
      if (uMode == 1) c = aer * (0.72 + 0.4 * d);
      else if (uMode == 2) c = tin * (0.5 + 0.62 * d);
      else c = vec3(0.86, 0.85, 0.82) * (0.46 + 0.66 * d);
      if (vPad.x > 0.5 && uPadOn > 0.5) {   /* earthworks: new ground, worked earth whatever the ground around it wears: a photograph-like earth (made in the page), twice over at two scales so it does not repeat, the batters darker and raked down the slope */
        float bt = step(0.5, vPad.y); vec2 q = bt > 0.5 ? vec2(vXY.x * 0.8 - vXY.y * 0.6, vXY.x * 0.6 + vXY.y * 0.8) : vXY; vec3 e1 = texture(uDirt, q / 3.2).rgb, e2 = texture(uDirt, q / 23.0 + 0.37).rgb;
        vec3 e = e1 * (0.72 + 0.56 * dot(e2, vec3(0.333))); e *= bt > 0.5 ? vec3(0.86, 0.82, 0.78) : vec3(1.0); c = e * (0.48 + 0.66 * d); }
      if (uCon > 0.0) { float f = vZ / uCInt, w = max(fwidth(f), 1e-6), lv = smoothstep(0.0004, 0.002, length(vN.xy) / uEx), ae = uMode == 1 ? 1.0 : 0.0, d1 = abs(fract(f - 0.5) - 0.5) / w, f5 = f / 5.0, w5 = max(fwidth(f5), 1e-6), d5 = abs(fract(f5 - 0.5) - 0.5) / w5;   /* (lv: no line on dead-level ground, where a contour would smear into a blotch) */
        float dense = clamp(1.0 - w * 2.2, 0.0, 1.0), dense5 = clamp(1.0 - w5 * 2.2, 0.0, 1.0);
        if (uMode == 1) {   /* on the aerial photo: a light line with a dark edge either side, so it reads on light ground and dark alike; every fifth one bolder */
          float k1 = lv * dense * uCon, k5 = lv * dense5 * uCon, e1 = k1 * (1.0 - smoothstep(1.2, 2.6, d1)), e5 = k5 * (1.0 - smoothstep(1.9, 3.6, d5)), l1 = k1 * (1.0 - smoothstep(0.35, 1.25, d1)), l5 = k5 * (1.0 - smoothstep(0.7, 1.9, d5));
          c = mix(c, vec3(0.03, 0.03, 0.04), max(e1 * 0.62, e5 * 0.8)); c = mix(c, vec3(1.0, 0.97, 0.82), max(l1 * 0.9, l5)); }
        else { float l1 = lv * (1.0 - smoothstep(0.0, 1.1, d1)), l5 = lv * (1.0 - smoothstep(0.0, 1.7, d5)); c = mix(c, vec3(0.1), max(l1 * 0.3 * dense, l5 * 0.55 * dense5) * uCon); } }
      o = vec4(c, 1.0); }`);
  const pWat = prog(`layout(location=0) in vec3 aPos; layout(location=2) in vec2 aHS; uniform mat4 uMVP; uniform float uEx, uZ0, uBias; out float vH; out float vS; out vec3 vW;
    void main(){ vec3 p = vec3(aPos.xy, (aPos.z + aHS.x - uZ0) * uEx + uBias); vH = aHS.x; vS = aHS.y; vW = p; gl_Position = uMVP * vec4(p, 1.0); }`,
    `in float vH; in float vS; in vec3 vW; uniform sampler2D uLut; uniform int uMode; uniform vec2 uR; uniform float uMin, uAlpha; uniform vec3 uL, uEye; out vec4 o;
    void main(){ vec3 gx = dFdx(vW), gy = dFdy(vW); if (vH < uMin * 0.6) discard; float a = smoothstep(uMin * 0.6, uMin * 1.5, vH), t;
      if (uMode == 1) { float d = vH, v = vS, dv = d * v; float k = (d <= 0.3 && v <= 2.0 && dv <= 0.3) ? 1.0 : (d <= 0.5 && v <= 2.0 && dv <= 0.6) ? 2.0 : (d <= 1.2 && v <= 2.0 && dv <= 0.6) ? 3.0 : (d <= 2.0 && v <= 2.0 && dv <= 1.0) ? 4.0 : (d <= 4.0 && v <= 4.0 && dv <= 4.0) ? 5.0 : 6.0; t = (k - 0.5) / 6.0; }
      else if (uMode == 2) { if (vS < 0.5) discard; t = (floor(vS + 0.5) - 0.5) / 6.0; }
      else t = clamp((vS - uR.x) / (uR.y - uR.x), 0.0, 1.0);
      vec3 col = texture(uLut, vec2(t, 0.5)).rgb, n = normalize(cross(gx, gy)); if (n.z < 0.0) n = -n;
      vec3 V = normalize(uEye - vW); float spec = pow(max(dot(reflect(-uL, n), V), 0.0), 70.0) * 0.4, fres = pow(1.0 - max(dot(n, V), 0.0), 3.0) * 0.22;
      col = col * (0.84 + 0.16 * max(dot(n, uL), 0.0)) + vec3(spec) + fres * vec3(0.62, 0.76, 0.9);
      o = vec4(col, a * uAlpha); }`);
  const pFlat = prog(`layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in vec4 aCol; uniform mat4 uMVP; uniform float uEx, uZ0, uOff; uniform vec4 uUV; out vec3 vN; out vec4 vC; out vec2 vUV; out vec3 vP;
    void main(){ vN = aNor; vC = aCol; vP = aPos; vec2 o = length(aNor) > 2.5 ? normalize(aNor.xy) * uOff : vec2(0.0); vUV = (aPos.xy + o) * uUV.xy + uUV.zw;   /* (the side of a building, marked by a normal of length three, takes the photograph just outside it) */ gl_Position = uMVP * vec4(aPos.xy, (aPos.z - uZ0) * uEx, 1.0); }`,
    `in vec3 vN; in vec4 vC; in vec2 vUV; in vec3 vP; uniform vec3 uL; uniform float uAlpha; uniform int uAer; uniform sampler2D uTex, uRock; out vec4 o;
    void main(){ float d = max(dot(normalize(vN), uL), 0.0); vec3 c = vC.rgb * (0.5 + 0.6 * d);
      if (length(vN) > 3.5) {   /* rock (a check dam), marked by a normal of length four: the rock picture laid on from above and from the side, blended by how the face is turned */
        vec3 n = normalize(vN), w = pow(abs(n), vec3(3.0)); w /= (w.x + w.y + w.z); vec3 r = texture(uRock, vP.yz / 2.6).rgb * w.x + texture(uRock, vP.xz / 2.6 + 0.5).rgb * w.y + texture(uRock, vP.xy / 2.6 + 0.25).rgb * w.z;
        c = r * (0.5 + 0.8 * d); }
      else if (uAer == 1 && vN.z > 1.5) c = texture(uTex, vUV).rgb * (0.74 + 0.4 * d); else if (uAer == 1 && length(vN) > 2.5) c = texture(uTex, vUV).rgb * (0.58 + 0.42 * d);   /* (a roof, marked by a normal of length two, wears the aerial photograph) */
      o = vec4(c, vC.a * uAlpha); }`);
  const pLine = prog(`layout(location=0) in vec4 aPos; uniform mat4 uMVP; uniform float uPt; out float vA; void main(){ vA = aPos.w; gl_Position = uMVP * vec4(aPos.xyz, 1.0); gl_PointSize = uPt; }`,
    `in float vA; uniform vec4 uCol; out vec4 o; void main(){ o = vec4(uCol.rgb, uCol.a * vA); }`);

  const lut = (stops, nearest) => { const n = nearest ? stops.length : 256, d = new Uint8Array(n * 4), C = stops.map(hex);
    for (let i = 0; i < n; i++) { let c; if (nearest) c = C[i]; else { const f = i / (n - 1) * (C.length - 1), a = Math.min(C.length - 2, Math.floor(f)), t = f - a; c = [0, 1, 2].map(k => C[a][k] + (C[a + 1][k] - C[a][k]) * t); } d[i * 4] = c[0] * 255; d[i * 4 + 1] = c[1] * 255; d[i * 4 + 2] = c[2] * 255; d[i * 4 + 3] = 255; }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
  const LUT = { depth: lut(RAMPS.depth), vel: lut(RAMPS.vel), wse: lut(RAMPS.wse), haz: lut(RAMPS.haz, true), tint: lut(RAMPS.tint) };

  /* ---------- scene state */
  const V = { sg: null, ex: 1, z0: 0, zBase: 0, ext: 100, cam: { tx: 0, ty: 0, tz: 0, dist: 300, az: -28, el: 34, plan: false, fit: 300 }, terr: null, skirt: null, net: null, aerial: null,
    opt: { terrain: 'tint', contours: true, cint: 1, water: true, flow: true, rain: true, net: true, layer: 'depth', max: false, minD: 0.02, range: [0, 1] }, D: null, rainI: 0, mats: null, dirty: true };
  const L = (() => { const l = [-0.45, 0.55, 0.7], n = Math.hypot(...l); return l.map(v => v / n); })();
  const buf = (data, usage) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW); return b; };
  const free = o => { if (!o) return; for (const k of ['vao', 'pos', 'grad', 'idx', 'hs', 'b', 'col']) { const x = o[k]; if (!x) continue; if (k === 'vao') gl.deleteVertexArray(x); else gl.deleteBuffer(x); } };
  const wx = i => (i - (V.sg.W - 1) / 2) * V.sg.dx, wy = j => (j - (V.sg.H - 1) / 2) * V.sg.dx;   // grid column / row -> scene metres (origin at the middle of the surface)
  const wz = z => (z - V.z0) * V.ex;

  // the earthworks drawn finer than the grid (Core.padSurface): a patch of surface in the grid's own form, laid where the pads change the ground and a cell and a half round that
  function setPadMesh(L) {
    if (V.padMesh) { if (V.padMesh.tex) gl.deleteTexture(V.padMesh.tex); gl.deleteBuffer(V.padMesh.pos); gl.deleteBuffer(V.padMesh.grad); gl.deleteBuffer(V.padMesh.col); gl.deleteBuffer(V.padMesh.idx); gl.deleteVertexArray(V.padMesh.vao); V.padMesh = null; } V.dirty = true; const sg = V.sg; if (!sg || !L) return;
    const W = L.W, H = L.H, N = W * H, d = L.d, ox = L.x0 - (sg.x0 + (sg.W - 1) / 2 * sg.dx), oy = L.y0 - (sg.y0 + (sg.H - 1) / 2 * sg.dx), Z = L.Z, ch = new Uint8Array(N), m = Math.ceil(1.6 * sg.dx / d);
    for (let k = 0; k < N; k++) ch[k] = L.F[k] > 0 ? 1 : 0; const tmp = new Uint8Array(N), near = new Uint8Array(N);
    for (let j = 0; j < H; j++) { let last = -1e9; for (let i = 0; i < W; i++) { if (ch[j * W + i]) last = i; if (i - last <= m) tmp[j * W + i] = 1; } last = 1e9; for (let i = W - 1; i >= 0; i--) { if (ch[j * W + i]) last = i; if (last - i <= m) tmp[j * W + i] = 1; } }
    for (let i = 0; i < W; i++) { let last = -1e9; for (let j = 0; j < H; j++) { if (tmp[j * W + i]) last = j; if (j - last <= m) near[j * W + i] = 1; } last = 1e9; for (let j = H - 1; j >= 0; j--) { if (tmp[j * W + i]) last = j; if (last - j <= m) near[j * W + i] = 1; } }
    const pos = new Float32Array(N * 3), grad = new Float32Array(N * 2), pd = new Float32Array(N * 2), ok = k => Z[k] === Z[k];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i, z = ok(k) ? Z[k] : sg.zmin; pos[k * 3] = ox + i * d; pos[k * 3 + 1] = oy + j * d; pos[k * 3 + 2] = z; pd[k * 2] = 0.5 + Math.max(-2, Math.min(2, L.SC[k])) * 25; pd[k * 2 + 1] = 0.5 + Math.max(-5, Math.min(5, L.SD[k]));   /* (fields, not flags, so the edges fall between the points and run smooth) */
      const l = i > 0 && ok(k - 1), r = i < W - 1 && ok(k + 1), s2 = j > 0 && ok(k - W), n = j < H - 1 && ok(k + W); grad[k * 2] = ((r ? Z[k + 1] : z) - (l ? Z[k - 1] : z)) / (((l ? 1 : 0) + (r ? 1 : 0)) || 1) / d; grad[k * 2 + 1] = ((n ? Z[k + W] : z) - (s2 ? Z[k - W] : z)) / (((s2 ? 1 : 0) + (n ? 1 : 0)) || 1) / d; }
    const idx = []; for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) { const a = j * W + i, b = a + 1, c = a + W, e = c + 1; if (!(ok(a) && ok(b) && ok(c) && ok(e))) continue; if (!(near[a] || near[b] || near[c] || near[e])) continue; idx.push(a, b, e, a, e, c); }
    if (!idx.length) return; const M = V.padMesh = { n: idx.length, pos: buf(pos), grad: buf(grad), col: buf(pd), vao: gl.createVertexArray() }; gl.bindVertexArray(M.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, M.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ARRAY_BUFFER, M.grad); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ARRAY_BUFFER, M.col); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    M.idx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, M.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW); gl.bindVertexArray(null);
    // where the grid's surface is to give way: the lattice points the patch is laid round, as a picture the terrain looks up (one texel per point, centred on it)
    const mk = new Uint8Array(N); for (let k = 0; k < N; k++) mk[k] = near[k] && ok(k) ? 255 : 0; M.tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, M.tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, mk); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const [k2, v2] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k2, v2); gl.activeTexture(gl.TEXTURE0); M.box = [ox - d / 2, oy - d / 2, W * d, H * d];
  }
  function setGrid(sg, ex, keep) {   // keep: the same grid with new levels (earthworks): the aerial and the camera stay as they are
    setPadMesh(null); free(V.terr); free(V.water); free(V.skirt); free(V.solids); free(V.gauge); V.terr = V.water = V.skirt = V.solids = V.gauge = null; V.sg = sg; V.D = null; if (V.aerial && !keep) { gl.deleteTexture(V.aerial); V.aerial = null; } if (!sg) { V.dirty = true; return; }
    const W = sg.W, H = sg.H, N = W * H, dx = sg.dx, act = sg.act, zb = sg.zb, pos = new Float32Array(N * 3), grad = new Float32Array(N * 2);
    V.z0 = (sg.zmin + sg.zmax) / 2; V.ext = Math.max(W, H) * dx; V.ex = ex || 1; V.zBase = sg.zmin - Math.max(0.6, (sg.zmax - sg.zmin) * 0.12);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i, a = act[k], z = a ? zb[k] : sg.zmin; pos[k * 3] = wx(i); pos[k * 3 + 1] = wy(j); pos[k * 3 + 2] = z;
      if (a) { const l = i > 0 && act[k - 1], r = i < W - 1 && act[k + 1], s = j > 0 && act[k - W], n = j < H - 1 && act[k + W]; grad[k * 2] = ((r ? zb[k + 1] : z) - (l ? zb[k - 1] : z)) / (((l ? 1 : 0) + (r ? 1 : 0)) || 1) / dx; grad[k * 2 + 1] = ((n ? zb[k + W] : z) - (s ? zb[k - W] : z)) / (((s ? 1 : 0) + (n ? 1 : 0)) || 1) / dx; } }
    // a very big grid is drawn through every second (or third) cell: a screen has no more points to show than that, and the triangles are a quarter as many
    const st = V.stride = N > 6000000 ? 3 : N > 2200000 ? 2 : 1, idx = new Uint32Array(Math.ceil((W - 1) / st) * Math.ceil((H - 1) / st) * 6); let m = 0;
    for (let j = 0; j < H - 1; j += st) for (let i = 0; i < W - 1; i += st) { const i2 = Math.min(i + st, W - 1), j2 = Math.min(j + st, H - 1), a = j * W + i, b = j * W + i2, c = j2 * W + i, d = j2 * W + i2; if (act[a] && act[b] && act[c] && act[d]) { idx[m++] = a; idx[m++] = b; idx[m++] = d; idx[m++] = a; idx[m++] = d; idx[m++] = c; } }
    const T = V.terr = { n: m, pos: buf(pos), grad: buf(grad), vao: gl.createVertexArray() }; gl.bindVertexArray(T.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, T.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ARRAY_BUFFER, T.grad); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    if (sg.pad) { const pd = new Float32Array(N * 2); for (let k = 0; k < N; k++) { const mk = sg.pad[k]; if (mk) { pd[k * 2] = 1; if (mk === 2) pd[k * 2 + 1] = 1; } } T.col = buf(pd); gl.bindBuffer(gl.ARRAY_BUFFER, T.col); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0); }   // (where the earthworks are)
    T.idx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, T.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.subarray(0, m), gl.STATIC_DRAW);
    const Wt = V.water = { n: m, hsArr: new Float32Array(N * 2), vao: gl.createVertexArray() }; Wt.hs = buf(Wt.hsArr, gl.DYNAMIC_DRAW); gl.bindVertexArray(Wt.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, T.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ARRAY_BUFFER, Wt.hs); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    Wt.idx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, Wt.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.subarray(0, m), gl.STATIC_DRAW);
    // the sides of the block, where the surface ends
    const F = [], sc = [0.2, 0.19, 0.18, 1], side = (k1, k2, nx, ny) => { if (!act[k1] || !act[k2]) return; const p = k => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]], a = p(k1), b = p(k2), q = (x, y, z) => F.push(x, y, z, nx, ny, 0, sc[0], sc[1], sc[2], 1); q(a[0], a[1], a[2]); q(b[0], b[1], b[2]); q(b[0], b[1], V.zBase); q(a[0], a[1], a[2]); q(b[0], b[1], V.zBase); q(a[0], a[1], V.zBase); };
    // (every edge of the surface gets a side, so an area trimmed to a polygon stands on its own block and not on a few odd walls)
    const full = (i, j) => i >= 0 && j >= 0 && i < W - 1 && j < H - 1 && act[j * W + i] && act[j * W + i + 1] && act[(j + 1) * W + i] && act[(j + 1) * W + i + 1];
    for (let j = 0; j < H; j++) for (let i = 0; i < W - 1; i++) { const up = full(i, j), dn = full(i, j - 1); if (up !== dn) side(j * W + i, j * W + i + 1, 0, up ? -1 : 1); }
    for (let j = 0; j < H - 1; j++) for (let i = 0; i < W; i++) { const rt = full(i, j), lf = full(i - 1, j); if (rt !== lf) side(j * W + i, (j + 1) * W + i, rt ? -1 : 1, 0); }
    V.skirt = flatMesh(new Float32Array(F));
    gl.bindVertexArray(null); P.n = 0; if (!keep) fit(); V.dirty = true;
  }
  function flatMesh(arr, dyn) { const o = { n: arr.length / 10, arr, b: buf(arr, dyn ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW), vao: gl.createVertexArray() }; gl.bindVertexArray(o.vao); gl.bindBuffer(gl.ARRAY_BUFFER, o.b);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 24); gl.bindVertexArray(null); return o; }

  /* ---------- pictures made in the page (nothing is fetched): rock for the check dams, worked earth for the earthworks; both tile without a seam */
  function texOf(cv) { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const an = gl.getExtension('EXT_texture_filter_anisotropic'); if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); return t; }
  function rnd(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function noiseInto(img, N, r, amp, cell) {   // value noise that wraps round, added to an image (grey, signed)
    const g = Math.max(2, Math.round(N / cell)), G = new Float32Array(g * g).map(() => r() * 2 - 1), d = img.data, sm = t => t * t * (3 - 2 * t);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const fx = x / N * g, fy = y / N * g, i0 = Math.floor(fx), j0 = Math.floor(fy), tx = sm(fx - i0), ty = sm(fy - j0), i1 = (i0 + 1) % g, j1 = (j0 + 1) % g, a = G[j0 * g + i0], b = G[j0 * g + i1], c = G[j1 * g + i0], e = G[j1 * g + i1], v = ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty) * amp, k = (y * N + x) * 4; d[k] += v; d[k + 1] += v; d[k + 2] += v; } }
  function rockCanvas() {   // stones of quarry rock, packed with dark gaps between them, each lit from the north-west, speckled
    const N = 512, cv = document.createElement('canvas'); cv.width = cv.height = N; const x = cv.getContext('2d'), r = rnd(7); x.fillStyle = '#3d3934'; x.fillRect(0, 0, N, N);
    const cols = [[128, 122, 112], [146, 139, 128], [112, 106, 98], [158, 150, 138], [121, 112, 99], [136, 131, 124], [104, 99, 94], [150, 141, 124]], n = 15;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const cx = (i + 0.5 + (r() - 0.5) * 0.7) * N / n, cy = (j + 0.5 + (r() - 0.5) * 0.7) * N / n, R = N / n * (0.5 + r() * 0.22), k = 7 + Math.floor(r() * 4), ph = r() * 6.28, P = [];
      for (let t = 0; t < k; t++) { const a = ph + t / k * 6.283, rr = R * (0.72 + r() * 0.38); P.push([Math.cos(a) * rr, Math.sin(a) * rr]); } const c = cols[Math.floor(r() * cols.length)], v = 0.86 + r() * 0.28;
      for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) { const X = cx + ox, Y = cy + oy; if (X < -R * 1.4 || Y < -R * 1.4 || X > N + R * 1.4 || Y > N + R * 1.4) continue; x.beginPath(); P.forEach((p, t) => t ? x.lineTo(X + p[0], Y + p[1]) : x.moveTo(X + p[0], Y + p[1])); x.closePath();
        const gr = x.createRadialGradient(X - R * 0.35, Y - R * 0.4, R * 0.1, X, Y, R * 1.15), cc = m => 'rgb(' + c.map(q => Math.max(0, Math.min(255, Math.round(q * v * m)))).join(',') + ')'; gr.addColorStop(0, cc(1.28)); gr.addColorStop(0.55, cc(1.0)); gr.addColorStop(1, cc(0.56));
        x.fillStyle = gr; x.fill(); x.lineWidth = 1.6; x.strokeStyle = 'rgba(20,18,16,0.55)'; x.stroke(); } }
    const img = x.getImageData(0, 0, N, N); noiseInto(img, N, r, 14, 24); noiseInto(img, N, r, 7, 5); const d = img.data; for (let k = 0; k < d.length; k += 4) { const s = (r() - 0.5) * 26; d[k] += s; d[k + 1] += s; d[k + 2] += s; } x.putImageData(img, 0, 0); return cv;
  }
  function dirtCanvas() {   // worked earth: a sandy-brown clay, mottled, with small pebbles and clods, and faint lines of compaction
    const N = 512, cv = document.createElement('canvas'); cv.width = cv.height = N; const x = cv.getContext('2d'), r = rnd(11); x.fillStyle = 'rgb(168,132,94)'; x.fillRect(0, 0, N, N);
    const img = x.getImageData(0, 0, N, N); noiseInto(img, N, r, 22, 96); noiseInto(img, N, r, 14, 28); noiseInto(img, N, r, 9, 7); const d = img.data;
    for (let y = 0; y < N; y++) for (let k = 0; k < N; k++) { const q = (y * N + k) * 4, band = Math.sin((y + Math.sin(k / 41) * 6) / N * 6.283 * 18) * 3.5, s = (r() - 0.5) * 30 + band; d[q] += s; d[q + 1] += s * 0.92; d[q + 2] += s * 0.8; }
    x.putImageData(img, 0, 0);
    for (let t = 0; t < 900; t++) { const X = r() * N, Y = r() * N, R = 0.8 + r() * r() * 4.2, g = 90 + r() * 90, w = r() < 0.5; for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) { const px = X + ox, py = Y + oy; if (px < -6 || py < -6 || px > N + 6 || py > N + 6) continue;
      x.beginPath(); x.ellipse(px, py, R, R * (0.6 + r() * 0.4), r() * 3.14, 0, 6.283); x.fillStyle = w ? 'rgba(' + Math.round(g * 1.1) + ',' + Math.round(g * 0.95) + ',' + Math.round(g * 0.8) + ',0.85)' : 'rgba(96,70,46,0.6)'; x.fill(); if (w) { x.strokeStyle = 'rgba(60,44,30,0.5)'; x.lineWidth = 0.7; x.stroke(); } } }
    return cv;
  }
  let TEX_ROCK = null, TEX_DIRT = null; const texRock = () => TEX_ROCK || (TEX_ROCK = texOf(rockCanvas())), texDirt = () => TEX_DIRT || (TEX_DIRT = texOf(dirtCanvas()));
  /* ---------- buildings and walls as solids: what stands on the ground and turns the flow */
  const C_BW = hex('#aaa59b'), C_BR = hex('#d8d4cb'), C_WALL = hex('#a4482b'), C_WTOP = hex('#cf7a58'), C_DAM = hex('#4d5357'), C_DTOP = hex('#ffd24a'), C_EDGE = hex('#f4f1ea');
  function triangulate(R) {   // a plain outline (no holes) cut into triangles: indices into R
    const n = R.length, T = [], Q = []; if (n < 3) return T; let A = 0; for (let i = 0, j = n - 1; i < n; j = i++) A += R[j][0] * R[i][1] - R[i][0] * R[j][1];
    for (let i = 0; i < n; i++) Q.push(A > 0 ? i : n - 1 - i);
    const cr = (a, b, c) => (R[b][0] - R[a][0]) * (R[c][1] - R[a][1]) - (R[b][1] - R[a][1]) * (R[c][0] - R[a][0]);
    let guard = 0;
    while (Q.length > 3 && guard++ < 4000) { let cut = -1, flat = 0, fv = Infinity;
      for (let i = 0; i < Q.length && cut < 0; i++) { const a = Q[(i + Q.length - 1) % Q.length], b = Q[i], c = Q[(i + 1) % Q.length], k = cr(a, b, c); if (Math.abs(k) < fv) { fv = Math.abs(k); flat = i; } if (k <= 1e-9) continue; let ok = true;
        for (const p of Q) { if (p === a || p === b || p === c) continue; if (cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0) { ok = false; break; } } if (ok) cut = i; }
      if (cut < 0) { Q.splice(flat, 1); continue; }   // nothing to cut cleanly: drop the flattest corner and carry on
      T.push(Q[(cut + Q.length - 1) % Q.length], Q[cut], Q[(cut + 1) % Q.length]); Q.splice(cut, 1);
    }
    if (Q.length === 3) T.push(Q[0], Q[1], Q[2]); return T;
  }
  // o: { blds: [{ ring: [[E, N], …], z0, z1 }], walls: [{ pts: [[E, N, z], …] }], wallH } in map coordinates and real levels
  function setSolids(o) {
    free(V.solids); V.solids = null; V.dirty = true; const sg = V.sg; if (!sg || !o) return;
    const F = [], lx = x => x - (sg.x0 + (sg.W - 1) / 2 * sg.dx), ly = y => y - (sg.y0 + (sg.H - 1) / 2 * sg.dx), v = (x, y, z, n, c) => F.push(x, y, z, n[0], n[1], n[2], c[0], c[1], c[2], 1), UP = [0, 0, 1], ROOF = [0, 0, 2];
    const face = (p, q, z0p, z1p, z0q, z1q, n, c) => { v(p[0], p[1], z0p, n, c); v(q[0], q[1], z0q, n, c); v(q[0], q[1], z1q, n, c); v(p[0], p[1], z0p, n, c); v(q[0], q[1], z1q, n, c); v(p[0], p[1], z1p, n, c); };
    for (const b of o.blds || []) { const R = b.ring.map(p => [lx(p[0]), ly(p[1])]); if (R.length > 3 && Math.abs(R[0][0] - R[R.length - 1][0]) < 1e-6 && Math.abs(R[0][1] - R[R.length - 1][1]) < 1e-6) R.pop(); if (R.length < 3) continue;
      let A = 0; for (let i = 0, j = R.length - 1; i < R.length; j = i++) A += R[j][0] * R[i][1] - R[i][0] * R[j][1]; const sgn = A > 0 ? 1 : -1;
      for (let i = 0; i < R.length; i++) { const p = R[i], q = R[(i + 1) % R.length], nx = (q[1] - p[1]) * sgn, ny = -(q[0] - p[0]) * sgn, l = Math.hypot(nx, ny) || 1; face(p, q, b.z0, b.z1, b.z0, b.z1, [3 * nx / l, 3 * ny / l, 0], C_BW); }
      const T = triangulate(R), up = b.plain ? UP : ROOF; for (let i = 0; i < T.length; i++) v(R[T[i]][0], R[T[i]][1], b.z1, up, C_BR);
      const et = Math.max(0.16, Math.min(0.5, sg.dx * 0.12)), ze = b.z1 + 0.03; for (let i = 0; i < R.length; i++) { const p = R[i], q = R[(i + 1) % R.length], ex = q[0] - p[0], ey = q[1] - p[1], l = Math.hypot(ex, ey); if (!(l > 1e-6)) continue; const ox = -ey / l * et * sgn, oy = ex / l * et * sgn, a = [p[0] + ox, p[1] + oy], c = [q[0] + ox, q[1] + oy]; v(p[0], p[1], ze, UP, C_EDGE); v(q[0], q[1], ze, UP, C_EDGE); v(c[0], c[1], ze, UP, C_EDGE); v(p[0], p[1], ze, UP, C_EDGE); v(c[0], c[1], ze, UP, C_EDGE); v(a[0], a[1], ze, UP, C_EDGE); } }
    const wh = o.wallH || 1.8, th = Math.max(0.12, Math.min(0.3, sg.dx * 0.12)), C_W0 = C_WALL, C_W1 = C_WTOP;
    // a check dam: a bank of rock across the flow, its crest at the dam's level, battered about 1.5 to 1 down to the ground either side, rough along its length
    const gAt = (x, y) => { const fx = (x + (sg.W - 1) / 2 * sg.dx) / sg.dx, fy = (y + (sg.H - 1) / 2 * sg.dx) / sg.dx, i = Math.max(0, Math.min(sg.W - 1, Math.round(fx))), j = Math.max(0, Math.min(sg.H - 1, Math.round(fy))), z = sg.zb[j * sg.W + i]; return z === z ? z : null; };
    const hsh = (a, b) => { const t = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return t - Math.floor(t); }, RK = n => [n[0] * 4, n[1] * 4, n[2] * 4], RC = [1, 1, 1];
    for (const w of o.walls || []) { if (w.top == null) continue; const P0 = w.pts.map(a => [lx(a[0]), ly(a[1]), a[2]]).filter((p, i, A) => !i || Math.hypot(p[0] - A[i - 1][0], p[1] - A[i - 1][1]) > 1e-6); if (P0.length < 2) continue;
      const P = []; for (let i = 0; i + 1 < P0.length; i++) { const a = P0[i], b = P0[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(L / 0.45)); for (let j = i ? 1 : 0; j <= k; j++) P.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k, a[2] + (b[2] - a[2]) * j / k]); }
      const top = w.top, tw = Math.max(0.28, Math.min(0.55, sg.dx * 0.2)), S = [];
      for (let i = 0; i < P.length; i++) { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l, p = P[i], r1 = hsh(p[0], p[1]), r2 = hsh(p[1], p[0]), r3 = hsh(p[0] + 3.1, p[1] - 7.7);
        const hgt = Math.max(0.15, top - p[2]), hb = tw + hgt * 1.5 + 0.15, row = [];   // across it: toe, shoulder, crest, shoulder, toe
        for (const [o2, zz] of [[-hb * (0.92 + 0.16 * r1), null], [-tw * (0.85 + 0.3 * r2), top + (r3 - 0.5) * 0.09], [0, top + 0.05 + r1 * 0.08], [tw * (0.85 + 0.3 * r3), top + (r2 - 0.5) * 0.09], [hb * (0.92 + 0.16 * r2), null]]) {
          const X = p[0] + nx * o2, Y = p[1] + ny * o2, g = zz == null ? gAt(X, Y) : null; row.push([X, Y, zz == null ? (g == null ? p[2] : Math.min(g, top)) - 0.06 : zz]); } S.push(row); }
      const tri = (A, B, C, want) => { const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2]; let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; const l = Math.hypot(n[0], n[1], n[2]) || 1; n = [n[0] / l, n[1] / l, n[2] / l]; if (want ? n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0 : n[2] < 0) n = n.map(q => -q); const m = RK(n); v(A[0], A[1], A[2], m, RC); v(B[0], B[1], B[2], m, RC); v(C[0], C[1], C[2], m, RC); };
      for (let i = 0; i + 1 < S.length; i++) for (let k = 0; k < 4; k++) { const a = S[i][k], b = S[i][k + 1], c = S[i + 1][k + 1], e = S[i + 1][k]; const up = (k < 2) ? 1 : -1; if (up > 0) { tri(a, b, c); tri(a, c, e); } else { tri(a, c, b); tri(a, e, c); } }
      for (const [row, nb, s1] of [[S[0], S[1], -1], [S[S.length - 1], S[S.length - 2], 1]]) { const c0 = row[2], want = [(row[2][0] - nb[2][0]), (row[2][1] - nb[2][1]), 0]; tri(c0, row[0], row[1], want); tri(c0, row[3], row[4], want); tri(c0, row[4], row[0], want); }   // (the ends, closed, facing out)
    }
    for (const w of o.walls || []) for (let i = 0; i + 1 < w.pts.length; i++) { if (w.top != null) break; const a = w.pts[i], b = w.pts[i + 1], p = [lx(a[0]), ly(a[1])], q = [lx(b[0]), ly(b[1])], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); if (!(l > 1e-6)) continue; const n = [-dy / l, dx / l, 0], m = [-n[0], -n[1], 0], tw = w.top != null ? Math.max(0.3, Math.min(0.9, sg.dx * 0.3)) : th, ox = n[0] * tw, oy = n[1] * tw;
      const p1 = [p[0] + ox, p[1] + oy], q1 = [q[0] + ox, q[1] + oy], p2 = [p[0] - ox, p[1] - oy], q2 = [q[0] - ox, q[1] - oy], za = a[2] - 0.3, zb = b[2] - 0.3, ta = w.top != null ? w.top : a[2] + wh, tb = w.top != null ? w.top : b[2] + wh, C_WALL = w.top != null ? C_DAM : C_W0, C_WTOP = w.top != null ? C_DTOP : C_W1; if (ta < za && tb < zb) continue;
      face(p1, q1, za, ta, zb, tb, n, C_WALL); face(p2, q2, za, ta, zb, tb, m, C_WALL);
      v(p1[0], p1[1], ta, UP, C_WTOP); v(q1[0], q1[1], tb, UP, C_WTOP); v(q2[0], q2[1], tb, UP, C_WTOP); v(p1[0], p1[1], ta, UP, C_WTOP); v(q2[0], q2[1], tb, UP, C_WTOP); v(p2[0], p2[1], ta, UP, C_WTOP);
      if (i === 0) face(p1, p2, za, ta, za, ta, [-dx / l, -dy / l, 0], C_WALL); if (i === w.pts.length - 2) face(q1, q2, zb, tb, zb, tb, [dx / l, dy / l, 0], C_WALL); }
    if (F.length) V.solids = flatMesh(new Float32Array(F));
  }
  // flow gauges: a see-through screen from the ground up along each line, with a brighter band along its top and its foot
  function setGauges(list) {
    free(V.gauge); V.gauge = null; V.dirty = true; const sg = V.sg; if (!sg || !list || !list.length) return;
    const F = [], lx = x => x - (sg.x0 + (sg.W - 1) / 2 * sg.dx), ly = y => y - (sg.y0 + (sg.H - 1) / 2 * sg.dx), v = (x, y, z, n, c) => F.push(x, y, z, n[0], n[1], n[2], c[0], c[1], c[2], c[3]), SC = [0.36, 0.78, 1, 0.34], ED = [0.8, 0.95, 1, 0.95];
    const quad = (p, q, a0, a1, b0, b1, n, c) => { v(p[0], p[1], a0, n, c); v(q[0], q[1], b0, n, c); v(q[0], q[1], b1, n, c); v(p[0], p[1], a0, n, c); v(q[0], q[1], b1, n, c); v(p[0], p[1], a1, n, c); };
    for (const g of list) { const P = g.pts.filter(p => p[2] === p[2]), h = g.h || 1.5, e = Math.max(0.05, h * 0.04);
      for (let i = 0; i + 1 < P.length; i++) { const a = P[i], b = P[i + 1], p = [lx(a[0]), ly(a[1])], q = [lx(b[0]), ly(b[1])], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1, n = [-dy / l, dx / l, 0];
        quad(p, q, a[2] - 0.05, a[2] + h, b[2] - 0.05, b[2] + h, n, SC); quad(p, q, a[2] + h - e, a[2] + h, b[2] + h - e, b[2] + h, n, ED); quad(p, q, a[2] - 0.05, a[2] + e * 0.6, b[2] - 0.05, b[2] + e * 0.6, n, ED); } }
    if (F.length) V.gauge = flatMesh(new Float32Array(F));
  }

  /* ---------- pits and pipes as solids */
  const C_PIPE = hex('#8a949e'), C_FLOW = hex('#338ced'), C_FULL = hex('#e76624'), C_PIT = hex('#d2d4d6'), C_TOP = hex('#3f4248');
  function setNet(np) {
    free(V.net); V.net = null; V.np = np; if (!np || !V.sg) { V.dirty = true; return; }
    const F = [], sg = V.sg, lx = x => x - (sg.x0 + (sg.W - 1) / 2 * sg.dx), ly = y => y - (sg.y0 + (sg.H - 1) / 2 * sg.dx), v = (p, n, c) => F.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], 1);
    const quad = (a, b, c, d, n, col) => { v(a, n, col); v(b, n, col); v(c, n, col); v(a, n, col); v(c, n, col); v(d, n, col); };
    const prism = (cx, cy, z0, z1, hx, hy, round, col, top) => { const S = round ? 14 : 4, ring = []; for (let s = 0; s < S; s++) { const a = round ? s / S * 2 * Math.PI : 0; ring.push(round ? [cx + Math.cos(a) * hx, cy + Math.sin(a) * hx] : [[cx - hx, cy - hy], [cx + hx, cy - hy], [cx + hx, cy + hy], [cx - hx, cy + hy]][s]); }
      for (let s = 0; s < S; s++) { const p = ring[s], q = ring[(s + 1) % S], nx = q[1] - p[1], ny = -(q[0] - p[0]), l = Math.hypot(nx, ny) || 1; quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], [nx / l, ny / l, 0], col); }
      for (let s = 1; s < S - 1; s++) { v([ring[0][0], ring[0][1], z1], [0, 0, 1], top); v([ring[s][0], ring[s][1], z1], [0, 0, 1], top); v([ring[s + 1][0], ring[s + 1][1], z1], [0, 0, 1], top); } };
    const ranges = [];
    for (const q of np.pipes) { const a = np.pits[q.us], b = np.pits[q.ds], p0 = [lx(a.x), ly(a.y), q.usIL + q.D / 2], p1 = [lx(b.x), ly(b.y), q.dsIL + q.D / 2], d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], len = Math.hypot(...d) || 1, t = d.map(x => x / len);
      let s = [-t[1], t[0], 0], sl = Math.hypot(...s) || 1; s = s.map(x => x / sl); const w = [t[1] * s[2] - t[2] * s[1], t[2] * s[0] - t[0] * s[2], t[0] * s[1] - t[1] * s[0]], r = Math.max(q.D / 2, 0.12), S = 10, start = F.length / 10;
      for (let k = 0; k < S; k++) { const a0 = k / S * 2 * Math.PI, a1 = (k + 1) / S * 2 * Math.PI, n0 = [0, 1, 2].map(i => Math.cos(a0) * s[i] + Math.sin(a0) * w[i]), n1 = [0, 1, 2].map(i => Math.cos(a1) * s[i] + Math.sin(a1) * w[i]), P0 = (p, n) => [p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r];
        v(P0(p0, n0), n0, C_PIPE); v(P0(p1, n0), n0, C_PIPE); v(P0(p1, n1), n1, C_PIPE); v(P0(p0, n0), n0, C_PIPE); v(P0(p1, n1), n1, C_PIPE); v(P0(p0, n1), n1, C_PIPE); }
      ranges.push([start, F.length / 10 - start]); }
    const pr = [];
    // a winged headwall at each end of a culvert (and at an outlet): a wall across the end of the barrel, as wide as the barrels and as high as them with a margin over,
    // and a wing either side splayed out at 45° towards the open channel, its top falling to the ground
    const slab = (a, b, th, z0, za, zb, col) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l * th / 2, ny = dx / l * th / 2, A1 = [a[0] + nx, a[1] + ny], A2 = [a[0] - nx, a[1] - ny], B1 = [b[0] + nx, b[1] + ny], B2 = [b[0] - nx, b[1] - ny], N = [nx / (th / 2), ny / (th / 2), 0];
      quad([A1[0], A1[1], z0], [B1[0], B1[1], z0], [B1[0], B1[1], zb], [A1[0], A1[1], za], N, col); quad([B2[0], B2[1], z0], [A2[0], A2[1], z0], [A2[0], A2[1], za], [B2[0], B2[1], zb], [-N[0], -N[1], 0], col);
      quad([A2[0], A2[1], z0], [A1[0], A1[1], z0], [A1[0], A1[1], za], [A2[0], A2[1], za], [-dx / l, -dy / l, 0], col); quad([B1[0], B1[1], z0], [B2[0], B2[1], z0], [B2[0], B2[1], zb], [B1[0], B1[1], zb], [dx / l, dy / l, 0], col);
      const tn = [-(zb - za) * dx / l / l, -(zb - za) * dy / l / l, 1], tl = Math.hypot(...tn); quad([A1[0], A1[1], za], [B1[0], B1[1], zb], [B2[0], B2[1], zb], [A2[0], A2[1], za], tn.map(x => x / tl), col); };
    const headwall = p => { const k = p.out >= 0 ? p.out : p.inn && p.inn.length ? p.inn[0] : -1; if (k < 0) return false; const q = np.pipes[k], o = np.pits[p.out >= 0 ? q.ds : q.us]; let ux = p.x - o.x, uy = p.y - o.y; const ul = Math.hypot(ux, uy); if (!(ul > 1e-6)) return false; ux /= ul; uy /= ul;   // (u: out of the barrel, to the open channel)
      const sx = -uy, sy = ux, w = q.w > 0 ? q.w / 1000 : q.D, span = q.nb * w + 0.15 * (q.nb - 1), H = q.D + 0.3, il = p.out >= 0 ? q.usIL : q.dsIL, z0 = il - 0.3, zt = il + H, half = span / 2 + 0.3, X = lx(p.x), Y = ly(p.y), Lw = Math.max(0.9, 1.3 * H), g = (p.zs === p.zs ? p.zs : p.sl), zw = Math.max(Math.min(zt, g + 0.15), Math.min(zt, il + 0.35));
      slab([X - sx * half, Y - sy * half], [X + sx * half, Y + sy * half], 0.25, z0, zt, zt, C_PIT);   // (the wall, its face at the end of the barrel)
      for (const sg2 of [-1, 1]) { const a = [X + sx * half * sg2, Y + sy * half * sg2], d = [(ux + sx * sg2) / Math.SQRT2, (uy + sy * sg2) / Math.SQRT2]; slab(a, [a[0] + d[0] * Lw, a[1] + d[1] * Lw], 0.2, z0, zt, zw, C_PIT); }
      return true; };
    for (const p of np.pits) { const zt = (p.zs === p.zs ? p.zs : p.sl) + 0.04, start = F.length / 10; if (p.type === 'HW' && headwall(p)) { pr.push([start, F.length / 10 - start]); continue; } if (p.type !== 'ND') { const hx = Math.max(0.45, p.plan[0] / 2), hy = Math.max(0.45, p.plan[1] / 2), k = p.n || 1;
        // several pits side by side: in a row across the pipe leaving them (or coming in), 0.3 m apart
        let ux = 1, uy = 0; const o = p.out >= 0 ? np.pipes[p.out] : p.inn && p.inn.length ? np.pipes[p.inn[0]] : null; if (o) { const a = np.pits[o.us], b = np.pits[o.ds], L = Math.hypot(b.x - a.x, b.y - a.y); if (L > 0) { ux = -(b.y - a.y) / L; uy = (b.x - a.x) / L; } }
        const step = 2 * (Math.abs(ux) * hx + Math.abs(uy) * hy) + 0.3;
        for (let j = 0; j < k; j++) { const t = (j - (k - 1) / 2) * step; prism(lx(p.x + ux * t), ly(p.y + uy * t), Math.min(p.il - 0.15, zt - 0.4), zt, hx, hy, !!p.plan[2], C_PIT, p.inlet ? C_TOP : C_PIT); } } pr.push([start, F.length / 10 - start]); }
    V.net = flatMesh(new Float32Array(F), true); V.net.ranges = ranges; V.net.pr = pr; V.dirty = true;
  }
  function setNetState(ns) {   // colour the pipes by how full they are running, and the pits that are surcharging
    V.ns = ns; const N = V.net; if (!N || !V.np) return; const A = N.arr;
    V.np.pipes.forEach((q, k) => { const Q = ns ? ns.pipeQ[k] : 0, cap = ns ? ns.pipeCap[k] : 0, r = cap > 0 ? Q / cap : 0, c = Q < 1e-4 ? C_PIPE : r > 0.97 ? C_FULL : [0, 1, 2].map(i => C_PIPE[i] + (C_FLOW[i] - C_PIPE[i]) * Math.min(1, 0.35 + r)), R = N.ranges[k]; for (let i = R[0]; i < R[0] + R[1]; i++) { A[i * 10 + 6] = c[0]; A[i * 10 + 7] = c[1]; A[i * 10 + 8] = c[2]; } });
    gl.bindBuffer(gl.ARRAY_BUFFER, N.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, A); V.dirty = true;
  }

  /* ---------- the water on show: depth (m) and the value that colours it, at every cell */
  function setWater(h, s, D) { const W = V.water; if (!W) return; const A = W.hsArr, N = h.length; for (let k = 0; k < N; k++) { A[k * 2] = h[k]; A[k * 2 + 1] = s[k]; } gl.bindBuffer(gl.ARRAY_BUFFER, W.hs); gl.bufferSubData(gl.ARRAY_BUFFER, 0, A); V.D = D || null; P.stale = true; V.dirty = true; }
  function clearWater() { const W = V.water; if (!W) return; W.hsArr.fill(0); gl.bindBuffer(gl.ARRAY_BUFFER, W.hs); gl.bufferSubData(gl.ARRAY_BUFFER, 0, W.hsArr); V.D = null; P.n = 0; V.dirty = true; }

  /* ---------- flow tracers: specks carried by the water, each drawing a short tail */
  const P = { max: 3200, K: 8, n: 0, x: null, y: null, age: null, life: null, tr: null, out: null, wet: null, nWet: 0, vref: 0.5, stale: true, b: null, vao: null };
  P.x = new Float32Array(P.max); P.y = new Float32Array(P.max); P.age = new Float32Array(P.max); P.life = new Float32Array(P.max); P.tr = new Float32Array(P.max * P.K * 3); P.out = new Float32Array(P.max * (P.K - 1) * 8);
  const lineVao = (arr) => { const o = { b: buf(arr, gl.DYNAMIC_DRAW), vao: gl.createVertexArray() }; gl.bindVertexArray(o.vao); gl.bindBuffer(gl.ARRAY_BUFFER, o.b); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); return o; };
  { const o = lineVao(P.out); P.b = o.b; P.vao = o.vao; }
  function wetList() { const D = V.D, sg = V.sg, N = sg.W * sg.H; if (!P.wet || P.wet.length < N) P.wet = new Int32Array(N); let n = 0, vm = 0; const md = Math.max(V.opt.minD, 0.01);
    for (let k = 0; k < N; k++) { if (D.h[k] < md) continue; const s = Math.abs(D.u[k]) + Math.abs(D.v[k]); if (s > 40) { P.wet[n++] = k; if (s > vm) vm = s; } } P.nWet = n; P.vref = Math.max(0.25, vm / 1000 * 0.6); P.stale = false; }
  function spawn(p) { const sg = V.sg, k = P.wet[(Math.random() * P.nWet) | 0], i = k % sg.W, j = (k / sg.W) | 0; P.x[p] = i + Math.random(); P.y[p] = j + Math.random(); P.age[p] = 0; P.life[p] = 50 + Math.random() * 90; const z = wz(sg.zb[k] + V.D.h[k]) + 0.03 * V.ex + 0.02, X = (P.x[p] - sg.W / 2) * sg.dx, Y = (P.y[p] - sg.H / 2) * sg.dx, o = p * P.K * 3; for (let s = 0; s < P.K; s++) { P.tr[o + s * 3] = X; P.tr[o + s * 3 + 1] = Y; P.tr[o + s * 3 + 2] = z; } }
  function stepFlow(dtw) {
    const D = V.D, sg = V.sg; if (!D || !sg || !V.opt.flow || V.opt.max) { P.n = 0; return false; } if (P.stale) wetList(); if (!P.nWet) { P.n = 0; return false; }
    const want = Math.min(P.max, Math.max(60, Math.round(P.nWet * 0.45))); while (P.n < want) spawn(P.n++); if (P.n > want) P.n = want;
    const W = sg.W, H = sg.H, K = P.K, tr = P.tr, kst = 0.28 / P.vref * Math.min(2.5, dtw * 60) / 1000, md = Math.max(V.opt.minD, 0.01) * 0.5, out = P.out; let m = 0;
    for (let p = 0; p < P.n; p++) {
      let i = P.x[p] | 0, j = P.y[p] | 0, k = j * W + i; if (i < 0 || j < 0 || i >= W || j >= H || D.h[k] < md || P.age[p] > P.life[p]) { spawn(p); i = P.x[p] | 0; j = P.y[p] | 0; k = j * W + i; }
      const u = D.u[k], v = D.v[k]; if (Math.abs(u) + Math.abs(v) < 15 && P.age[p] > 12) P.age[p] += 4;
      P.x[p] += u * kst; P.y[p] += v * kst; P.age[p]++; const o = p * K * 3; tr.copyWithin(o + 3, o, o + (K - 1) * 3);
      const i2 = Math.min(W - 1, Math.max(0, P.x[p] | 0)), j2 = Math.min(H - 1, Math.max(0, P.y[p] | 0)), k2 = j2 * W + i2; tr[o] = (P.x[p] - W / 2) * sg.dx; tr[o + 1] = (P.y[p] - H / 2) * sg.dx; tr[o + 2] = wz(sg.zb[k2] + D.h[k2]) + 0.03 * V.ex + 0.02;
      const a = P.age[p] / P.life[p], fade = Math.min(1, a * 6) * Math.min(1, (1 - a) * 4);
      for (let s = 0; s < K - 1; s++) { const q = o + s * 3, a0 = fade * (1 - s / (K - 1)), a1 = fade * (1 - (s + 1) / (K - 1)); out[m++] = tr[q]; out[m++] = tr[q + 1]; out[m++] = tr[q + 2]; out[m++] = a0; out[m++] = tr[q + 3]; out[m++] = tr[q + 4]; out[m++] = tr[q + 5]; out[m++] = a1; }
    }
    P.m = m / 4; gl.bindBuffer(gl.ARRAY_BUFFER, P.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, out.subarray(0, m)); return true;
  }
  /* ---------- flow in the pipes: white streaks that run down every pipe that is carrying water, faster where the water is faster (seen through the ground) */
  const PT = { max: 5000, out: new Float32Array(5000 * 8), m: 0, ph: null }; { const o = lineVao(PT.out); PT.b = o.b; PT.vao = o.vao; }
  function stepPipes(dtw) {
    const np = V.np, ns = V.ns, sg = V.sg; if (!np || !ns || !sg || !V.opt.flow || !V.opt.net || V.opt.max) { const had = PT.m > 0; PT.m = 0; return had; }
    if (!PT.ph || PT.ph.length !== np.pipes.length) PT.ph = new Float32Array(np.pipes.length); const lx = x => x - (sg.x0 + (sg.W - 1) / 2 * sg.dx), ly = y => y - (sg.y0 + (sg.H - 1) / 2 * sg.dx), out = PT.out; let m = 0, any = false;
    for (let k = 0; k < np.pipes.length && m < out.length - 64; k++) { const q = np.pipes[k], Q = ns.pipeQ[k]; if (!(Q > 2e-4)) continue; any = true; const a = np.pits[q.us], b = np.pits[q.ds], L = q.L, vel = Math.min(6, Math.max(0.4, q.Ar > 0 ? Q / q.Ar : 0.4)), n = Math.max(1, Math.round(L / 9)), gap = L / n, dash = Math.min(gap * 0.5, 3.5);
      PT.ph[k] = (PT.ph[k] + vel * Math.min(0.1, dtw) * 5) % gap; const x0 = lx(a.x), y0 = ly(a.y), z0 = wz(q.usIL + q.D / 2), x1 = lx(b.x), y1 = ly(b.y), z1 = wz(q.dsIL + q.D / 2), al = 0.55 + 0.45 * Math.min(1, ns.pipeCap[k] > 0 ? Q / ns.pipeCap[k] : 1);
      for (let s = PT.ph[k] - gap; s < L && m < out.length - 8; s += gap) { const s0 = Math.max(0, s) / L, s1 = Math.min(L, s + dash) / L; if (s1 <= s0) continue; out[m++] = x0 + (x1 - x0) * s0; out[m++] = y0 + (y1 - y0) * s0; out[m++] = z0 + (z1 - z0) * s0; out[m++] = 0.15 * al; out[m++] = x0 + (x1 - x0) * s1; out[m++] = y0 + (y1 - y0) * s1; out[m++] = z0 + (z1 - z0) * s1; out[m++] = al; } }
    PT.m = m / 4; if (m) { gl.bindBuffer(gl.ARRAY_BUFFER, PT.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, out.subarray(0, m)); } return any || PT.m > 0;
  }
  /* ---------- rain: streaks falling over the surface, more of them the harder it rains */
  const Rn = { max: 1500, x: new Float32Array(1500), y: new Float32Array(1500), z: new Float32Array(1500), out: new Float32Array(1500 * 8), m: 0, init: false }; { const o = lineVao(Rn.out); Rn.b = o.b; Rn.vao = o.vao; }
  function stepRain(dtw) {
    const sg = V.sg; if (!sg || !V.opt.rain || !(V.rainI > 0.5) || V.opt.max) { Rn.m = 0; return false; }
    const top = wz(sg.zmax) + V.ext * 0.3, bot = wz(V.zBase), wid = sg.W * sg.dx, hei = sg.H * sg.dx, n = Math.round(Rn.max * Math.min(1, Math.max(0.06, V.rainI / 220))), fall = (top - bot) * 1.5 * Math.min(0.05, dtw), len = V.ext * 0.022, out = Rn.out; let m = 0;
    if (!Rn.init) { for (let k = 0; k < Rn.max; k++) { Rn.x[k] = (Math.random() - 0.5) * wid; Rn.y[k] = (Math.random() - 0.5) * hei; Rn.z[k] = bot + Math.random() * (top - bot); } Rn.init = true; }
    for (let k = 0; k < n; k++) { Rn.z[k] -= fall; const i = Math.min(sg.W - 1, Math.max(0, Math.round(Rn.x[k] / sg.dx + (sg.W - 1) / 2))), j = Math.min(sg.H - 1, Math.max(0, Math.round(Rn.y[k] / sg.dx + (sg.H - 1) / 2))), kc = j * sg.W + i, g = sg.act[kc] ? wz(sg.zb[kc]) : bot;
      if (Rn.z[k] < g) { Rn.x[k] = (Math.random() - 0.5) * wid; Rn.y[k] = (Math.random() - 0.5) * hei; Rn.z[k] = top - Math.random() * (top - bot) * 0.15; }
      out[m++] = Rn.x[k]; out[m++] = Rn.y[k]; out[m++] = Rn.z[k]; out[m++] = 0.9; out[m++] = Rn.x[k] + len * 0.12; out[m++] = Rn.y[k]; out[m++] = Rn.z[k] + len; out[m++] = 0.15; }
    Rn.m = m / 4; gl.bindBuffer(gl.ARRAY_BUFFER, Rn.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, out.subarray(0, m)); return true;
  }

  /* ---------- camera */
  const FOV = 35 * Math.PI / 180;
  function fit() { const sg = V.sg; if (!sg) return; const c = V.cam, wid = sg.W * sg.dx, hei = sg.H * sg.dx, asp = canvas.clientWidth / Math.max(1, canvas.clientHeight), need = Math.max(hei, wid / Math.max(0.3, asp)) * (c.plan ? 0.56 : 0.66); c.fit = need / Math.tan(FOV / 2); c.dist = c.fit; c.tx = 0; c.ty = c.plan ? 0 : -hei * 0.04; c.tz = wz(sg.zmin + (sg.zmax - sg.zmin) * 0.35); V.dirty = true; }
  function mats() {
    const c = V.cam, w = canvas.width, h = canvas.height, asp = w / Math.max(1, h), er = (c.plan ? 90 : c.el) * Math.PI / 180, ar = c.az * Math.PI / 180, ce = Math.cos(er), se = Math.sin(er);
    const dir = [-Math.sin(ar) * ce, -Math.cos(ar) * ce, se], eye = [c.tx + dir[0] * c.dist, c.ty + dir[1] * c.dist, c.tz + dir[2] * c.dist], up = se > 0.9995 ? [Math.sin(ar), Math.cos(ar), 0] : [0, 0, 1], Vm = M4.look(eye, [c.tx, c.ty, c.tz], up);
    const near = Math.max(0.3, c.dist * 0.03), far = c.dist * 4 + V.ext * 4; let Pm; if (c.plan) { const hh = c.dist * Math.tan(FOV / 2); Pm = M4.ortho(-hh * asp, hh * asp, -hh, hh, near, far); } else Pm = M4.persp(FOV, asp, near, far);
    const MVP = M4.mul(Pm, Vm); return (V.mats = { MVP, inv: M4.inv(MVP), eye, w, h });
  }
  function orbit(dx, dy) { const c = V.cam; if (c.plan) return pan(dx, dy); c.az += dx * 0.35; c.el = Math.min(89, Math.max(4, c.el + dy * 0.3)); V.dirty = true; }
  function pan(dx, dy) { const c = V.cam, ar = c.az * Math.PI / 180, k = 2 * c.dist * Math.tan(FOV / 2) / Math.max(1, canvas.clientHeight), r = [Math.cos(ar), -Math.sin(ar)], f = [Math.sin(ar), Math.cos(ar)], se = c.plan ? 1 : Math.max(0.35, Math.sin(c.el * Math.PI / 180));
    c.tx += (-r[0] * dx + f[0] * dy / se) * k; c.ty += (-r[1] * dx + f[1] * dy / se) * k; V.dirty = true; }
  function zoom(f) { const c = V.cam; c.dist = Math.min(c.fit * 6, Math.max(c.fit * 0.02, c.dist * f)); V.dirty = true; }
  function zoomAt(f, cx, cy) { const c = V.cam, d0 = c.dist, k = pick(cx, cy); zoom(f); const g = c.dist / d0; if (k >= 0 && g !== 1) { const p = cellXYZ(k); c.tx = p[0] + (c.tx - p[0]) * g; c.ty = p[1] + (c.ty - p[1]) * g; c.tz = p[2] + (c.tz - p[2]) * g; } }   // zoom about the ground under the pointer
  function setPlan(on) { V.cam.plan = !!on; if (on) V.cam.az = 0; fit(); }
  // where a point on the screen meets the ground: a cell index, or -1
  function pick(cx, cy) {
    const sg = V.sg, m = V.mats; if (!sg || !m || !m.inv) return -1; const r = canvas.getBoundingClientRect(), nx = (cx - r.left) / r.width * 2 - 1, ny = 1 - (cy - r.top) / r.height * 2, a = M4.pt(m.inv, nx, ny, -1), b = M4.pt(m.inv, nx, ny, 1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d), n = Math.min(6000, Math.ceil(len / (sg.dx * 0.5))), W = sg.W, H = sg.H;
    for (let s = 0; s <= n; s++) { const t = s / n, x = a[0] + d[0] * t, y = a[1] + d[1] * t, z = a[2] + d[2] * t, i = Math.round(x / sg.dx + (W - 1) / 2), j = Math.round(y / sg.dx + (H - 1) / 2); if (i < 0 || j < 0 || i >= W || j >= H) continue; const k = j * W + i; if (!sg.act[k]) continue; if (z <= wz(sg.zb[k] + (V.D && V.opt.water ? V.D.h[k] : 0))) return k; }
    return -1;
  }
  function pickTop(cx, cy, top) {
    const sg = V.sg, m = V.mats; if (!sg || !m || !m.inv) return -1; const r = canvas.getBoundingClientRect(), nx = (cx - r.left) / r.width * 2 - 1, ny = 1 - (cy - r.top) / r.height * 2, a = M4.pt(m.inv, nx, ny, -1), b = M4.pt(m.inv, nx, ny, 1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d), n = Math.min(8000, Math.ceil(len / (sg.dx * 0.4))), W = sg.W, H = sg.H;
    for (let s = 0; s <= n; s++) { const t = s / n, x = a[0] + d[0] * t, y = a[1] + d[1] * t, z = a[2] + d[2] * t, i = Math.round(x / sg.dx + (W - 1) / 2), j = Math.round(y / sg.dx + (H - 1) / 2); if (i < 0 || j < 0 || i >= W || j >= H) continue; const k = j * W + i; if (!sg.act[k]) continue; if (z <= wz(top[k])) return k; }
    return -1;
  }
  // the ground point under the pointer, in scene metres [x, y] (or null off the surface): for drawing on the map
  // where a ray through the screen point meets the level plane through the middle of the ground: for a point that is not over the surface
  function pickPlane(cx, cy) { const sg = V.sg, m = V.mats; if (!sg || !m || !m.inv) return null; const r = canvas.getBoundingClientRect(), nx = (cx - r.left) / r.width * 2 - 1, ny = 1 - (cy - r.top) / r.height * 2, a = M4.pt(m.inv, nx, ny, -1), b = M4.pt(m.inv, nx, ny, 1), dz = b[2] - a[2]; if (Math.abs(dz) < 1e-9) return null; const t = (wz((sg.zmin + sg.zmax) / 2) - a[2]) / dz; return t > 0 && isFinite(t) ? [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] : null; }
  function pickXY(cx, cy) {
    const sg = V.sg, m = V.mats; if (!sg || !m || !m.inv) return null; const r = canvas.getBoundingClientRect(), nx = (cx - r.left) / r.width * 2 - 1, ny = 1 - (cy - r.top) / r.height * 2, a = M4.pt(m.inv, nx, ny, -1), b = M4.pt(m.inv, nx, ny, 1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d), n = Math.min(6000, Math.ceil(len / (sg.dx * 0.5))), W = sg.W, H = sg.H;
    const under = t => { const x = a[0] + d[0] * t, y = a[1] + d[1] * t, i = Math.round(x / sg.dx + (W - 1) / 2), j = Math.round(y / sg.dx + (H - 1) / 2); if (i < 0 || j < 0 || i >= W || j >= H || !sg.act[j * W + i]) return 0; return a[2] + d[2] * t <= wz(sg.zb[j * W + i]) ? 1 : 0; };
    for (let s = 1; s <= n; s++) { if (!under(s / n)) continue; let lo = (s - 1) / n, hi = s / n; for (let k = 0; k < 8; k++) { const mid = (lo + hi) / 2; if (under(mid)) hi = mid; else lo = mid; } return [a[0] + d[0] * hi, a[1] + d[1] * hi]; }
    return null;
  }
  function projectRaw(x, y, z) { const m = V.mats; if (!m) return null; const p = M4.pt(m.MVP, x, y, z); if (p[3] <= 0) return null; return [(p[0] + 1) / 2 * canvas.clientWidth, (1 - p[1]) / 2 * canvas.clientHeight]; }
  const sceneToMap = (x, y) => { const sg = V.sg; return [x + sg.x0 + (sg.W - 1) / 2 * sg.dx, y + sg.y0 + (sg.H - 1) / 2 * sg.dx]; };
  const groundAt = (x, y) => { const sg = V.sg, i = Math.round(x / sg.dx + (sg.W - 1) / 2), j = Math.round(y / sg.dx + (sg.H - 1) / 2); return i < 0 || j < 0 || i >= sg.W || j >= sg.H || !sg.act[j * sg.W + i] ? null : sg.zb[j * sg.W + i]; };   // ground level at a scene point, or null off the surface
  function project(x, y, z) { const m = V.mats; if (!m) return null; const p = M4.pt(m.MVP, x, y, z); if (p[3] <= 0 || Math.abs(p[0]) > 1.05 || Math.abs(p[1]) > 1.05) return null; return [(p[0] + 1) / 2 * canvas.clientWidth, (1 - p[1]) / 2 * canvas.clientHeight]; }
  const cellXYZ = k => { const sg = V.sg, i = k % sg.W, j = (k / sg.W) | 0; return [wx(i), wy(j), wz(sg.zb[k] + (V.D ? V.D.h[k] : 0))]; };
  const worldXY = (E, N) => { const sg = V.sg; return [E - (sg.x0 + (sg.W - 1) / 2 * sg.dx), N - (sg.y0 + (sg.H - 1) / 2 * sg.dx)]; };

  function setAerial(bmp) { if (V.aerial) gl.deleteTexture(V.aerial); const t = V.aerial = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); const cv = document.createElement('canvas'), mx = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE)), k = Math.min(1, mx / Math.max(bmp.width, bmp.height)); cv.width = Math.max(1, Math.round(bmp.width * k)); cv.height = Math.max(1, Math.round(bmp.height * k)); cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); V.aerialCv = cv;   /* (kept, north up, for the 2D maps) through a canvas: a picture handed over as an ImageBitmap is not flipped by UNPACK_FLIP_Y, and north has to be at the top of t */
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, cv); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); V.dirty = true; }

  /* ---------- drawing */
  function draw() {
    const dpr = Math.min(2, window.devicePixelRatio || 1), cw = Math.max(2, Math.round(canvas.clientWidth * dpr)), ch = Math.max(2, Math.round(canvas.clientHeight * dpr)); if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    gl.viewport(0, 0, cw, ch); gl.clearColor(0.314, 0.314, 0.314, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); V.dirty = false; if (!V.sg || !V.terr) return;
    const m = mats(), o = V.opt, sg = V.sg; gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.depthMask(true);
    const common = (p) => { gl.useProgram(p.p); gl.uniformMatrix4fv(p.u('uMVP'), false, m.MVP); gl.uniform1f(p.u('uEx'), V.ex); gl.uniform1f(p.u('uZ0'), V.z0); gl.uniform3fv(p.u('uL'), L); };
    // ground
    common(pTerr); const mode = o.terrain === 'aerial' && V.aerial ? 1 : o.terrain === 'tint' ? 2 : 0; gl.uniform1i(pTerr.u('uMode'), mode); gl.uniform2f(pTerr.u('uZr'), sg.zmin, sg.zmax + 1e-3); gl.uniform1f(pTerr.u('uCInt'), o.cint); gl.uniform1f(pTerr.u('uCon'), o.contours ? 1 : 0); gl.uniform1f(pTerr.u('uPadOn'), o.pads === false ? 0 : 1); gl.uniform4f(pTerr.u('uUV'), 1 / (sg.W * sg.dx), 1 / (sg.H * sg.dx), 0.5, 0.5);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, LUT.tint); gl.uniform1i(pTerr.u('uLut'), 0); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, V.aerial || LUT.tint); gl.uniform1i(pTerr.u('uTex'), 1); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texDirt()); gl.uniform1i(pTerr.u('uDirt'), 2); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texRock()); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(pTerr.u('uCut'), V.padMesh ? 1 : 0); if (V.padMesh) { gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, V.padMesh.tex); gl.uniform1i(pTerr.u('uPM'), 4); gl.uniform4f(pTerr.u('uPMB'), ...V.padMesh.box); gl.activeTexture(gl.TEXTURE0); } gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2); gl.bindVertexArray(V.terr.vao); gl.drawElements(gl.TRIANGLES, V.terr.n, gl.UNSIGNED_INT, 0);
    if (V.padMesh) { gl.uniform1f(pTerr.u('uCut'), 0); gl.polygonOffset(0.5, 1); gl.bindVertexArray(V.padMesh.vao); gl.drawElements(gl.TRIANGLES, V.padMesh.n, gl.UNSIGNED_INT, 0); } gl.disable(gl.POLYGON_OFFSET_FILL);
    common(pFlat); gl.uniform1f(pFlat.u('uAlpha'), 1); gl.uniform1i(pFlat.u('uRock'), 3); if (V.skirt && V.skirt.n) { gl.bindVertexArray(V.skirt.vao); gl.drawArrays(gl.TRIANGLES, 0, V.skirt.n); }
    if (V.solids && V.solids.n && o.solids !== false) { if (mode === 1) { gl.uniform1i(pFlat.u('uAer'), 1); gl.uniform4f(pFlat.u('uUV'), 1 / (sg.W * sg.dx), 1 / (sg.H * sg.dx), 0.5, 0.5); gl.uniform1i(pFlat.u('uTex'), 1); gl.uniform1f(pFlat.u('uOff'), Math.max(0.9, sg.dx * 0.75)); } gl.bindVertexArray(V.solids.vao); gl.drawArrays(gl.TRIANGLES, 0, V.solids.n); if (mode === 1) gl.uniform1i(pFlat.u('uAer'), 0); }
    // pits and pipes: solid where they show, ghosted where the ground hides them
    if (V.net && o.net) { gl.bindVertexArray(V.net.vao); gl.drawArrays(gl.TRIANGLES, 0, V.net.n); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthFunc(gl.GREATER); gl.depthMask(false); gl.uniform1f(pFlat.u('uAlpha'), 0.5); gl.drawArrays(gl.TRIANGLES, 0, V.net.n); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); }
    // water
    if (o.water && V.D) { common(pWat); const ly = o.layer, md = o.max; gl.uniform1i(pWat.u('uMode'), ly === 'haz' ? (md ? 2 : 1) : 0); gl.uniform2f(pWat.u('uR'), o.range[0], o.range[1]); gl.uniform1f(pWat.u('uMin'), o.minD); gl.uniform1f(pWat.u('uAlpha'), ly === 'depth' ? 0.86 : 0.92); gl.uniform1f(pWat.u('uBias'), 0.004 * V.ex); gl.uniform3fv(pWat.u('uEye'), m.eye);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, LUT[ly] || LUT.depth); gl.uniform1i(pWat.u('uLut'), 0); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.bindVertexArray(V.water.vao); gl.drawElements(gl.TRIANGLES, V.water.n, gl.UNSIGNED_INT, 0); }
    // tracers and rain
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.useProgram(pLine.p); gl.uniformMatrix4fv(pLine.u('uMVP'), false, m.MVP); gl.uniform1f(pLine.u('uPt'), 2 * dpr);
    if (o.water && o.flow && P.n && P.m && V.D) { gl.uniform4f(pLine.u('uCol'), 1, 1, 1, 0.85); gl.bindVertexArray(P.vao); gl.drawArrays(gl.LINES, 0, P.m); }
    if (Rn.m) { gl.uniform4f(pLine.u('uCol'), 0.82, 0.9, 1, 0.5); gl.bindVertexArray(Rn.vao); gl.drawArrays(gl.LINES, 0, Rn.m); }
    if (PT.m && o.net && o.flow) { gl.disable(gl.DEPTH_TEST); gl.uniform4f(pLine.u('uCol'), 1, 1, 1, 0.95); gl.bindVertexArray(PT.vao); gl.drawArrays(gl.LINES, 0, PT.m); gl.enable(gl.DEPTH_TEST); }
    if (V.gauge && V.gauge.n) { common(pFlat); gl.uniform1i(pFlat.u('uAer'), 0); gl.uniform1f(pFlat.u('uAlpha'), 1); gl.bindVertexArray(V.gauge.vao); gl.drawArrays(gl.TRIANGLES, 0, V.gauge.n); }   // (the gauges last, see-through, so the water shows through them)
    gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null);
  }

  return { gl, V, RAMPS, setGrid, setPadMesh, setNet, setSolids, setGauges, triangulate, setNetState, setWater, clearWater, setAerial, stepFlow, stepPipes, PT, stepRain, draw, fit, orbit, pan, zoom, zoomAt, setPlan, pick, pickTop, pickXY, pickPlane, project, projectRaw, sceneToMap, groundAt, cellXYZ, worldXY, wz, setEx(e) { V.cam.tz *= e / V.ex; V.ex = e; V.dirty = true; }, lost: () => gl.isContextLost() };
}
