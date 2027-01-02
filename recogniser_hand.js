/* LokLok Scan - recogniser for a bundle of skewers held in the hand, ends
 * towards the camera. No green disc, no fixed distance: the ends themselves
 * give the scale.
 *
 * A small trained network (ends_net.js) finds the ends and their colours. It
 * knows ends of about 10 px radius, so:
 * 1. search: the middle of the picture at several sizes -> how large the ends
 *    are and where the bundle is. This takes the longest, so only the first
 *    picture of a burst does it (hint), starting with the size of last time (like)
 * 2. look: the bundle alone, at exactly the right size
 *
 * disc in the result is made up (120 mm across, a skewer is 4 mm): it gives the
 * rest of the app the scale and the middle of the bundle. */
(function (root, make) {
  const node = typeof module === "object" && module.exports;
  const api = make(node ? require("./ends_net.js") : root.LokNet, node ? require("./recogniser.js") : root.LokRecogniser);
  if (node) module.exports = api; else root.LokHand = api;
})(typeof self !== "undefined" ? self : globalThis, function (net, top) {
  "use strict";
  const { pool, cutOut, median, sharpness } = top._shared;
  const R = 10;                             // radius the network was trained for
  const SEARCH = [120, 71, 42, 25, 15];     // radii to look for, px of the camera picture; each step covers +-30 %
  const MIDDLE = 0.88;                      // share of the width to search: a little more than the guide circle
  const LINK = 8;                           // ends of one bundle are at most this many radii apart; 5.8 was seen
  const PAD = 4.5;                          // look this many radii around what the search found
  const EDGE = 2.5;                         // ends closer to the border of that part than this many radii: look at a larger part
  const MAX_SIDE = 640;                     // largest picture for the network
  const LOOKS = [1, 1.22];                  // sizes for the second step; their answers are averaged
  const WEAK = 0.15;                        // in the first step: worth a closer look
  const SEEN = 0.3;                         // below this it is nothing at all
  const THERE = 0.7, SHARE = 0.7;           // surer than this that it is an end / which colour it has: no "?"
  const TWO = { area: 1.4, gap: 0.1, part: 0.15 };    // one end or two, half over each other? see split(). A burst tells better: burst.js
  const RING = { one: 0.75, two: 1.2 };     // radii between two ends of one colour, see ring()
  const NAMES = ["", "b", "r", "k", "n"];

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

  /** Does the say of an end's cells fall into two heaps? gap between them, part: share of the smaller one, ux, uy: direction. */
  function heaps(e, x, y, sum) {
    let a = 0, b = 0, g = 0;
    for (const c of e) { const u = c.x - x, v = c.y - y; a += c.there * u * u; b += c.there * v * v; g += c.there * u * v; }
    const turn = 0.5 * Math.atan2(2 * g, a - b), ux = Math.cos(turn), uy = Math.sin(turn), on = e.map((c) => (c.x - x) * ux + (c.y - y) * uy);
    let lo = Math.min(...on), hi = Math.max(...on), part = 0;
    for (let k = 0; k < 6; k++) {
      let p = 0, n = 0, q = 0;
      on.forEach((v, i) => { const t = e[i].there; if (v - lo < hi - v) { p += v * t; n += t; } else q += v * t; });
      if (!n || sum - n < 1e-9) break;
      lo = p / n; hi = q / (sum - n); part = Math.min(n, sum - n) / sum;
    }
    return { gap: hi - lo, part, ux, uy };
  }

  /** Answers of the network -> ends. Every 4 x 4 px on an end points at its middle and has a say. */
  function read({ w, h, data }) {
    const cells = [], q = new Float64Array(5);
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p += 8) {
      let most = -Infinity, sum = 0;
      for (let c = 0; c < 5; c++) most = Math.max(most, data[p + c]);
      for (let c = 0; c < 5; c++) sum += q[c] = Math.exp(data[p + c] - most);
      const there = 1 - q[0] / sum;
      if (there < SEEN) continue;
      cells.push({ x: 4 * x + R * data[p + 5], y: 4 * y + R * data[p + 6], r: R * Math.exp(data[p + 7]), there, share: [q[1] / sum, q[2] / sum, q[3] / sum, q[4] / sum] });
    }
    cells.sort((a, b) => b.there - a.there);
    const ends = [];
    for (const c of cells) {
      const mine = ends.find((e) => Math.hypot(c.x - e[0].x, c.y - e[0].y) < 0.6 * e[0].r);
      if (mine) mine.push(c); else ends.push([c]);
    }
    return ends.map((e) => {
      const sum = e.reduce((a, c) => a + c.there, 0), mean = (f) => e.reduce((a, c) => a + c.there * f(c), 0) / sum;
      const share = [0, 1, 2, 3].map((i) => mean((c) => c.share[i])), all = share.reduce((a, b) => a + b, 0);
      const x = mean((c) => c.x), y = mean((c) => c.y);
      return { x, y, r: mean((c) => c.r), there: e[0].there, share: share.map((v) => v / all), area: e.length, ...heaps(e, x, y, sum) };
    });
  }

  /** Runs the network on a part of the picture. box: {x0, y0, x1, y1}, f: its px per picture px.
   *  how: {mirror: true} shows it to the network mirrored. */
  function look(cv, keep, pic, box, f, how = {}) {
    const w0 = box.x1 - box.x0, h0 = box.y1 - box.y0;
    f = Math.min(f, MAX_SIDE / Math.max(w0, h0));
    const w = Math.max(16, Math.round((w0 * f) / 4) * 4), h = Math.max(16, Math.round((h0 * f) / 4) * 4), work = keep(new cv.Mat());
    cv.resize(cutOut(cv, keep, pic, box.x0, box.y0, w0, h0), work, new cv.Size(w, h), 0, 0, f < 1 ? cv.INTER_AREA : cv.INTER_LINEAR);
    const fx = w / w0, fy = h / h0;
    let shown = work;
    if (how.mirror) { shown = keep(new cv.Mat()); cv.flip(work, shown, 1); }
    const back = (e) => (how.mirror ? { ...e, x: w - 1 - e.x, ux: -e.ux } : e);
    const ends = read(net.forward(shown.data, w, h)).map(back).map((e) => ({ ...e, x: (e.x + 0.5) / fx - 0.5 + box.x0, y: (e.y + 0.5) / fy - 0.5 + box.y0, r: e.r / fx, gap: e.gap / fx, fit: Math.abs(Math.log(e.r / R)) }));
    const usual = median(ends.filter((e) => e.there > THERE).map((e) => e.area));
    for (const e of ends) e.area /= usual || 1;
    return { ends, work, at: (e) => [(e.x + 0.5 - box.x0) * fx - 0.5, (e.y + 0.5 - box.y0) * fy - 0.5, e.r * fx] };
  }

  /** The bundle: the group of about equally large ends the network is surest of. */
  function bundleOf(ends) {
    let best = null;
    for (const seed of ends) {
      const like = ends.filter((e) => e.r > 0.7 * seed.r && e.r < 1.4 * seed.r), g = groups(like, LINK).find((t) => t.includes(seed));
      const sum = g.reduce((a, e) => a + e.there, 0);
      if (!best || sum > best.sum + 1e-9) best = { sum, g };
    }
    return best && best.g;
  }

  /** The ends at the size that fits best, or null. like: radius of the last scan, if there was one. */
  function search(cv, keep, bgr, like) {
    const side = Math.round(MIDDLE * Math.min(bgr.cols, bgr.rows)), x0 = (bgr.cols - side) >> 1, y0 = (bgr.rows - side) >> 1;
    const square = { x0, y0, x1: x0 + side, y1: y0 + side }, far = (r) => Math.abs(Math.log(r / like));
    const sizes = like ? [...SEARCH].sort((a, b) => far(a) - far(b)) : SEARCH;
    let found = null, sum = 0;
    // ends near the bundle it is not sure of: they have no say yet, but the second step has to look there too
    const withWeak = () => found && [...found, ...found.seen.filter((e) => !found.includes(e) && e.there > WEAK && e.fit < 0.6
      && found.some((o) => Math.hypot(o.x - e.x, o.y - e.y) < LINK * o.r)).map((e) => ({ ...e, weak: true }))];
    for (const r of sizes) {
      const seen = look(cv, keep, bgr, square, R / r).ends, g = bundleOf(seen.filter((e) => e.there > 0.5 && e.fit < 0.45));
      if (!g) continue;
      const s = g.reduce((a, e) => a + e.there * (1 - e.fit), 0), fit = median(g.map((e) => e.fit));
      if (s > sum) { found = g; found.seen = seen; sum = s; }
      // ends of another size are not seen at all, so a clear find needs no comparison
      const there = g.reduce((a, e) => a + e.there, 0) / g.length;
      if (fit < 0.33 && g.length > 3 && there > 0.85) break;
    }
    return withWeak();
  }

  /** Two ends of one colour, one half over the other, can look like a single large one to the network. Its cells are then
   *  too many and do not agree where the middle is. One of the two is certain, the other one gets a "?". */
  function split(ends, r) {
    for (const e of [...ends]) {
      if (e.there < THERE || e.area < TWO.area || e.gap < TWO.gap * r || e.part < TWO.part) continue;
      const at = (s) => ({ ...e, x: e.x + s * 0.45 * r * e.ux, y: e.y + s * 0.45 * r * e.uy, r }), two = [at(-1), at(1)];
      if (two.some((t) => ends.some((o) => o !== e && o.there >= SEEN && Math.hypot(o.x - t.x, o.y - t.y) < 0.7 * r))) continue;
      two[1].there = (THERE + 0.5) / 2; two[1].half = true;
      ends.splice(ends.indexOf(e), 1, ...two);
    }
  }

  /** Where the paint came off, a band of the shaft right below an end looks like another end of the same colour.
   *  Real ends are never as close as RING.one. Black bands also turn up a little further away: the less certain one gets a "?". */
  function ring(ends, r) {
    const colour = (e) => e.share.indexOf(Math.max(...e.share)), sorted = [...ends].sort((a, b) => b.there - a.there);
    sorted.forEach((e, i) => {
      const over = sorted.slice(0, i).filter((o) => o.there >= THERE && colour(o) === colour(e)).map((o) => Math.hypot(o.x - e.x, o.y - e.y) / r);
      const d = Math.min(...over);
      if (d < RING.one) e.there = 0;
      else if (d < RING.two && NAMES[1 + colour(e)] === "k") e.there = Math.min(e.there, (THERE + 0.5) / 2);
    });
  }

  /** Share of an end that is plain white: the picture is too bright there and the colour is lost. */
  function washedOut(bgr, e) {
    const { data, cols, rows } = bgr, step = bgr.step[0], n = 4, d = (0.7 * e.r) / n;
    let all = 0, white = 0;
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      const x = Math.round(e.x + j * d), y = Math.round(e.y + i * d), p = y * step + 3 * x;
      if (i * i + j * j > n * n || x < 0 || y < 0 || x >= cols || y >= rows) continue;
      all++;
      if (Math.min(data[p], data[p + 1], data[p + 2]) >= 245) white++;
    }
    return all ? white / all : 0;
  }

  /** How suddenly the brightness changes at the rim of the ends: about 0.3 in focus, half of it when the camera focused on the floor. */
  function rimOf(gray, ends) {
    const { data, cols, rows } = gray, px = (x, y) => data[Math.min(rows - 1, Math.max(0, y)) * cols + Math.min(cols - 1, Math.max(0, x))];
    const at = (x, y) => { const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j; return (1 - v) * ((1 - u) * px(i, j) + u * px(i + 1, j)) + v * ((1 - u) * px(i, j + 1) + u * px(i + 1, j + 1)); };
    return median(ends.map(([x, y, r]) => median(Array.from({ length: 16 }, (_, k) => {
      const c = Math.cos((k * Math.PI) / 8), s = Math.sin((k * Math.PI) / 8);
      let last = null, step = 0, lo = 255, hi = 0;
      for (let t = 0.5; t < 1.6; t += 0.1) {
        const v = at(x + t * r * c, y + t * r * s);
        if (last !== null) step = Math.max(step, Math.abs(v - last));
        last = v; lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
      return step / Math.max(20, hi - lo);
    }))));
  }

  /** options.hint: what the search in another picture of this burst found; options.onHint gets it when this picture is searched.
   *  options.looks: sizes to look at; options.how: see look(); options.like: radius in the last scan. */
  function detect(cv, bgr, options = {}) {
    const keep = pool(), none = { disc: null, sticks: [], near: [], sharp: 0 };
    try {
      let found = options.hint;
      if (!found) {
        found = search(cv, keep, bgr, options.like);
        if (options.onHint) options.onHint(found && found.map(({ x, y, r, weak }) => ({ x, y, r, weak })));
      }
      if (!found) return none;
      let r, looks, box;
      const around = (ends) => {
        r = median(ends.filter((e) => !e.weak).map((e) => e.r));
        const pad = PAD * r, xs = ends.map((e) => e.x), ys = ends.map((e) => e.y);
        box = { x0: Math.max(0, Math.floor(Math.min(...xs) - pad)), x1: Math.min(bgr.cols, Math.ceil(Math.max(...xs) + pad)),
          y0: Math.max(0, Math.floor(Math.min(...ys) - pad)), y1: Math.min(bgr.rows, Math.ceil(Math.max(...ys) + pad)) };
        looks = (options.looks || LOOKS).map((k) => look(cv, keep, bgr, box, (k * R) / r, options.how));
      };
      around(found);
      // All ends together tell the size better than the search did: wrong by much -> again. Ends close to the border of the
      // part looked at: there may be more of them outside (half of 169 was once left out like that) -> again, a larger part
      const cut = (e) => (box.x0 > 0 && e.x - box.x0 < EDGE * r) || (box.x1 < bgr.cols && box.x1 - e.x < EDGE * r)
        || (box.y0 > 0 && e.y - box.y0 < EDGE * r) || (box.y1 < bgr.rows && box.y1 - e.y < EDGE * r);
      for (let k = 0; k < 5; k++) {
        const better = bundleOf(looks[0].ends.filter((e) => e.there > 0.5));
        if (!better || !((k === 0 && Math.abs(Math.log(median(better.map((e) => e.r)) / r)) > 0.14) || better.some(cut))) break;
        around(better);
      }
      // the same end in every look: average of the answers, a missing one counts as nothing
      const ends = [];
      looks.forEach(({ ends: list }, i) => {
        for (const e of list) {
          const same = ends.filter((o) => o.seen < i + 1 && Math.hypot(o.x - e.x, o.y - e.y) < 0.7 * r).sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y))[0];
          if (!same) { ends.push({ ...e, share: e.share.map((v) => v * e.there), seen: i + 1 }); continue; }
          const k = same.there / (same.there + e.there);
          same.x = k * same.x + (1 - k) * e.x; same.y = k * same.y + (1 - k) * e.y; same.r = k * same.r + (1 - k) * e.r;
          same.there += e.there; same.seen = i + 1;
          if (e.gap > same.gap) { same.ux = e.ux; same.uy = e.uy; }
          for (const q of ["area", "gap", "part"]) same[q] = (same[q] * i + e[q]) / (i + 1);
          e.share.forEach((v, c) => { same.share[c] += v * e.there; });
        }
      });
      for (const e of ends) { const all = e.share.reduce((a, b) => a + b, 0); e.share = e.share.map((v) => v / all); e.there /= looks.length; }
      split(ends, r);
      ring(ends, r);
      const bundle = bundleOf(ends.filter((e) => e.there >= SEEN));
      if (!bundle) return none;
      const finish = (e) => {
        const best = Math.max(...e.share), cls = NAMES[1 + e.share.indexOf(best)], sure = e.there >= THERE && best >= SHARE;
        return { x: e.x, y: e.y, r: e.r, cls: sure ? cls : "?", guess: cls, conf: Math.min(e.there, best), score: e.there, half: e.half, two: [e.area, e.gap / r, e.part, e.ux, e.uy], white: washedOut(bgr, e) };
      };
      bundle.sort((p, q) => Math.round(p.y / (2 * r)) - Math.round(q.y / (2 * r)) || p.x - q.x);
      const sticks = bundle.filter((e) => e.there >= 0.5).map(finish), near = bundle.filter((e) => e.there < 0.5).map(finish);
      if (!sticks.length) return none;
      const mid = (v) => (Math.min(...v) + Math.max(...v)) / 2, gray = keep(new cv.Mat());
      cv.cvtColor(looks[0].work, gray, cv.COLOR_BGR2GRAY);
      return { disc: { cx: mid(sticks.map((t) => t.x)), cy: mid(sticks.map((t) => t.y)), d: 60 * median(sticks.map((t) => t.r)), free: true }, sticks, near, rim: rimOf(gray, [...sticks].sort((a, b) => b.score - a.score).slice(0, 30).map(looks[0].at)), sharp: sharpness(cv, keep, gray) };
    } finally { keep.free(); }
  }

  return { detect };
});
