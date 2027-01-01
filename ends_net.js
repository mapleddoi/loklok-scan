/* Runs the trained network (ends_model.js): picture in, for every 4 x 4 px
 * 8 numbers out: scores for nothing, blue, red, black, plain, then where the
 * middle of the end is (in tens of px) and the logarithm of its size. */
(function (root, make) {
  const node = typeof module === "object" && module.exports;
  const api = make(node ? require("./ends_model.js") : root.LokModel);
  if (node) module.exports = api; else root.LokNet = api;
})(typeof self !== "undefined" ? self : globalThis, function (model) {
  "use strict";
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  let ready = null;

  /** Weights and program into memory, once. */
  function prepare() {
    const memory = new WebAssembly.Memory({ initial: 64 }), weights = [];
    const fused = bytes(model.fused), code = WebAssembly.validate(fused) ? fused : bytes(model.program);      // the faster one where the browser knows it
    const { exports: run } = new WebAssembly.Instance(new WebAssembly.Module(code), { env: { m: memory } });
    const whole = new Int16Array(bytes(model.weights).buffer), f = new Float32Array(memory.buffer);
    let at = 256, from = 0;                                  // in numbers; the first 1024 bytes hold the taps
    model.layers.forEach(([a, b, k], i) => {
      const put = (n, scale) => { const start = at; for (let j = 0; j < n; j++) f[at++] = whole[from++] * scale; return 4 * start; };
      weights.push([put(k * k * a * b, model.scale[2 * i]), put(b, model.scale[2 * i + 1])]);
    });
    return { memory, run, weights, free: 4 * Math.ceil(at / 4) * 4 };
  }

  /** bgr: w x h x 3 bytes, w and h multiples of 4. -> {w, h, data}; data is only good until the next call. */
  function forward(bgr, w, h) {
    ready = ready || prepare();
    const { memory, run, weights } = ready, L = model.layers;
    // a border of zeros around every layer's input saves the special case at the edge
    const plan = [];
    let at = ready.free, W = w, H = h;
    L.forEach(([a, b, k, s, d]) => {
      const pad = k === 1 ? 0 : d;
      plan.push({ at, W, H, pad, line: (W + 2 * pad) * a });
      at += 4 * (W + 2 * pad) * (H + 2 * pad) * a;
      at = (at + 15) & ~15;
      W = Math.ceil(W / s); H = Math.ceil(H / s);
    });
    const last = { at, W, H, pad: 0, line: W * L[L.length - 1][1] }, end = at + 4 * last.line * H;
    plan.push(last);
    if (end > memory.buffer.byteLength) memory.grow(Math.ceil((end - memory.buffer.byteLength) / 65536));
    const f = new Float32Array(memory.buffer), taps = new Int32Array(memory.buffer, 0, 256);
    f.fill(0, ready.free / 4, last.at / 4);
    const p0 = plan[0];
    for (let y = 0, i = 0; y < h; y++) for (let x = 0, o = p0.at / 4 + (y + p0.pad) * p0.line + p0.pad * 3; x < 3 * w; x++) f[o++] = bgr[i++] / 128 - 1;
    L.forEach(([a, b, k, s, d], i) => {
      const from = plan[i], to = plan[i + 1], row = run[`row${b / 4}`], n = k * k;
      for (let q = 0; q < n; q++) taps[q] = 4 * (k === 1 ? 0 : (((q / 3) | 0) * d * from.line + (q % 3) * d * a));
      for (let y = 0; y < to.H; y++) {
        row(from.at + 4 * y * s * from.line, 0, n, a, weights[i][0], weights[i][1], to.at + 4 * ((y + to.pad) * to.line + to.pad * b), to.W, 4 * s * a, i < L.length - 1 ? 1 : 0);
      }
    });
    return { w: last.W, h: last.H, data: f.subarray(last.at / 4, end / 4) };
  }

  return { forward };
});
