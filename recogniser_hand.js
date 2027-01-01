/* LokLok Scan - recogniser for a bundle of skewers held in the hand, ends
 * towards the camera. No green disc, no fixed distance: the ends themselves
 * give the scale.
 *
 * 1. locate: clear circles in the middle of the picture -> size of an end and
 *    where the bundle is
 * 2. cut the bundle out at a fixed size (radius 18 px) and propose ends
 * 3. judge every proposal by its rim and colour, with the same rim score as the
 *    view from above (recogniser.js)
 *
 * disc in the result is made up (120 mm across, a skewer is 4 mm): it gives the
 * rest of the app the scale and the middle of the bundle. */
(function (root, make) {
  const node = typeof module === "object" && module.exports;
  const api = make(node ? require("./circles.js") : root.LokCircles, node ? require("./recogniser.js") : root.LokRecogniser);
  if (node) module.exports = api; else root.LokHand = api;
})(typeof self !== "undefined" ? self : globalThis, function (circles, top) {
  "use strict";
  const { pool, cutOut, median, nms, colourBlobs, rimScore, refine, sharpness, R0 } = top._shared;
  const SIZES = [[0.5, 9, 60], [0.25, 48, 150]];   // search at this scale for ends with this radius, px of the camera picture
  const LINK = 6;                           // ends of one bundle are at most this many radii apart
  const MAX_SIDE = 1500;                    // largest cut-out at the fixed size

  function groups(items, limit) {
    const left = new Set(items), out = [];
    for (const start of items) {
      if (!left.delete(start)) continue;
      const g = [start];
      for (let i = 0; i < g.length; i++) for (const o of left) if (Math.hypot(o.x - g[i].x, o.y - g[i].y) < limit * Math.max(o.r, g[i].r)) { left.delete(o); g.push(o); }
      out.push(g);
    }
    return out;
  }

  /** edge, low: change of colour across the rim; half, and three quarters of it, have at least this much.
   *  Skin and blurred background have little. streak: see below. */
  function crisp(lab, f) {
    const { data, w, h } = lab, L = (x, y) => data[(Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 3];
    const P = (x, y) => (Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 3;
    const v = [];
    for (let i = 0; i < 36; i++) {
      const c = Math.cos((i * Math.PI) / 18), s = Math.sin((i * Math.PI) / 18);
      let top = 0;
      for (let k = 0.8; k < 1.25; k += 0.1) {
        const p = P(f.x + k * f.r * c, f.y + k * f.r * s), q = P(f.x + (k * f.r + 3) * c, f.y + (k * f.r + 3) * s);
        top = Math.max(top, Math.hypot(data[p] - data[q], data[p + 1] - data[q + 1], data[p + 2] - data[q + 2]));
      }
      v.push(top);
    }
    // one direction (1) or none (0): the side of a skewer has streaks and a shade along it, an end has not
    let xx = 0, yy = 0, xy = 0;
    const R = 0.75 * f.r;
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      if (x * x + y * y > R * R) continue;
      const gx = L(f.x + x + 2, f.y + y) - L(f.x + x - 2, f.y + y), gy = L(f.x + x, f.y + y + 2) - L(f.x + x, f.y + y - 2);
      xx += gx * gx; yy += gy * gy; xy += gx * gy;
    }
    const streak = Math.hypot(xx - yy, 2 * xy) / (xx + yy + 1);
    return { streak, edge: median(v), low: v.sort((a, b) => a - b)[9] };
  }

  const view8 = (m) => ({ data: m.data, w: m.cols, h: m.rows });

  /** ends: [{x, y, r, light}] -> what to cut out of the picture, and at which size and exposure. */
  function frame(ends, roi) {
    const r = median(ends.map((t) => t.r)), pad = 9 * r, xs = ends.map((t) => t.x), ys = ends.map((t) => t.y);
    const light = ends.map((t) => t.light).sort((a, b) => a - b);      // black ends lie below the chosen share
    return { r, light: light[Math.floor(0.6 * (light.length - 1))],
      x0: Math.max(0, Math.floor(Math.min(...xs) - pad)), x1: Math.min(roi.cols, Math.ceil(Math.max(...xs) + pad)),
      y0: Math.max(0, Math.floor(Math.min(...ys) - pad)), y1: Math.min(roi.rows, Math.ceil(Math.max(...ys) + pad)) };
  }

  /** The brightest colour channel in the middle of an end. */
  function lightOf(m, x, y, r) {
    const R = Math.max(1, Math.round(r * 0.5)), X = Math.round(x), Y = Math.round(y), px = m.data;
    return Math.max(...[0, 1, 2].map((c) => {
      const v = [];
      for (let yy = Math.max(0, Y - R); yy <= Math.min(m.rows - 1, Y + R); yy++) for (let xx = Math.max(0, X - R); xx <= Math.min(m.cols - 1, X + R); xx++) v.push(px[(yy * m.cols + xx) * 3 + c]);
      return median(v);
    }));
  }

  /** First look at the whole roi. -> frame() of the bundle, or null. */
  function locate(cv, keep, roi) {
    const found = [], small = keep(new cv.Mat()), lab = keep(new cv.Mat()), blurred = keep(new cv.Mat());
    for (const [f, rMin, rMax] of SIZES) {
      cv.resize(roi, small, new cv.Size(0, 0), f, f, cv.INTER_AREA);
      cv.cvtColor(small, lab, cv.COLOR_BGR2Lab);
      const plane = keep(new cv.Mat(small.rows, small.cols, cv.CV_8UC1)), circle = [];
      for (const c of [0, 1, 2]) {
        for (let i = 0, d = plane.data, s = lab.data; i < d.length; i++) d[i] = s[i * 3 + c];
        if (c) cv.normalize(plane, plane, 0, 255, cv.NORM_MINMAX);
        cv.GaussianBlur(plane, blurred, new cv.Size(3, 3), 0.8);
        circle.push(...circles.findCircles(cv, blurred, 1.5, 8, [[100, 0.7]], Math.round(rMin * f), Math.round(rMax * f)).flat());
      }
      const view = view8(lab);
      for (const [x, y, r] of circle) {
        const s = rimScore(view, x, y, r).score;
        if (s < 0.55) continue;
        found.push([x / f, y / f, r / f, s, lightOf(small, x, y, r)]);
      }
    }
    const good = nms(found.sort((a, b) => b[3] - a[3]), 0.7).map(([x, y, r, s, light]) => ({ x, y, r, s, light }));
    if (!good.length) return null;
    // the bundle: the group with the most ends of about the same size
    let best = null;
    for (const seed of good) {
      const like = good.filter((g) => g.r > 0.7 * seed.r && g.r < 1.4 * seed.r);
      for (const g of groups(like, LINK)) {
        const sum = g.reduce((a, t) => a + t.s, 0);
        if (!best || sum > best.sum + 1e-9) best = { sum, g };
      }
    }
    return frame(best.g, roi);
  }

  /** Blue or red paint with no end of that colour on it: an end was missed.
   *  -> spots to ask about, in the middle of the paint. */
  function unexplained(painted, sticks, w, h) {
    const out = [], reach = Math.trunc(1.5 * R0), limit = [0.8 * Math.PI * R0 * R0, 12 * Math.PI * R0 * R0];
    for (const { cls, n, label, area } of painted) {
      const seen = new Uint8Array(n);
      for (const s of sticks) {
        if (s.cls !== cls) continue;
        const X = Math.round(s.x), Y = Math.round(s.y);
        for (let y = Math.max(0, Y - reach); y <= Math.min(h - 1, Y + reach); y++) for (let x = Math.max(0, X - reach); x <= Math.min(w - 1, X + reach); x++) seen[label[y * w + x]] = 1;
      }
      const sum = area.map((a, i) => (i && a >= limit[0] && a <= limit[1] && !seen[i] ? [0, 0] : null));
      if (!sum.some(Boolean)) continue;
      for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) { const o = sum[label[p]]; if (o) { o[0] += x; o[1] += y; } }
      sum.forEach((o, i) => { if (o) out.push({ x: o[0] / area[i], y: o[1] / area[i], r: R0, score: 0, med: [0, 128, 128], cls, conf: -1 }); });
    }
    return out;
  }

  /** ref: lightness of the coloured and plain ends. -> {cls, conf} */
  function colour(f, ref) {
    const L = f.med[0], a = f.med[1] - 128, b = f.med[2] - 128, C = Math.hypot(a, b), hue = (Math.atan2(b, a) * 180) / Math.PI;
    // black paint often has a blue shine, but is much darker and paler than blue paint
    if (C < 15 && L < 60) return { cls: "k", conf: Math.min(1, (66 - L) / 12, (16 - C) / 5) };
    if (C < 12 && L < 0.8 * ref) return { cls: "k", conf: Math.max(0, Math.min(1, (0.68 * ref - L) / (0.1 * ref), (12 - C) / 4)) };
    if ((b < -5 && a < 10) || (C > 14 && hue > -130 && hue < -55)) return { cls: "b", conf: Math.min(1, (C - 14.5) / 4) };
    if (C < 9) return { cls: "?", guess: "n", conf: 0 };     // a clean circle of no clear colour: ask
    if (hue >= -50 && hue < 40) return { cls: "r", conf: Math.min(1, (C - 9) / 8, (41 - hue) / 7) };
    if (L > 2.2 * ref) return { cls: "?", guess: null, conf: 0 };   // much brighter than the ends: often the hand seen through a gap
    if (hue >= 40 && hue <= 120) return { cls: "n", conf: Math.min(1, (C - 7) / 6, (hue - 39) / 7) };
    return { cls: null, conf: 0 };
  }

  const MIN_RIM = 0.3, MAX_SPREAD = 20;     // below / above this it is never an end
  const SURE = 1.2, NEAR = -0.6;            // see endness()
  const APART = 1.15;                       // ends at different heights can cover each other a little
  const LIGHT = 110;                        // an end's brightest colour channel after evening out the exposure

  /** How much a circle looks like an end (0 = as likely as not). Rim all round,
   *  one even colour, crisp rim, no streaks. The weights come from a fit on the
   *  hand-held photos (tests/fit_hand.py); only shape, not colour, so that it
   *  does not learn this one room. */
  const endness = (f) => -3.9 + 1.91 * f.score - 0.21 * f.spread + 0.028 * Math.min(f.edge, 60) + 0.339 * Math.min(f.low, 40) - 4.89 * f.streak;

  const gainFor = (light) => Math.min(1.8, Math.max(0.5, LIGHT / Math.max(light, 1)));

  /** Cuts out the bundle so that every end has radius R0 and the usual brightness, and judges every circle in it. */
  function findEnds(cv, keep, roi, at, options) {
    let s = R0 / at.r;
    s = Math.min(s, MAX_SIDE / Math.max(at.x1 - at.x0, at.y1 - at.y0));
    const cut = cutOut(cv, keep, roi, at.x0, at.y0, at.x1 - at.x0, at.y1 - at.y0), work = keep(new cv.Mat());
    cv.resize(cut, work, new cv.Size(0, 0), s, s, s < 1 ? cv.INTER_AREA : cv.INTER_LINEAR);
    const w = work.cols, h = work.rows, gain = gainFor(at.light);
    for (let i = 0, d = work.data; i < d.length; i++) d[i] = Math.min(255, d[i] * gain);
    const lab8 = keep(new cv.Mat()), hsv = keep(new cv.Mat()), gray = keep(new cv.Mat()), labB = keep(new cv.Mat()), blurred = keep(new cv.Mat());
    cv.cvtColor(work, lab8, cv.COLOR_BGR2Lab); cv.cvtColor(work, hsv, cv.COLOR_BGR2HSV); cv.cvtColor(work, gray, cv.COLOR_BGR2GRAY);
    cv.GaussianBlur(lab8, labB, new cv.Size(3, 3), 0);
    const painted = [], cands = colourBlobs(cv, lab8, 0, 0, w, h, R0, painted);
    const channel = (m, c) => { const o = keep(new cv.Mat(h, w, cv.CV_8UC1)), a = m.data, b = o.data; for (let i = 0; i < b.length; i++) b[i] = a[i * 3 + c]; return o; };
    const stretch = (m) => { cv.normalize(m, m, 0, 255, cv.NORM_MINMAX); return m; };
    for (const ch of [() => gray, () => channel(hsv, 1), () => channel(work, 2), () => channel(work, 0), () => stretch(channel(lab8, 1)), () => stretch(channel(lab8, 2))]) {
      cv.GaussianBlur(ch(), blurred, new cv.Size(5, 5), 1.5);
      for (const list of circles.findCircles(cv, blurred, 1.5, Math.trunc(0.8 * R0), [[100, 0.55], [60, 0.35]], Math.trunc(0.7 * R0), Math.trunc(1.5 * R0))) cands.push(...list);
    }
    const lab = { data: labB.data, w, h };
    const scored = cands.map((c) => ({ c, sc: rimScore(lab, ...c).score })).sort((p, q) => q.sc - p.sc);
    const ends = [], raw = options.raw ? [] : null;
    for (const [x, y, r] of nms(scored.filter((t) => t.sc > 0.15).map((t) => t.c), 0.35)) {
      const f = refine(lab, x, y, r);
      if (f.score < MIN_RIM || f.spread > MAX_SPREAD) continue;
      Object.assign(f, crisp(lab, f));
      f.q = endness(f);
      if (raw) raw.push({ x: f.x / s + at.x0, y: f.y / s + at.y0, v: [f.score, f.spread, f.edge, f.low, f.r, ...f.med, f.streak, f.q] });
      if (f.q >= NEAR) ends.push(f);
    }
    return { ends, raw, s, w, h, gain, work, gray, painted };
  }

  function detect(cv, bgr, options = {}) {
    const keep = pool(), none = { disc: null, sticks: [], near: [], sharp: 0 };
    try {
      // the guide circle is in the middle: only look there
      const side = Math.min(bgr.cols, bgr.rows), ox = (bgr.cols - side) >> 1, oy = (bgr.rows - side) >> 1;
      const roi = cutOut(cv, keep, bgr, ox, oy, side, side);
      let at = locate(cv, keep, roi);
      if (!at) return none;
      let look = findEnds(cv, keep, roi, at, options);
      // all ends together tell size and exposure better than the first look: wrong by much -> again
      const sure = look.ends.filter((f) => f.q >= SURE);
      if (sure.length >= 4) {
        const { s, gain, work } = look;
        const better = frame(sure.map((f) => ({ x: f.x / s + at.x0, y: f.y / s + at.y0, r: f.r / s, light: lightOf(work, f.x, f.y, f.r) / gain })), roi);
        const off = (p, q) => Math.max(p / q, q / p);
        if (off(better.r, at.r) > 1.12 || off(gainFor(better.light), gain) > 1.15) { at = better; look = findEnds(cv, keep, roi, at, options); }
      }
      const { ends, s, w, h, gray, painted } = look, raw = options.raw ? look.raw.map((q) => ({ x: q.x + ox, y: q.y + oy, v: q.v })) : null;
      ends.sort((p, q) => q.q - p.q);
      const lights = ends.filter((f) => f.q >= SURE && Math.hypot(f.med[1] - 128, f.med[2] - 128) > 14).map((f) => f.med[0]);
      const ref = lights.length ? median(lights) : 130;
      let sticks = [];
      for (const f of ends) {
        const c = colour(f, ref);
        if (!c.cls || sticks.some((k) => Math.hypot(k.x - f.x, k.y - f.y) < APART * R0)) continue;
        sticks.push({ ...f, cls: c.cls, guess: c.guess, conf: f.q >= SURE ? Math.min(c.conf, f.q / 4) : -1 });
      }
      sticks.push(...unexplained(painted, sticks, w, h));
      const bundle = groups(sticks, LINK).sort((p, q) => q.reduce((a, t) => a + t.score, 0) - p.reduce((a, t) => a + t.score, 0))[0];
      if (!bundle) return none;
      const finish = (t) => ({ x: t.x / s + at.x0 + ox, y: t.y / s + at.y0 + oy, r: t.r / s, cls: t.conf < 0.3 ? "?" : t.cls, guess: t.cls === "?" ? t.guess || null : t.cls, conf: Math.max(0, t.conf), score: t.score });
      const all = bundle.sort((p, q) => Math.round(p.y / (2 * R0)) - Math.round(q.y / (2 * R0)) || p.x - q.x);
      const out = all.filter((t) => t.conf >= 0).map(finish), near = all.filter((t) => t.conf < 0).map(finish);
      if (!out.length) return none;
      const mid = (v) => (Math.min(...v) + Math.max(...v)) / 2;
      return { disc: { cx: mid(out.map((t) => t.x)), cy: mid(out.map((t) => t.y)), d: 60 * median(out.map((t) => t.r)), free: true }, sticks: out, near, raw, sharp: sharpness(cv, keep, gray) };
    } finally { keep.free(); }
  }

  return { detect };
});
