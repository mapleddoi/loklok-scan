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
  const SEEN = 0.4;           // seen in fewer shots than this: ignore
  const NEAR_VOTE = 0.5;      // a near miss of the recogniser counts as half a vote
  const BESIDE_MM = 4.5;      // a skewer's own painted or bare side starts this close to its end

  const median = (v) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : 0; };

  function toMm(shot) {
    const mm = shot.disc.d / FLANGE_MM;
    const list = (a, sure) => a.map((s) => ({ x: (s.x - shot.disc.cx) / mm, y: (s.y - shot.disc.cy) / mm, r: s.r / mm,
      cls: sure ? s.cls : "?", guess: s.guess || s.cls, conf: s.conf, px: s }));
    return [...list(shot.sticks, true), ...list(shot.near, false)];
  }

  /** Pairs each observation with the nearest track, closest pairs first. */
  function pair(obs, tracks, dx, dy, limit) {
    const all = [];
    obs.forEach((o, i) => tracks.forEach((t, j) => {
      const d = Math.hypot(o.x + dx - t.x, o.y + dy - t.y);
      if (d < limit) all.push([d, i, j]);
    }));
    all.sort((a, b) => a[0] - b[0]);
    const usedO = new Set(), usedT = new Set(), out = [];
    for (const [, i, j] of all) if (!usedO.has(i) && !usedT.has(j)) { usedO.add(i); usedT.add(j); out.push([i, j]); }
    return out;
  }

  /** shots: results of the recogniser, in the order they were taken.
   *  -> {ok, reason, best, used, sticks:[{x, y, r, cls, guess, votes}], agreed}
   *  Positions are pixels of shots[best], the picture to show. */
  function combine(shots) {
    const seen = shots.map((s, i) => ({ s, i })).filter((t) => t.s && t.s.disc);
    if (!seen.length) return { ok: false, reason: "no-disc", best: 0, used: 0, sticks: [], agreed: false };
    const top = seen.reduce((a, b) => (b.s.sharp > a.s.sharp ? b : a));
    const used = seen.filter((t) => t.s.sharp >= BLURRED * top.s.sharp);
    used.sort((a, b) => b.s.sharp - a.s.sharp);

    const tracks = [];
    for (const { s, i } of used) {
      const obs = toMm(s);
      // the hand moved: skewer tops shift a little against the disc below them
      const first = pair(obs, tracks, 0, 0, 3);
      const dx = median(first.map(([a, b]) => tracks[b].x - obs[a].x)), dy = median(first.map(([a, b]) => tracks[b].y - obs[a].y));
      const matched = new Set();
      for (const [a, b] of pair(obs, tracks, dx, dy, SAME_MM)) { tracks[b].obs.push({ ...obs[a], shot: i }); matched.add(a); }
      obs.forEach((o, a) => { if (!matched.has(a)) tracks.push({ x: o.x + dx, y: o.y + dy, r: o.r, obs: [{ ...o, shot: i }] }); });
    }

    const n = used.length, mm = top.s.disc.d / FLANGE_MM;
    let list = tracks.map((t) => {
      const votes = { b: 0, r: 0, k: 0, n: 0 }, hints = { b: 0, r: 0, k: 0, n: 0 };
      for (const o of t.obs) { if (o.cls in votes) votes[o.cls]++; if (o.guess in hints) hints[o.guess]++; }
      const best = (v) => Object.keys(v).reduce((a, b) => (v[b] > v[a] ? b : a));
      const g = best(hints), cls = best(votes), same = hints[cls] - votes[cls];
      const others = t.obs.length - votes[cls] - same;
      const sure = votes[cls] / n >= SEEN && (votes[cls] + NEAR_VOTE * same) / n >= SURE && others / n < 0.3;
      const here = t.obs.find((o) => o.shot === top.i);
      return {
        x: here ? here.px.x : top.s.disc.cx + t.x * mm, y: here ? here.px.y : top.s.disc.cy + t.y * mm,
        r: here ? here.px.r : t.r * mm, cls: sure ? cls : "?", guess: sure ? cls : hints[g] ? g : null,
        votes: votes[cls], seen: t.obs.length, mx: t.x, my: t.y,
      };
    }).filter((t) => t.seen / n >= (t.votes || t.guess === "k" || t.guess === "b" ? SEEN : SURE));

    // a shaky find right beside a better one is the same skewer seen twice
    list.sort((a, b) => b.votes - a.votes || b.seen - a.seen);
    const keep = [];
    for (const t of list) {
      const twin = keep.some((k) => {
        const d = Math.hypot(k.mx - t.mx, k.my - t.my);
        return d < APART_MM || (d < BESIDE_MM && !t.votes && t.guess === k.guess);
      });
      if (!twin) keep.push(t);
    }
    list = keep;
    // reading order: rows from top to bottom, then left to right
    list.sort((a, b) => Math.round(a.my / 4) - Math.round(b.my / 4) || a.mx - b.mx);

    // stop early only when nothing is open: not even one hint of a skewer that was left out
    const agreed = list.every((t) => t.cls !== "?" && t.votes === n)
      && tracks.every((t) => t.obs.length > 1 || t.obs[0].cls === "?" && "nr".includes(t.obs[0].guess));
    return { ok: true, best: top.i, used: n, agreed, sticks: list.map(({ mx, my, ...t }) => t) };
  }

  /** True when more shots would not add anything. */
  function enough(shots) {
    const r = combine(shots);
    return r.ok && r.used >= 3 && r.agreed;
  }

  return { combine, enough };
});
