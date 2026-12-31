/* Circle finder: same algorithm and constants as cv.HoughCircles with
 * HOUGH_GRADIENT_ALT in OpenCV 4.12 (modules/imgproc/src/hough.cpp, Apache-2.0),
 * rewritten so that each possible centre only looks at edge points near it
 * instead of all edge points of the picture. Same circles, much faster.
 * tests/test_circles.py checks it against OpenCV. */
(function (root, make) {
  const api = make();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LokCircles = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const f32 = Math.fround;
  const rint = (v) => { const f = Math.floor(v), d = v - f; return d < 0.5 ? f : d > 0.5 ? f + 1 : f + (f & 1); };
  const pop = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  const MIN_COUNT = 10, ARC_DELTA = 80, ARC_EPS = 0.03, AREA_OFFSET = 4000, ARC2CLUSTER = 0.06, MERGE = 0.075, MAXC = 10;
  const DEG = f32(180 / Math.PI), EPS = f32(2.220446049250313e-16);
  const P1 = f32(f32(0.9997878412794807) * DEG), P3 = f32(f32(-0.3258083974640975) * DEG);
  const P5 = f32(f32(0.1555786518463281) * DEG), P7 = f32(f32(-0.04432655554792128) * DEG);

  function fastAtan2(y, x) {
    const ax = Math.abs(x), ay = Math.abs(y);
    let a;
    if (ax >= ay) { const c = f32(ay / f32(ax + EPS)), q = f32(c * c); a = f32(f32(f32(f32(f32(f32(f32(P7 * q) + P5) * q) + P3) * q) + P1) * c); }
    else { const c = f32(ax / f32(ay + EPS)), q = f32(c * c); a = f32(90 - f32(f32(f32(f32(f32(f32(f32(P7 * q) + P5) * q) + P3) * q) + P1) * c)); }
    if (x < 0) a = f32(180 - a);
    if (y < 0) a = f32(360 - a);
    return a;
  }

  let buf = null;
  function buffers(w, h) {
    if (!buf || buf.w !== w || buf.h !== h) {
      const n = w * h;
      buf = { w, h, mask: new Uint8Array((w + 2) * (h + 2)), stack: new Int32Array(n * 8 + 8),
        // every edge point plus one stop marker per group of points
        nx: new Int32Array(2 * n + 1), ny: new Int32Array(2 * n + 1), gx: new Int32Array(2 * n + 1), gy: new Int32Array(2 * n + 1),
        order: new Int32Array(2 * n + 1), sel: new Int32Array(n) };
    }
    return buf;
  }

  const rw = new Float64Array(MAXC), wt = new Int32Array(MAXC), lo = new Int32Array(MAXC), hi = new Int32Array(MAXC);

  /** gray: CV_8UC1 Mat. params: [[canny, minCos2], ...]. -> one list of [x, y, r] per entry. */
  function findCircles(cv, gray, dp, minDist, params, minRadius, maxRadius) {
    const Dx = new cv.Mat(), Dy = new cv.Mat(), edges = new cv.Mat();
    try {
      cv.Scharr(gray, Dx, cv.CV_16S, 1, 0);
      cv.Scharr(gray, Dy, cv.CV_16S, 0, 1);
      return params.map(([canny, minCos2]) => {
        cv.Canny1(Dx, Dy, edges, canny / 2, canny, true);
        return fromEdges(edges.data, Dx.data16S, Dy.data16S, gray.cols, gray.rows, dp, minDist, minRadius, maxRadius, minCos2);
      });
    } finally { Dx.delete(); Dy.delete(); edges.delete(); }
  }

  function fromEdges(edge, dxs, dys, w, h, dp, minDist, minRadius, maxRadius, minCos2) {
    const { mask, stack, nx, ny, gx, gy, order, sel } = buffers(w, h);
    const idp = 1 / dp, ms = w + 2;
    const minR = Math.max(1, Math.floor(minRadius * idp)), maxR = Math.max(1, Math.ceil(maxRadius * idp));
    const acols = rint(w * idp), arows = rint(h * idp), as = acols + 1;
    const accum = new Int32Array((arows + 1) * as);
    const NB = [-ms - 1, -ms, -ms + 1, 1, ms + 1, ms, ms - 1, -1], NE = [-w - 1, -w, -w + 1, 1, w + 1, w, w - 1, -1];
    mask.fill(0);
    mask.fill(1, 0, ms); mask.fill(1, (h + 1) * ms);
    for (let y = 0; y < h + 2; y++) mask[y * ms] = mask[y * ms + w + 1] = 1;

    // 1) walk along connected edges; every edge point votes for centres on its gradient line
    let nnz = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!edge[y * w + x] || mask[(y + 1) * ms + x + 1]) continue;
        mask[(y + 1) * ms + x + 1] = 1;
        let top = 0, back = false;
        stack[top++] = y * w + x;
        do {
          const p = stack[--top], px = p % w, py = (p / w) | 0, vx = dxs[p], vy = dys[p];
          const mag = f32(Math.sqrt(f32(vx * vx + vy * vy)));
          nx[nnz] = px; ny[nnz] = py; gx[nnz] = vx; gy[nnz] = vy; nnz++;
          let sx = rint(f32((vx * 1024) / mag)), sy = rint(f32((vy * 1024) / mag));
          const X0 = rint(px * idp * 1024), Y0 = rint(py * idp * 1024);
          for (let k = 0; k < 2; k++) {
            let x1 = X0 + minR * sx + 64, y1 = Y0 + minR * sy + 64;
            for (let r = minR; r <= maxR; x1 += sx, y1 += sy, r++) {
              const x2 = x1 >> 10, y2 = y1 >> 10;
              if (x2 < 0 || x2 >= acols || y2 < 0 || y2 >= arows) break;
              const q = y2 * as + x2, a = (x1 >> 7) & 7, b = (y1 >> 7) & 7, ab = a * b;
              accum[q] += 64 - 8 * (a + b) + ab; accum[q + 1] += 8 * a - ab;
              accum[q + as] += 8 * b - ab; accum[q + as + 1] += ab;
            }
            sx = -sx; sy = -sy;
          }
          const m = (py + 1) * ms + px + 1;
          let more = false;
          for (let k = 0; k < 8; k++) {
            if (mask[m + NB[k]] || !edge[p + NE[k]]) continue;
            mask[m + NB[k]] = 1; stack[top++] = p + NE[k]; more = true;
          }
          if (more) back = false;
          else { if (back) nnz--; back = true; }
        } while (top);
        nx[nnz] = ny[nnz] = gx[nnz] = gy[nnz] = 0; nnz++;     // stop marker
      }
    }
    if (!nnz) return [];

    // 2) sort the points into 8 x 8 px boxes (order inside a box is kept)
    const bw = (w >> 3) + 1, bh = (h >> 3) + 1, start = new Int32Array(bw * bh + 1), last = nnz - 1;
    for (let i = 0; i < last; i++) start[(ny[i] >> 3) * bw + (nx[i] >> 3) + 1]++;
    for (let i = 0; i < bw * bh; i++) start[i + 1] += start[i];
    const fill = start.slice();
    for (let i = 0; i < last; i++) order[fill[(ny[i] >> 3) * bw + (nx[i] >> 3)]++] = i;

    // 3) local maxima of the votes = possible centres
    const win = Math.max(1, Math.ceil(minDist * idp)), found = [];
    const isMax = (q, x, y, v) => {
      // direct neighbours rule out almost every place
      if (x > 0 && (accum[q - 1] > v || accum[q + as - 1] > v || (y > 0 && accum[q - as - 1] > v))) return false;
      if (accum[q + 1] > v || accum[q + as + 1] > v || (y > 0 && (accum[q - as] > v || accum[q - as + 1] > v))) return false;
      const xa = Math.max(0, x - win), xb = Math.min(acols, x + win), ya = Math.max(0, y - win), yb = Math.min(arows, y + win);
      for (let yy = ya; yy <= yb; yy++) for (let i = yy * as + xa, e = yy * as + xb; i <= e; i++) if (accum[i] > v) return false;
      return true;
    };
    const minR2 = f32(minRadius * minRadius), maxR2 = f32(maxRadius * maxRadius);
    for (let y = 0; y < arows; y++) {
      let left = -1;
      for (let x = 0; x < acols; x++) {
        const q = y * as + x, v = accum[q];
        if (v > accum[q + as] && isMax(q, x, y, v)) { if (left < 0) left = x; }
        else if (left >= 0) { centre(f32((left + x - 1) * dp * 0.5), f32(y * dp)); left = -1; }
      }
    }

    // 4) radius: collect arcs around the centre into clusters of similar radius
    function centre(cx, cy) {
      let n = 0;
      const bx0 = Math.max(0, Math.floor(cx - maxRadius) >> 3), bx1 = Math.min(bw - 1, Math.ceil(cx + maxRadius) >> 3);
      const by0 = Math.max(0, Math.floor(cy - maxRadius) >> 3), by1 = Math.min(bh - 1, Math.ceil(cy + maxRadius) >> 3);
      for (let by = by0; by <= by1; by++) {
        for (let t = start[by * bw + bx0], e = start[by * bw + bx1 + 1]; t < e; t++) {
          const i = order[t], dx = nx[i] - cx, dy = ny[i] - cy, r2 = dx * dx + dy * dy;
          if (r2 > maxR2 || r2 < minR2) continue;
          const vx = gx[i], vy = gy[i], dv = dx * vx + dy * vy;
          if (dv * dv < minCos2 * f32(vx * vx + vy * vy) * r2) continue;
          sel[n++] = i;
        }
      }
      if (n < 20) return;                        // a circle needs far more points than this
      sel.subarray(0, n).sort();
      sel[n++] = last;                           // the end marker closes the last arc
      rw.fill(0); wt.fill(0); lo.fill(0); hi.fill(0);
      let aRw = 0, aW = 1, prev = -2;
      for (let s = 0; s < n; s++) {
        const i = sel[s], x = nx[i], y = ny[i], dx = x - cx, dy = y - cy, r = f32(Math.sqrt(f32(dx * dx + dy * dy)));
        const stop = !x && !y && !gx[i] && !gy[i];
        let ra = aRw / aW, di0 = 0;
        const pv = prev;
        prev = i;
        if (Math.abs(r - ra) < (ra + ARC_DELTA) * ARC_EPS && pv + 1 === i && !stop) {
          aRw += r; aW++; di0 = 1; ra = aRw / aW;
          if (i < last) continue;
        }
        if (aW >= MIN_COUNT && aW >= ra * 0.15) {
          let ml = 0, mh = 0;
          for (let d = 0; d < aW; d++) {
            const j = pv + di0 - d;
            let af = f32(fastAtan2(f32(ny[j] - cy), f32(nx[j] - cx)) * f32(64 / 360));
            const a = Math.floor(af) & 63, b = (a + 1) & 63;
            af -= a;
            if (af <= 0.75) { if (a < 32) ml |= 1 << a; else mh |= 1 << (a - 32); }
            if (af > 0.25) { if (b < 32) ml |= 1 << b; else mh |= 1 << (b - 32); }
          }
          let minEps = Infinity, minCover = 65, k = 0, best = -1, worst = -1;
          for (; k < MAXC && wt[k]; k++) {
            const rk = rw[k] / wt[k], avg = (rk * rk * wt[k] + ra * ra * aW) / (wt[k] + aW);
            if (Math.abs(rk * rk - ra * ra) < (avg + AREA_OFFSET) * ARC2CLUSTER) {
              const e = Math.abs(rk - ra) / rk;
              if (e < minEps) { minEps = e; best = k; }
            } else {
              const c = pop(lo[k]) + pop(hi[k]);
              if (c < minCover) { minCover = c; worst = k; }
            }
          }
          if (best >= 0) { rw[best] += aRw; wt[best] += aW; lo[best] |= ml; hi[best] |= mh; }
          else { if (k < MAXC) worst = k; rw[worst] = aRw; wt[worst] = aW; lo[worst] = ml; hi[worst] = mh; }
        }
        aRw = stop ? 0 : r; aW = 1;
      }
      for (let k = 0; k < MAXC; k++) if (wt[k] && (wt[k] < rw[k] / wt[k] || pop(lo[k]) + pop(hi[k]) < 15)) wt[k] = 0;
      for (let k = 0; k < MAXC; k++) {
        if (!wt[k]) continue;
        let rk = rw[k] / wt[k];
        for (let l = k + 1; l < MAXC; l++) {
          if (l === k || !wt[l]) continue;
          const rl = rw[l] / wt[l];
          if (Math.abs(rk * rk - rl * rl) < (rk * rk + rl * rl + AREA_OFFSET) * MERGE) {
            rw[k] += rw[l]; wt[k] += wt[l]; lo[k] |= lo[l]; hi[k] |= hi[l]; rk = rw[k] / wt[k]; wt[l] = 0; l = -1;
          }
        }
      }
      for (let k = 0; k < MAXC; k++) {
        if (!wt[k]) continue;
        const rk = rw[k] / wt[k], bit = (b) => (b < 32 ? lo[k] >>> b : hi[k] >>> (b - 32)) & 1;
        let count = 0, run = 0, maxRun = 0, pb = 0, ones = 0;
        while (ones < 64 && bit(ones)) ones++;                    // wraps round from 360 to 0 degrees
        for (let b = 0; b < 64; b++) {
          const v = bit(b);
          count += v;
          if (v === pb) { run++; continue; }
          if (pb) maxRun = Math.max(maxRun, run);
          run = 1; pb = v;
        }
        if (pb) maxRun = Math.max(maxRun, run + (count < 64 ? ones : 0));
        if ((wt[k] >= rk * 3 && count >= 35 && maxRun >= 20) || count >= 55) found.push({ x: cx, y: cy, r: f32(rk), n: wt[k] });
      }
    }

    // 5) merge circles that are nearly the same
    const out = [];
    for (let i = 0; i < found.length; i++) {
      let ci = found[i];
      if (!ci.n) continue;
      for (let j = i + 1; j < found.length; j++) {
        const cj = found[j];
        if (!cj.n) continue;
        const dx = ci.x - cj.x, dy = ci.y - cj.y, rs = f32(ci.r + cj.r);
        if (dx * dx + dy * dy > f32(rs * rs) * 0.01) continue;
        const a = f32(ci.r * ci.r), b = f32(cj.r * cj.r);
        if (Math.abs(f32(a - b)) < (f32(a + b) + AREA_OFFSET) * MERGE) {
          if (ci.n < cj.n) ci = { ...cj };
          cj.n = 0;
        }
      }
      out.push(ci);
    }
    out.sort((p, q) => q.n - p.n || q.r - p.r || q.x - p.x || q.y - p.y);
    return out.map((c) => [c.x, c.y, c.r]);
  }

  return { findCircles };
});
