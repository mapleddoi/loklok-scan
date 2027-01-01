/* LokLok Scan - recogniser for the view from above (green disc visible).
 *
 * Port of pipeline A in prototype/stickscan.py: same steps, same thresholds.
 * Runs in the phone's Web Worker and in Node (tests). Needs OpenCV.js 4.12.
 *
 * Extra output that the Python version does not have (used by burst.js):
 *   near  - spots that narrowly failed a rule. Never counted by themselves.
 *   sharp - sharpness of the picture, to drop shaken shots.
 *   disc  - green disc in image pixels, to line up the shots of a burst.
 */
(function (root, make) {
  const api = make(typeof module === "object" && module.exports ? require("./circles.js") : root.LokCircles);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LokRecogniser = api;
})(typeof self !== "undefined" ? self : globalThis, function (circles) {
  "use strict";

  const FLANGE_MM = 120, STICK_R_MM = 2, PX_PER_MM = 9;
  /* The printed green under white light, in Display P3 numbers. This green is
   * outside sRGB: camera video cuts its red off at 0, which reads back as 71. */
  const FLANGE_BGR = { photo: [74, 159, 42], video: [74, 159, 71] };
  /* The darkest 1 % of the hole in a clean picture. Stray light in the lens
   * lifts it, and shadows deep in the hole then look like black ends. */
  const BLACK_BGR = [6, 6, 5], HOLE_MM = 20;
  const HALF_VIEW_MM = 42;               // hole radius 21.5 mm + room for leaning skewers
  const HALF = Math.trunc(HALF_VIEW_MM * PX_PER_MM), SIZE = 2 * HALF;
  const R0 = STICK_R_MM * PX_PER_MM;

  // ---- small helpers that copy Python / numpy rounding --------------------
  const rint = (v) => {                  // half to even, like np.round
    const f = Math.floor(v), d = v - f;
    return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  };
  const clip = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  /** Collects Mats and frees them together. */
  function pool() {
    const all = [];
    const keep = (m) => (all.push(m), m);
    keep.free = () => { for (const m of all) m.delete(); all.length = 0; };
    return keep;
  }

  /** Real copy of a part of a picture. (Mat.clone() in OpenCV.js only makes a
   *  second handle to the same pixels, and filters would then read outside.) */
  function cutOut(cv, keep, m, x, y, w, h) {
    const out = keep(new cv.Mat());
    keep(m.roi(new cv.Rect(x, y, w, h))).copyTo(out);
    return out;
  }

  function histMedian(hist, n) {         // np.median of 8-bit values
    const lo = (n - 1) >> 1, hi = n >> 1;
    let seen = 0, a = -1;
    for (let v = 0; v < 256; v++) {
      seen += hist[v];
      if (a < 0 && seen > lo) a = v;
      if (seen > hi) return (a + v) / 2;
    }
    return a;
  }

  function median(values) {
    const s = Float64Array.from(values).sort(), n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  /** Drop circles whose centre lies inside an already-kept circle. */
  function nms(circles, overlap) {
    const kept = [];
    for (const c of circles) {
      if (kept.every((k) => Math.hypot(c[0] - k[0], c[1] - k[1]) > overlap * Math.max(c[2], k[2]))) kept.push(c);
    }
    return kept;
  }

  // ---- strongly coloured or dark ends that Hough misses --------------------
  let ellipse5 = null;
  const kernelCache = new Map();

  function kernelOffsets(cv, size) {
    if (!kernelCache.has(size)) {
      const k = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(size, size)), h = size >> 1, o = [];
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (k.data[y * size + x]) o.push([x - h, y - h]);
      k.delete();
      o.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));   // near ones first: fails sooner
      kernelCache.set(size, { dx: Int16Array.from(o, (p) => p[0]), dy: Int16Array.from(o, (p) => p[1]) });
    }
    return kernelCache.get(size);
  }

  function colourBlobs(cv, lab, x0, y0, x1, y1, medR, painted = null) {
    const keep = pool(), w = x1 - x0, h = y1 - y0, W = lab.cols, out = [];
    if (!ellipse5) ellipse5 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
    const rules = [
      (L, a, b) => b < -12 && a < 6,                                    // blue
      (L, a, b) => a > 15 && a > b + 5,                                 // red
      (L, a, b) => L < 55 && a < 10 && a > -10 && b < 14 && b > -14,    // black
    ];
    try {
      const { dx, dy } = kernelOffsets(cv, Math.trunc(medR * 1.5) | 1);
      const limit = 4 * Math.PI * medR ** 2;
      for (const rule of rules) {
        const m = keep(new cv.Mat(h, w, cv.CV_8UC1));
        const md = m.data, src = lab.data;     // take views after allocating: wasm memory may have moved
        for (let y = 0, i = 0; y < h; y++) {
          for (let x = 0, p = ((y + y0) * W + x0) * 3; x < w; x++, i++, p += 3) {
            md[i] = rule(src[p], src[p + 1] - 128, src[p + 2] - 128) ? 255 : 0;
          }
        }
        cv.morphologyEx(m, m, cv.MORPH_OPEN, ellipse5);
        cv.morphologyEx(m, m, cv.MORPH_CLOSE, ellipse5);
        // drop big regions: an end face is a small disc
        const lbl = keep(new cv.Mat()), stats = keep(new cv.Mat()), cen = keep(new cv.Mat());
        const n = cv.connectedComponentsWithStats(m, lbl, stats, cen);
        const big = new Uint8Array(n);
        if (painted && rule !== rules[2]) painted.push({ cls: rule === rules[0] ? "b" : "r", n, label: lbl.data32S.slice(), area: Array.from({ length: n }, (_, i) => stats.data32S[i * stats.cols + 4]) });
        let any = false;
        for (let i = 1; i < n; i++) if (stats.data32S[i * stats.cols + 4] > limit) { big[i] = 1; any = true; }
        if (any) { const l = lbl.data32S, d = m.data; for (let i = 0; i < d.length; i++) if (big[l[i]]) d[i] = 0; }
        const distM = keep(new cv.Mat());
        cv.distanceTransform(m, distM, cv.DIST_L2, 5);
        const dist = distM.data32F, peaks = [], min = 0.55 * medR, f = Math.fround, eps = f(1e-3);
        for (let y = 0, i = 0; y < h; y++) {
          for (let x = 0; x < w; x++, i++) {
            const v = dist[i];
            if (v < min) continue;
            let top = true;
            for (let k = 0; k < dx.length; k++) {
              const xx = x + dx[k], yy = y + dy[k];
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              if (v < f(dist[yy * w + xx] - eps)) { top = false; break; }
            }
            if (top) peaks.push([x + x0, y + y0, v]);
          }
        }
        peaks.sort((p, q) => q[2] - p[2]);
        for (const [x, y, v] of peaks) out.push([x, y, Math.max(v, 0.8 * medR)]);
      }
    } finally { keep.free(); }
    return nms(out, 1.2);
  }

  // ---- green disc ------------------------------------------------------------
  function greenMask(hsv, out) {
    const s = hsv.data, d = out.data;
    let n = 0;
    for (let i = 0, p = 0; i < d.length; i++, p += 3) {
      const g = s[p] >= 42 && s[p] <= 92 && s[p + 1] >= 90 && s[p + 2] >= 40;
      d[i] = g ? 255 : 0;
      if (g) n++;
    }
    return n;
  }

  /** -> {cx, cy, d} of the green disc in image pixels, or null. */
  function findFlange(cv, bgr) {
    const keep = pool();
    try {
      const f = Math.min(1, 700 / Math.max(bgr.rows, bgr.cols));
      const small = keep(new cv.Mat()), hsv = keep(new cv.Mat());
      cv.resize(bgr, small, new cv.Size(0, 0), f, f, cv.INTER_AREA);
      cv.cvtColor(small, hsv, cv.COLOR_BGR2HSV);
      const h = small.rows, w = small.cols, m = keep(new cv.Mat(h, w, cv.CV_8UC1));
      greenMask(hsv, m);
      cv.morphologyEx(m, m, cv.MORPH_CLOSE, keep(cv.Mat.ones(7, 7, cv.CV_8U)));
      cv.morphologyEx(m, m, cv.MORPH_OPEN, keep(cv.Mat.ones(5, 5, cv.CV_8U)));
      const cs = keep(new cv.MatVector()), hier = keep(new cv.Mat());
      cv.findContours(m, cs, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
      let best = null, area = -1;
      for (let i = 0; i < cs.size(); i++) {
        const c = keep(cs.get(i)), a = cv.contourArea(c);
        if (a > area) { area = a; best = c; }
      }
      if (!best || area < 0.006 * h * w) return null;
      // the hull bridges skewers crossing the rim; hull points on the photo
      // border are cuts, not rim, so leave them out of the fit
      const outline = keep(cv.Mat.zeros(h, w, cv.CV_8UC1)), hull = keep(new cv.Mat()), hv = keep(new cv.MatVector());
      cv.convexHull(best, hull);
      hv.push_back(hull);
      cv.polylines(outline, hv, true, new cv.Scalar(255), 1);
      const pts = [], o = outline.data;
      for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) if (o[y * w + x]) pts.push(x, y);
      const n = pts.length / 2;
      if (n < 30) return null;
      const e = cv.fitEllipse(keep(cv.matFromArray(n, 1, cv.CV_32FC2, pts)));
      const { x: cx, y: cy } = e.center, a = Math.max(e.size.width, e.size.height), b = Math.min(e.size.width, e.size.height);
      if (!(b >= 0.8 * a)) return null;
      let on = 0;
      for (let i = 0; i < n; i++) if (Math.abs(Math.hypot(pts[2 * i] - cx, pts[2 * i + 1] - cy) / (a / 2) - 1) < 0.12) on++;
      return on / n < 0.85 ? null : { cx: cx / f, cy: cy / f, d: a / f };
    } finally { keep.free(); }
  }

  // ---- how much a circle looks like an end face ---------------------------------
  const N = 36, COS = [], SIN = [];
  for (let i = 0; i < N; i++) { COS.push(Math.cos((i * 2 * Math.PI) / N)); SIN.push(Math.sin((i * 2 * Math.PI) / N)); }
  const hists = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)];
  const good = new Uint8Array(N);

  /** Score 1 = distinct from the surroundings all round. One gap (the shaft)
   *  costs its length, further gaps cost double. */
  function rimScore(lab, x, y, r) {
    const { data, w, h } = lab;
    const x0 = Math.trunc(Math.max(0, x - r)), x1 = Math.trunc(Math.min(w, x + r + 1));
    const y0 = Math.trunc(Math.max(0, y - r)), y1 = Math.trunc(Math.min(h, y + r + 1));
    const lim = (0.6 * r) ** 2, px = [];
    for (const g of hists) g.fill(0);
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        if ((xx - x) ** 2 + (yy - y) ** 2 < lim) {
          const p = (yy * w + xx) * 3;
          px.push(p); hists[0][data[p]]++; hists[1][data[p + 1]]++; hists[2][data[p + 2]]++;
        }
      }
    }
    const n = px.length;
    if (n < 10) return { score: 0, spread: () => 99, med: [0, 0, 0] };
    const med = [histMedian(hists[0], n), histMedian(hists[1], n), histMedian(hists[2], n)];
    const dist2 = (p) => (data[p] - med[0]) ** 2 + (data[p + 1] - med[1]) ** 2 + (data[p + 2] - med[2]) ** 2;
    const ring = (k, i) => {
      const X = clip(rint(x + k * r * COS[i]), 0, w - 1), Y = clip(rint(y + k * r * SIN[i]), 0, h - 1);
      return dist2((Y * w + X) * 3);
    };
    let ok = 0;
    for (let i = 0; i < N; i++) ok += good[i] = ring(1.3, i) > 484 && ring(0.75, i) < 900 ? 1 : 0;   // 22^2, 30^2
    let run = 0, longest = 0;
    for (let i = 0; i < 2 * N; i++) { run = good[i % N] ? 0 : run + 1; if (run > longest) longest = run; }
    const bad = N - ok;
    return {
      score: (N - bad - (bad - Math.min(longest, bad))) / N, med,
      spread: () => median(px.map((p) => Math.sqrt(dist2(p)))),
    };
  }

  const STEPS = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [-1, -1, 0], [-1, 1, 0], [1, -1, 0], [1, 1, 0], [0, 0, -0.5], [0, 0, 0.5]];

  /** Nudge a circle to the position and size with the best rim score. */
  function refine(lab, x, y, r) {
    let best = rimScore(lab, x, y, r);
    for (const step of [4, 2, 1]) {
      let bx = x, by = y, br = r;
      for (const [dx, dy, dr] of STEPS) {
        const nx = x + dx * step, ny = y + dy * step, nr = r + dr * step;
        if (nr < 0.75 * R0 || nr > 1.45 * R0) continue;
        const cur = rimScore(lab, nx, ny, nr);
        if (cur.score > best.score && cur.spread() < 15) { best = cur; bx = nx; by = ny; br = nr; }
      }
      x = bx; y = by; r = br;
    }
    return { x, y, r, score: best.score, spread: best.spread(), med: best.med };
  }

  const RETRY_RIM = 0.72, DEEP_DARK = 0.11;

  /** The search above can get stuck between two skewers that touch. Dark ends
   *  suffer most, so start again from a few places around them. */
  function refineAgain(lab, f, greenL) {
    const rel = f.med[0] / greenL, C = Math.hypot(f.med[1] - 128, f.med[2] - 128);
    if (f.score >= 0.65 || f.score < 0.2 || C >= 10 || rel < 0.1 || rel > 0.5) return f;
    let best = f;
    for (const [dx, dy] of [[-6, 0], [6, 0], [0, -6], [0, 6]]) {
      const g = refine(lab, f.x + dx, f.y + dy, R0);
      if (g.score > best.score && g.spread < 15) best = { ...g, retry: true };
    }
    return best;
  }

  /** -> {cls, conf}, with cls null when it is not an end face.
   *  Then near = the colour it seems to have, if it only just failed: a worn
   *  or shiny end is a clean circle but not one even colour. */
  function classify(med, score, spread, greenL) {
    const L = med[0], a = med[1] - 128, b = med[2] - 128;
    const C = Math.hypot(a, b), hue = (Math.atan2(b, a) * 180) / Math.PI, rel = L / greenL;
    if (a < -18 && b > 5) return { cls: null };                  // bare flange
    const cls = C < 8 ? "k" : b < -8 && a < 8 ? "b" : hue >= -40 && hue < 48 && C >= 15 ? "r" : hue >= 48 && hue <= 115 ? "n" : "?";
    // k: as dark as the empty hole, so only a clean, complete rim makes it a skewer
    const rim = cls === "k" && rel >= 0.16 ? 0.45 : 0.65;
    const [dark, bright] = { k: [0.085, 0.6], b: [0.65, 9], r: [0.38, 9], n: [0.8, 9], "?": [0.6, 9] }[cls];
    if (spread > 12 || score < rim || !(rel > dark && rel < bright)) {
      const close = spread <= 16 && score >= Math.max(rim - 0.1, spread > 12 ? 0.75 : 0) && rel > dark * 0.9 && rel < bright * 1.05;
      return { cls: null, near: close ? cls : null };
    }
    if (cls === "k") return { cls, conf: Math.min(1, (score - 0.45) / 0.3) };
    if (cls === "?") return { cls, conf: 0 };
    const sure = (score - 0.6) / 0.3;                            // borderline rim -> "?"
    return { cls, conf: Math.min(1, sure, cls === "b" ? (C - 8) / 10 : cls === "r" ? (48 - hue) / 10 : (hue - 45) / 15) };
  }

  /** Blue or red paint with no skewer of that colour found on it: something was
   *  missed there. -> spots to ask about, at the outer end of the paint. */
  function unexplained(painted, sticks) {
    const out = [], reach = Math.trunc(1.5 * R0), enough = 0.8 * Math.PI * R0 * R0;
    for (const { cls, n, label, area } of painted) {
      const seen = new Uint8Array(n);
      for (const s of sticks) {
        if (s.cls !== cls) continue;
        const X = Math.round(s.x), Y = Math.round(s.y);
        for (let y = Math.max(0, Y - reach); y <= Math.min(SIZE - 1, Y + reach); y++) {
          for (let x = Math.max(0, X - reach); x <= Math.min(SIZE - 1, X + reach); x++) seen[label[y * SIZE + x]] = 1;
        }
      }
      const open = area.map((a, i) => (i && a >= enough && !seen[i] ? { far: -1, x: 0, y: 0, sx: 0, sy: 0 } : null));
      if (!open.some(Boolean)) continue;
      for (let y = 0, p = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++, p++) {
          const o = open[label[p]];
          if (!o) continue;
          o.sx += x; o.sy += y;
          const d = Math.hypot(x - HALF, y - HALF);
          if (d > o.far) { o.far = d; o.x = x; o.y = y; }
        }
      }
      open.forEach((o, i) => {
        if (!o) return;
        const dx = o.sx / area[i] - o.x, dy = o.sy / area[i] - o.y, k = Math.min(1, R0 / (Math.hypot(dx, dy) || 1));
        out.push({ x: o.x + k * dx, y: o.y + k * dy, r: R0, score: 0, med: [0], cls, conf: 0 });
      });
    }
    return out;
  }

  // ---- main ------------------------------------------------------------------
  let holeIndex = null;
  function holePixels() {
    if (!holeIndex) {
      const list = [], r = HOLE_MM * PX_PER_MM;
      for (let y = 0; y < SIZE; y += 2) for (let x = 0; x < SIZE; x += 2) if (Math.hypot(x - HALF, y - HALF) < r) list.push(y * SIZE + x);
      holeIndex = Uint32Array.from(list);
    }
    return holeIndex;
  }

  /** Cut out the hole area at PX_PER_MM and undo the colour of the light. */
  function normalise(cv, keep, bgr, disc, source) {
    const flange = FLANGE_BGR[source];
    const { cx, cy, d } = disc, s = (PX_PER_MM * FLANGE_MM) / d;
    // crop first so a large photo stays cheap to blur
    const pad = Math.trunc(HALF / s) + 8;
    const ox = Math.trunc(Math.max(0, cx - pad)), oy = Math.trunc(Math.max(0, cy - pad));
    const ex = Math.min(bgr.cols, Math.trunc(cx + pad)), ey = Math.min(bgr.rows, Math.trunc(cy + pad));
    let src = cutOut(cv, keep, bgr, ox, oy, ex - ox, ey - oy);
    if (s < 1) { const t = keep(new cv.Mat()); cv.GaussianBlur(src, t, new cv.Size(0, 0), 0.45 / s); src = t; }
    const M = keep(cv.matFromArray(2, 3, cv.CV_64F, [s, 0, HALF - s * (cx - ox), 0, s, HALF - s * (cy - oy)].map(Math.fround)));
    const work = keep(new cv.Mat());
    cv.warpAffine(src, work, M, new cv.Size(SIZE, SIZE), cv.INTER_LINEAR);
    // the flange is always the same green: use it to undo exposure and colour cast
    const hsv = keep(new cv.Mat()), green = keep(new cv.Mat(SIZE, SIZE, cv.CV_8UC1));
    cv.cvtColor(work, hsv, cv.COLOR_BGR2HSV);
    const n = greenMask(hsv, green), px = work.data, g = green.data;
    if (n / g.length > 0.05) {
      const hole = source === "video" ? holePixels() : null;
      for (let c = 0; c < 3; c++) {
        const hist = new Uint32Array(256);
        for (let i = 0; i < g.length; i++) if (g[i]) hist[px[i * 3 + c]]++;
        const gain = clip(flange[c] / Math.max(histMedian(hist, n), 1), 0.6, 1.8), lut = new Uint8Array(256);
        // the flange keeps its value, the darkest part of the hole goes back to black
        let black = 0, k = 1;
        if (hole) {
          hist.fill(0);
          for (const i of hole) hist[px[i * 3 + c]]++;
          for (let left = hole.length / 100; left > hist[black]; black++) left -= hist[black];
          k = (flange[c] - BLACK_BGR[c]) / (flange[c] - clip(black * gain, BLACK_BGR[c], 0.5 * flange[c]));
        }
        for (let v = 0; v < 256; v++) lut[v] = Math.trunc(clip(flange[c] + (v * gain - flange[c]) * k, 0, 255));
        for (let i = c; i < px.length; i += 3) px[i] = lut[px[i]];
      }
    }
    return { work, green, nGreen: n, s };
  }

  /** Variance of the Laplacian over the hole area: drops when a shot is shaken. */
  function sharpness(cv, keep, gray) {
    const lap = keep(new cv.Mat());
    cv.Laplacian(gray, lap, cv.CV_16S, 3);
    const d = lap.data16S;
    let s = 0, q = 0;
    for (let i = 0; i < d.length; i++) { s += d[i]; q += d[i] * d[i]; }
    return q / d.length - (s / d.length) ** 2;
  }

  function detectOnDisc(cv, bgr, disc, { source = "video", strict = false }) {
    const keep = pool();
    try {
      const { work, green, nGreen, s } = normalise(cv, keep, bgr, disc, source);
      const lab8 = keep(new cv.Mat()), hsv = keep(new cv.Mat()), gray = keep(new cv.Mat()), labB = keep(new cv.Mat());
      cv.cvtColor(work, lab8, cv.COLOR_BGR2Lab);
      cv.cvtColor(work, hsv, cv.COLOR_BGR2HSV);
      cv.cvtColor(work, gray, cv.COLOR_BGR2GRAY);
      cv.GaussianBlur(lab8, labB, new cv.Size(3, 3), 0);
      let greenL = 140;
      if (nGreen) {
        const hist = new Uint32Array(256), l = lab8.data, g = green.data;
        for (let i = 0; i < g.length; i++) if (g[i]) hist[l[i * 3]]++;
        greenL = histMedian(hist, nGreen);
      }

      const painted = strict ? null : [], cands = colourBlobs(cv, lab8, 0, 0, SIZE, SIZE, R0, painted);
      const channel = (m, c) => {
        const o = keep(new cv.Mat(SIZE, SIZE, cv.CV_8UC1)), a = m.data, b = o.data;
        for (let i = 0; i < b.length; i++) b[i] = a[i * 3 + c];
        return o;
      };
      const stretch = (m) => { cv.normalize(m, m, 0, 255, cv.NORM_MINMAX); return m; };
      const blurred = keep(new cv.Mat());
      for (const ch of [() => gray, () => channel(hsv, 2), () => channel(work, 2), () => channel(work, 0),
        () => stretch(channel(lab8, 1)), () => stretch(channel(lab8, 2))]) {
        cv.GaussianBlur(ch(), blurred, new cv.Size(5, 5), 1.5);
        // a skewer top is closer to the lens than the flange, so it may look bigger
        for (const list of circles.findCircles(cv, blurred, 1.5, Math.trunc(0.8 * R0), [[100, 0.55], [60, 0.35]],
          Math.trunc(0.8 * R0), Math.trunc(1.45 * R0))) cands.push(...list);
      }

      // near-duplicates: refine only the best of each spot
      const lab = { data: labB.data, w: SIZE, h: SIZE };   // no Mat is created below, so this view stays valid
      const scored = cands.map((c) => ({ c, sc: rimScore(lab, ...c).score })).sort((p, q) => q.sc - p.sc);
      const found = [], near = [];
      for (const [x, y, r] of nms(scored.filter((t) => t.sc > 0.15).map((t) => t.c), 0.35)) {
        const f = strict ? refine(lab, x, y, r) : refineAgain(lab, refine(lab, x, y, r), greenL);
        const c = classify(f.med, f.score, f.spread, greenL);
        // found only by trying again, or nearly as dark as the hole: could be a shadow
        const weak = !strict && ((f.retry && f.score < RETRY_RIM) || (c.cls === "k" && f.med[0] < DEEP_DARK * greenL));
        if (c.cls && !weak) found.push({ ...f, cls: c.cls, conf: c.conf });
        else if (c.cls || c.near) near.push({ ...f, cls: c.cls || c.near, conf: 0 });
      }
      const apart = (st, list) => list.every((k) => Math.hypot(st.x - k.x, st.y - k.y) > 1.25 * Math.max(st.r, k.r));
      const byScore = (p, q) => q.score - p.score;
      const sticks = [], almost = [];
      for (const st of found.sort(byScore)) if (apart(st, sticks)) sticks.push(st);
      for (const st of near.sort(byScore)) if (apart(st, sticks) && apart(st, almost)) almost.push(st);
      if (painted) almost.push(...unexplained(painted, [...sticks, ...almost]));
      sticks.sort((p, q) => rint(p.y / (2 * R0)) - rint(q.y / (2 * R0)) || p.x - q.x);

      const finish = (st) => ({
        x: (st.x - HALF) / s + disc.cx, y: (st.y - HALF) / s + disc.cy, r: st.r / s,
        cls: st.conf < 0.35 ? "?" : st.cls, guess: st.cls, conf: st.conf, score: st.score, light: st.med[0] / greenL,
      });
      return { disc, sticks: sticks.map(finish), near: almost.map(finish), sharp: sharpness(cv, keep, gray) };
    } finally { keep.free(); }
  }

  /** bgr: CV_8UC3 Mat in Display P3 numbers. -> {disc, sticks, near, sharp}; disc null = no green disc seen.
   *  source: "video" (camera, was sRGB) or "photo" (a P3 photo file).
   *  strict: exactly the steps of the Python version, for comparing the two. */
  function detect(cv, bgr, options = {}) {
    const disc = findFlange(cv, bgr);
    return disc ? detectOnDisc(cv, bgr, disc, options) : { disc: null, sticks: [], near: [], sharp: 0 };
  }

  return { detect, findFlange, _shared: { pool, cutOut, rint, clip, median, nms, colourBlobs, rimScore, refine, sharpness, R0 } };
});
