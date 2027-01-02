/* Combines the shots of one burst into one result.
 *
 * Every shot is recognised on its own. The green disc lines the shots up, so
 * the same skewer lands on the same spot (in mm) in each of them. Then every
 * spot is voted on: is it a skewer, and which colour? No clear answer -> "?".
 *
 * This cures blur, noise and chance errors. It cannot cure an error that is
 * there in every shot. */
(function (root, make) {
  const api = make();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LokBurst = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const FLANGE_MM = 120;
  const SAME_MM = 1.6;        // same skewer in two shots
  const APART_MM = 2.6;       // two end faces cannot be closer than this
  const BLURRED = 0.3;       // sharpness below this share of the best shot: drop it
  const SURE = 0.7;           // share of the shots that must agree on the colour
  // Held in the hand, the shots are nearly the same, so agreeing means little: a sunlit side taken for an end twice and
  // doubted twice was counted. What the network thinks on average over all shots tells more
  const CLEAR = 0.7;          // so sure of the colour on average ...
  const OTHER = 0.15;         // ... and no more than this for any other
  const SIDE = { from: 2, to: 2.7 }; // mm. A "?" this far from a counted end of its colour is that skewer's own side: ends lie further apart, and an end is 4 mm wide
  const GLARE = { end: 0.5, share: 0.3 };    // ends with this much of them washed out to white, in this share of the bundle: colours cannot be told
  const BLUR = 0.3;           // rims softer than this (see rimOf() in recogniser_hand.js): not in focus
  const SEEN = 0.4;           // seen in fewer shots than this: ignore
  const NEAR_VOTE = 0.5;      // a near miss of the recogniser counts as half a vote
  const BESIDE_MM = 4.5;      // a skewer's own painted or bare side starts this close to its end
  const TWO_MM = 1.3;         // the recogniser for bundles in the hand tells two ends apart from here on ...
  const TWO = { area: 1.3, gap: 0.12, part: 0.15 };    // the same question on average over the shots, see split() in recogniser_hand.js: single shots waver
  const TWICE = 0.4;          // ... and when it did so in this share of the shots, they are two, if only with a "?"
  const DOUBT = 0.4;          // never sure and on average below this: a gap or a bare side, not worth a "?". Blue ones are: they hide most
  const FREE = { apart: 2.2, beside: 2.2 };   // held in the hand, ends at different heights can cover each other a little

  const median = (v) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : 0; };

  function toMm(shot, mm) {
    const list = (a, sure) => a.map((s) => ({ x: (s.x - shot.disc.cx) / mm, y: (s.y - shot.disc.cy) / mm, r: s.r / mm,
      cls: sure ? s.cls : "?", guess: s.guess || s.cls, conf: s.conf, px: s }));
    return [...list(shot.sticks, true), ...list(shot.near, false)];
  }

  /** Pairs each observation with the nearest track, closest pairs first. */
  function pair(obs, tracks, dx, dy, limit) {
    const all = [];
    obs.forEach((o, i) => {
      const x = o.x + dx, y = o.y + dy;
      for (let j = 0; j < tracks.length; j++) {
        if (Math.abs(x - tracks[j].x) >= limit || Math.abs(y - tracks[j].y) >= limit) continue;
        const d = Math.hypot(x - tracks[j].x, y - tracks[j].y);
        if (d < limit) all.push([d, i, j]);
      }
    });
    all.sort((a, b) => a[0] - b[0]);
    const usedO = new Set(), usedT = new Set(), out = [];
    for (const [, i, j] of all) if (!usedO.has(i) && !usedT.has(j)) { usedO.add(i); usedT.add(j); out.push([i, j]); }
    return out;
  }

  /** Without the green disc the made-up centre moves with every missed skewer.
   *  The shift that brings the most ends onto each other is the right one. */
  function shift(obs, tracks) {
    // first how many ends have another one close by at all, which is quick; only the best of these are paired up properly
    const near = SAME_MM * SAME_MM, sorted = [...tracks].sort((p, q) => p.x - q.x), n = sorted.length;
    const tx = Float64Array.from(sorted, (t) => t.x), ty = Float64Array.from(sorted, (t) => t.y);
    const mine = [...obs].sort((p, q) => p.x - q.x), ox = Float64Array.from(mine, (o) => o.x), oy = Float64Array.from(mine, (o) => o.y);
    const close = (x, y) => {                       // both lists run from left to right, so they can be walked through together
      let most = 0;
      for (let i = 0, from = 0; i < ox.length; i++) {
        const px = ox[i] + x, py = oy[i] + y;
        while (from < n && tx[from] <= px - SAME_MM) from++;
        for (let j = from; j < n && tx[j] < px + SAME_MM; j++) if ((px - tx[j]) ** 2 + (py - ty[j]) ** 2 < near) { most++; break; }
      }
      return most;
    };
    const tries = [];
    for (const a of obs) for (const b of tracks) {
      const x = b.x - a.x, y = b.y - a.y;
      tries.push({ x, y, most: close(x, y) });
    }
    tries.sort((p, q) => q.most - p.most);
    let best = { n: 0, far: 0, x: 0, y: 0 };
    for (const { x, y, most } of tries) {
      if (most < best.n) break;
      const got = pair(obs, tracks, x, y, SAME_MM);
      const far = got.reduce((s, [i, j]) => s + Math.hypot(obs[i].x + x - tracks[j].x, obs[i].y + y - tracks[j].y), 0);
      if (got.length > best.n || (got.length === best.n && far < best.far)) best = { n: got.length, far, x, y };
    }
    return best;
  }

  /** shots: results of the recogniser, in the order they were taken.
   *  -> {ok, reason, best, used, sticks:[{x, y, r, cls, guess, votes}], agreed, glare: too bright for the colours, blur: not in focus}
   *  Positions are pixels of shots[best], the picture to show. */
  function combine(shots) {
    let seen = shots.map((s, i) => ({ s, i })).filter((t) => t.s && t.s.disc);
    if (!seen.length) return { ok: false, reason: "no-disc", best: 0, used: 0, sticks: [], agreed: false };
    const free = seen[0].s.disc.free;
    if (free) {                                                          // a shot that took something else for the ends has the wrong size
      const size = median(seen.map((t) => t.s.disc.d)), fits = seen.filter((t) => Math.abs(t.s.disc.d / size - 1) < 0.2);
      seen = fits.length ? fits : [seen.reduce((a, b) => (b.s.sticks.length > a.s.sticks.length ? b : a))];
    }
    const top = seen.reduce((a, b) => (b.s.sharp > a.s.sharp ? b : a));
    const used = seen.filter((t) => t.s.sharp >= BLURRED * top.s.sharp);
    used.sort((a, b) => b.s.sharp - a.s.sharp);

    const tracks = [];
    const common = median(used.map((t) => t.s.disc.d)) / FLANGE_MM;      // within one burst the distance hardly changes
    const scale = (s) => (free ? common : s.disc.d / FLANGE_MM);
    for (const { s, i } of used) {
      const obs = toMm(s, scale(s));
      if (free && tracks.length) { const d = shift(obs, tracks); for (const o of obs) { o.x += d.x; o.y += d.y; } }
      // the hand moved: skewer tops shift a little against the disc below them
      const first = pair(obs, tracks, 0, 0, 3);
      const dx = median(first.map(([a, b]) => tracks[b].x - obs[a].x)), dy = median(first.map(([a, b]) => tracks[b].y - obs[a].y));
      const matched = new Set();
      for (const [a, b] of pair(obs, tracks, dx, dy, SAME_MM)) { tracks[b].obs.push({ ...obs[a], shot: i }); matched.add(a); }
      obs.forEach((o, a) => { if (!matched.has(a)) tracks.push({ x: o.x + dx, y: o.y + dy, r: o.r, obs: [{ ...o, shot: i }] }); });
    }

    const n = used.length, mm = scale(top.s);
    let list = tracks.map((t) => {
      const votes = { b: 0, r: 0, k: 0, n: 0 }, hints = { b: 0, r: 0, k: 0, n: 0 };
      for (const o of t.obs) { if (o.cls in votes) votes[o.cls]++; if (o.guess in hints) hints[o.guess]++; }
      const best = (v) => Object.keys(v).reduce((a, b) => (v[b] > v[a] ? b : a));
      const g = best(hints), cls = best(votes), same = hints[cls] - votes[cls];
      const others = t.obs.length - votes[cls] - same;
      const mean = (on) => t.obs.reduce((a, o) => a + (on(o) ? o.px.conf : 0), 0) / n;
      const sure = votes[cls] / n >= SEEN && (free ? mean((o) => o.guess === cls) >= CLEAR && mean((o) => o.guess !== cls) < OTHER
        : (votes[cls] + NEAR_VOTE * same) / n >= SURE && others / n < 0.3);
      const here = t.obs.find((o) => o.shot === top.i);
      return {
        x: here ? here.px.x : top.s.disc.cx + t.x * mm, y: here ? here.px.y : top.s.disc.cy + t.y * mm,
        r: here ? here.px.r : t.r * mm, cls: sure ? cls : "?", guess: sure ? cls : hints[g] ? g : null,
        votes: votes[cls], seen: t.obs.length, mx: t.x, my: t.y, shots: t.obs.map((o) => o.shot), at: t.obs, half: t.obs.some((o) => o.px.half),
        pale: free && t.obs.reduce((a, o) => a + (o.px.white || 0), 0) / t.obs.length >= GLARE.end,
      };
    }).filter((t) => !free || t.votes || t.half || t.guess === "b" || t.at.reduce((a, o) => a + o.px.score, 0) / n >= DOUBT)
      .filter((t) => t.seen / n >= (t.half || t.votes || t.guess === "k" || t.guess === "b" ? SEEN : SURE));

    // a shaky find right beside a better one is the same skewer seen twice
    list.sort((a, b) => b.votes - a.votes || b.seen - a.seen);
    const keep = [], { apart, beside } = free ? FREE : { apart: APART_MM, beside: BESIDE_MM };
    for (const t of list) {
      const twin = keep.some((k) => {
        const d = Math.hypot(k.mx - t.mx, k.my - t.my);
        // side by side in the same shots: really two, one half behind the other. In a shot that took them for one, that one is in between
        if (free && d < apart) {
          const both = t.at.flatMap((o) => k.at.filter((q) => q.shot === o.shot).map((q) => ({ far: Math.hypot(o.x - q.x, o.y - q.y), clear: Math.min(o.px.score, q.px.score) >= 0.5 })));
          if (median(both.map((v) => v.far)) > TWO_MM && (both.length >= SURE * n || both.filter((v) => v.clear).length >= TWICE * n)) return false;
        }
        return d < apart || (d < beside && !t.votes && t.guess === k.guess);
      });
      if (!twin) keep.push(t);
    }
    list = keep.filter((t) => !free || t.cls !== "?" || !keep.some((k) => {
      const d = Math.hypot(k.mx - t.mx, k.my - t.my);
      return k.cls !== "?" && k.cls === t.guess && d > SIDE.from && d < SIDE.to;
    }));
    // one end that looks like two in the average of the shots, though hardly any single shot was sure of it: the second one gets a "?"
    if (free) for (const t of [...list]) {
      const all = t.at.map((o) => o.px.two).filter(Boolean), mean = (i) => all.reduce((a, v) => a + v[i], 0) / all.length;
      if (t.cls === "?" || all.length < 3 || mean(0) < TWO.area || mean(1) < TWO.gap || mean(2) < TWO.part) continue;
      if (list.some((o) => o !== t && Math.hypot(o.mx - t.mx, o.my - t.my) < SIDE.to)) continue;      // the other one is known already
      // where: a shot that did tell them apart knows, else along the line on which its cells fell into two heaps
      const [, , , ux, uy] = all.reduce((a, v) => (v[1] > a[1] ? v : a)), far = (0.6 * t.r) / mm;      // the counted one stays where it is: it may be alone after all
      const told = tracks.find((o) => o.obs.some((q) => q.px.half) && Math.hypot(o.x - t.mx, o.y - t.my) > far && Math.hypot(o.x - t.mx, o.y - t.my) < SIDE.to);
      const dx = told ? told.x - t.mx : far * ux, dy = told ? told.y - t.my : far * uy;
      list.push({ ...t, cls: "?", guess: t.cls, votes: 0, pale: false, x: t.x + dx * mm, y: t.y + dy * mm, mx: t.mx + dx, my: t.my + dy });
    }
    // A few white ones are bare ends in strong light. But when it is a good part of the bundle, a red one may be among them:
    // on 27 01 02 two were taken for bare ones, and the network was sure of it. Washed-out blue ones it can still tell
    const pale = list.filter((t) => t.pale), glare = pale.length > 1 && pale.length >= GLARE.share * list.length;
    if (glare) for (const t of pale) if (t.guess !== "b") t.cls = "?";
    // reading order: rows from top to bottom, then left to right
    list.sort((a, b) => Math.round(a.my / 4) - Math.round(b.my / 4) || a.mx - b.mx);

    // stop early only when nothing is open: not even one hint of a skewer that was left out
    const agreed = list.every((t) => t.cls !== "?" && t.votes === n)
      && tracks.every((t) => t.obs.length > 1 || t.obs[0].cls === "?" && "nr".includes(t.obs[0].guess));
    return { ok: true, best: top.i, used: n, agreed, glare, blur: free && top.s.rim < BLUR, sticks: list.map(({ mx, my, shots: _, at: __, half: ___, pale: ____, ...t }) => t) };
  }

  /** True when more shots would not add anything. */
  function enough(shots) {
    const r = combine(shots);
    return r.ok && r.used >= 3 && r.agreed;
  }

  return { combine, enough };
});
